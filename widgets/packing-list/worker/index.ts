// Cloudflare Worker for the Packing List.
//
// It owns the `/api/list` routes that back shareable lists; every other request is served from the
// static SPA bundle (the assets binding). A list is one JSON document stored in D1 and reached by a
// capability URL. The edit secret is the capability: we store only its SHA-256 hash and compare in
// constant time, so a list's id alone grants read-only access while id + secret grants editing.
//
// Routes:
//   POST /api/list        -> create; body { doc }; returns { id, editSecret, rev: 1 }       (201)
//   GET  /api/list/:id    -> read;   returns { id, doc, rev, updatedAt }
//   PUT  /api/list/:id    -> edit;   Authorization: Bearer <secret>, If-Match: <rev>, body { doc }
//                                     returns { id, rev, updatedAt }

// The document model and caps are shared with the SPA (src/lib/doc.ts has no DOM dependencies).
import { DEFAULT_GROUP_NAME, DEFAULT_TITLE, LIMITS, STATES, type Group, type Item, type ItemState, type ListDoc } from '../src/lib/doc';

interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  CREATE_LIMITER: RateLimit;
}

interface ListRow {
  id: string;
  doc: string;
  edit_secret_hash: string;
  rev: number;
  created_at: string;
  updated_at: string;
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    try {
      const { pathname } = new URL(request.url);

      if (pathname === '/api/list' || pathname.startsWith('/api/list/')) {
        return await handleListApi(request, env, pathname);
      }

      if (pathname.startsWith('/api/')) {
        return jsonError(404, 'not_found', 'Unknown API route.');
      }

      // Non-API requests fall through to the static assets (SPA). With run_worker_first scoped to
      // /api/*, these normally never reach the Worker, but delegating keeps it correct if they do.
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return new Response('Not found', { status: 404 });
    } catch (err) {
      // Defense in depth: never surface a bare runtime error (e.g. a D1 failure) to the client,
      // but log it so it can be diagnosed in the Workers logs.
      console.error(err);
      return jsonError(500, 'internal_error', 'Unexpected error.');
    }
  },
};

async function handleListApi(request: Request, env: Env, pathname: string): Promise<Response> {
  const rest = pathname.slice('/api/list'.length); // '' | '/<id>' | '/<id>/...'

  // Collection: POST /api/list
  if (rest === '' || rest === '/') {
    if (request.method === 'POST') return createList(request, env);
    return methodNotAllowed('POST');
  }

  // Item: /api/list/:id
  let id: string;
  try {
    id = decodeURIComponent(rest.replace(/^\//, ''));
  } catch {
    return jsonError(404, 'not_found', 'Unknown list route.'); // malformed percent-encoding
  }
  if (id === '' || id.includes('/')) {
    return jsonError(404, 'not_found', 'Unknown list route.');
  }

  if (request.method === 'GET') return readList(env, id);
  if (request.method === 'PUT') return updateList(request, env, id);
  return methodNotAllowed('GET, PUT');
}

async function createList(request: Request, env: Env): Promise<Response> {
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  const { success } = await env.CREATE_LIMITER.limit({ key: ip });
  if (!success) return jsonError(429, 'rate_limited', 'Too many lists created — try again shortly.');

  const parsed = await parseDocBody(request);
  if ('error' in parsed) return parsed.error;

  const id = randomToken(16); // 128-bit
  const editSecret = randomToken(32); // 256-bit
  const editSecretHash = await sha256hex(editSecret);
  const now = new Date().toISOString();

  await env.DB.prepare(
    `INSERT INTO lists (id, doc, edit_secret_hash, rev, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)`
  )
    .bind(id, JSON.stringify(parsed.doc), editSecretHash, now, now)
    .run();

  return json(201, { id, editSecret, rev: 1 });
}

async function readList(env: Env, id: string): Promise<Response> {
  const row = await env.DB.prepare(`SELECT id, doc, rev, updated_at FROM lists WHERE id = ?`)
    .bind(id)
    .first<Pick<ListRow, 'id' | 'doc' | 'rev' | 'updated_at'>>();

  if (!row) return jsonError(404, 'not_found', 'No list with that id.');
  return json(200, { id: row.id, doc: JSON.parse(row.doc) as ListDoc, rev: row.rev, updatedAt: row.updated_at });
}

async function updateList(request: Request, env: Env, id: string): Promise<Response> {
  const row = await env.DB.prepare(`SELECT id, edit_secret_hash, rev FROM lists WHERE id = ?`)
    .bind(id)
    .first<Pick<ListRow, 'id' | 'edit_secret_hash' | 'rev'>>();

  if (!row) return jsonError(404, 'not_found', 'No list with that id.');

  // Capability check: Bearer secret, hashed and compared in constant time against the stored hash.
  const secret = bearerToken(request.headers.get('Authorization'));
  if (secret == null) return jsonError(401, 'unauthorized', 'Missing edit secret.');
  const presentedHash = await sha256hex(secret);
  if (!timingSafeEqual(presentedHash, row.edit_secret_hash)) {
    return jsonError(403, 'forbidden', 'Wrong edit secret.');
  }

  // Optimistic concurrency: the client must declare which revision it edited.
  const expectedRev = parseRev(request.headers.get('If-Match'));
  if (expectedRev == null) {
    return jsonError(400, 'bad_request', 'Missing or malformed If-Match revision.');
  }
  if (expectedRev !== row.rev) {
    return jsonError(409, 'conflict', 'Stale revision; reload before saving.');
  }

  const parsed = await parseDocBody(request);
  if ('error' in parsed) return parsed.error;

  const now = new Date().toISOString();
  // Conditional UPDATE on rev closes the race between the SELECT above and this write.
  const result = await env.DB.prepare(
    `UPDATE lists SET doc = ?, rev = rev + 1, updated_at = ? WHERE id = ? AND rev = ?`
  )
    .bind(JSON.stringify(parsed.doc), now, id, expectedRev)
    .run();

  if (!result.meta.changes) {
    return jsonError(409, 'conflict', 'Stale revision; reload before saving.');
  }

  return json(200, { id: row.id, rev: expectedRev + 1, updatedAt: now });
}

// ── body parsing + doc validation ────────────────────────────────────────────────────────────

type DocResult = { doc: ListDoc } | { error: Response };

async function parseDocBody(request: Request): Promise<DocResult> {
  const ct = request.headers.get('Content-Type') ?? '';
  if (!ct.includes('application/json')) {
    return { error: jsonError(400, 'bad_request', 'Expected application/json body.') };
  }
  const declared = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(declared) && declared > LIMITS.maxBodyBytes) return { error: tooLarge() };

  const text = await request.text();
  if (new TextEncoder().encode(text).length > LIMITS.maxBodyBytes) return { error: tooLarge() };

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { error: jsonError(400, 'bad_request', 'Body is not valid JSON.') };
  }
  if (!isObject(body)) return { error: jsonError(400, 'bad_request', 'Body must be a JSON object.') };

  const doc = normaliseDoc(body.doc);
  if (typeof doc === 'string') return { error: jsonError(400, 'bad_request', doc) };
  return { doc };
}

/** Validate shape and caps, trim strings, default blanks; returns an error message on failure. */
function normaliseDoc(raw: unknown): ListDoc | string {
  if (!isObject(raw)) return 'doc must be an object.';
  if (raw.title !== undefined && typeof raw.title !== 'string') return 'doc.title must be a string.';
  const title = (raw.title ?? '').trim() || DEFAULT_TITLE;
  if (title.length > LIMITS.maxTitleLen) return `doc.title exceeds ${LIMITS.maxTitleLen} characters.`;

  if (!Array.isArray(raw.groups)) return 'doc.groups must be an array.';
  if (raw.groups.length > LIMITS.maxGroups) return `doc.groups exceeds ${LIMITS.maxGroups} groups.`;

  const seen = new Set<string>();
  // Ids must be unique across the whole doc (groups and items share one namespace).
  const validId = (v: unknown): v is string => {
    if (typeof v !== 'string' || v.length === 0 || v.length > LIMITS.maxIdLen || seen.has(v)) return false;
    seen.add(v);
    return true;
  };

  let itemCount = 0;
  const groups: Group[] = [];
  for (const g of raw.groups) {
    if (!isObject(g)) return 'Each group must be an object.';
    if (!validId(g.id)) return 'Group ids must be unique non-empty strings of at most 32 characters.';
    if (typeof g.name !== 'string') return 'Group name must be a string.';
    const name = g.name.trim() || DEFAULT_GROUP_NAME;
    if (name.length > LIMITS.maxGroupNameLen) return `Group name exceeds ${LIMITS.maxGroupNameLen} characters.`;
    if (!Array.isArray(g.items)) return 'Group items must be an array.';
    itemCount += g.items.length;
    if (itemCount > LIMITS.maxItems) return `doc exceeds ${LIMITS.maxItems} items.`;

    const items: Item[] = [];
    for (const it of g.items) {
      if (!isObject(it)) return 'Each item must be an object.';
      if (!validId(it.id)) return 'Item ids must be unique non-empty strings of at most 32 characters.';
      if (typeof it.text !== 'string') return 'Item text must be a string.';
      const text = it.text.trim();
      if (text.length > LIMITS.maxItemTextLen) return `Item text exceeds ${LIMITS.maxItemTextLen} characters.`;
      const state: ItemState = (STATES as readonly unknown[]).includes(it.state) ? (it.state as ItemState) : 'none';
      items.push({ id: it.id, text, state });
    }
    groups.push({ id: g.id, name, items });
  }

  return { title, isTemplate: raw.isTemplate === true, groups };
}

// ── helpers ──────────────────────────────────────────────────────────────────────────────────

function isObject(v: unknown): v is Record<string, unknown> {
  return v != null && typeof v === 'object' && !Array.isArray(v);
}

function tooLarge(): Response {
  return jsonError(413, 'payload_too_large', `Body exceeds ${LIMITS.maxBodyBytes} bytes.`);
}

function bearerToken(header: string | null): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1].trim() : null;
}

function parseRev(ifMatch: string | null): number | null {
  if (ifMatch == null) return null;
  // Tolerate the quoted ETag form (If-Match: "3") as well as a bare number.
  const m = /^\s*(?:W\/)?"?(\d+)"?\s*$/.exec(ifMatch);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

function randomToken(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64url(bytes);
}

function base64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  let hex = '';
  for (const b of new Uint8Array(digest)) hex += b.toString(16).padStart(2, '0');
  return hex;
}

/** Constant-time compare of two equal-length hex strings (both are SHA-256 digests). */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

function json(status: number, body: unknown, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders },
  });
}

function jsonError(status: number, code: string, message: string): Response {
  return json(status, { error: code, message });
}

function methodNotAllowed(allow: string): Response {
  return json(405, { error: 'method_not_allowed', message: `Allowed: ${allow}.` }, { Allow: allow });
}
