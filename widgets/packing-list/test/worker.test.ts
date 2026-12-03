// Offline Worker/D1 tests. These run in the workers runtime (workerd) against a local Miniflare D1
// via @cloudflare/vitest-pool-workers — no real Cloudflare account or network. schema.sql is applied
// to the local D1 before the suite, and the Worker's fetch handler is exercised directly.
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, it, expect, beforeAll } from 'vitest';
import worker from '../worker/index';
import schemaSql from '../schema.sql?raw';

beforeAll(async () => {
  // Apply the committed schema (the same file the owner applies in production). Strip line comments
  // and run each statement; our schema has no semicolons inside literals, so a naive split is safe.
  const cleaned = schemaSql.replace(/--[^\n]*(?:\n|$)/g, '\n');
  for (const stmt of cleaned.split(';').map((s) => s.trim()).filter(Boolean)) {
    await env.DB.prepare(stmt).run();
  }
});

interface CallOpts {
  body?: unknown;
  rawBody?: string;
  headers?: Record<string, string>;
}

// Each request gets its own client IP so the create rate limit (10/min per IP) never trips here.
let ipSeq = 0;

async function call(method: string, path: string, opts: CallOpts = {}): Promise<Response> {
  ipSeq++;
  const headers: Record<string, string> = { 'CF-Connecting-IP': `198.51.100.${ipSeq % 250}`, ...opts.headers };
  let body = opts.rawBody;
  if (opts.body !== undefined) body = JSON.stringify(opts.body);
  if (body !== undefined && !('Content-Type' in headers)) headers['Content-Type'] = 'application/json';
  const request = new Request(`https://widget.test${path}`, { method, headers, body });
  const ctx = createExecutionContext();
  const res = await worker.fetch(request, env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

const sampleDoc = {
  title: 'Weekend',
  isTemplate: false,
  groups: [
    { id: 'g1', name: 'Toiletries', items: [{ id: 'i1', text: 'Toothbrush', state: 'packed' }] },
    { id: 'g2', name: 'Bags', items: [{ id: 'i2', text: 'Suitcase', state: 'none' }] },
  ],
};

async function createList(doc: unknown = sampleDoc) {
  const res = await call('POST', '/api/list', { body: { doc } });
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; editSecret: string; rev: number };
}

async function getList(id: string) {
  return (await (await call('GET', `/api/list/${id}`)).json()) as {
    id: string;
    doc: typeof sampleDoc;
    rev: number;
    updatedAt: string;
  };
}

function put(id: string, doc: unknown, headers: Record<string, string>) {
  return call('PUT', `/api/list/${id}`, { body: { doc }, headers });
}

describe('POST /api/list', () => {
  it('creates a list and returns a 128-bit id, 256-bit secret and rev 1; stores only the hash', async () => {
    const created = await createList();
    expect(created.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(created.editSecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(created.rev).toBe(1);

    const row = await env.DB.prepare('SELECT edit_secret_hash FROM lists WHERE id = ?')
      .bind(created.id)
      .first<{ edit_secret_hash: string }>();
    expect(row?.edit_secret_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.edit_secret_hash).not.toContain(created.editSecret);
  });

  it('normalises the doc: trims, defaults a blank title, unknown state → none, isTemplate boolean', async () => {
    const created = await createList({
      title: '   ',
      isTemplate: 'yes',
      groups: [{ id: 'g', name: '  Bags  ', items: [{ id: 'i', text: ' Coat ', state: 'weird' }] }],
    });
    const got = await getList(created.id);
    expect(got.doc).toEqual({
      title: 'Packing list',
      isTemplate: false,
      groups: [{ id: 'g', name: 'Bags', items: [{ id: 'i', text: 'Coat', state: 'none' }] }],
    });
  });

  it('rejects invalid docs with 400', async () => {
    const bad: unknown[] = [
      undefined,
      { title: 'x', groups: 'nope' },
      { title: 5, groups: [] },
      { groups: [{ id: 'g', name: 'G', items: [{ id: 'g', text: 'dup id', state: 'none' }] }] },
      { groups: [{ id: 'g', name: 'G', items: [{ id: 'i', text: 'x'.repeat(201), state: 'none' }] }] },
      { groups: Array.from({ length: 51 }, (_, i) => ({ id: `g${i}`, name: 'G', items: [] })) },
    ];
    for (const doc of bad) {
      const res = await call('POST', '/api/list', { body: { doc } });
      expect(res.status).toBe(400);
    }
    const notJson = await call('POST', '/api/list', { rawBody: '{nope' });
    expect(notJson.status).toBe(400);
    const noCt = await call('POST', '/api/list', { rawBody: '{}', headers: { 'Content-Type': 'text/plain' } });
    expect(noCt.status).toBe(400);
  });

  it('rejects a body over 64 KiB with 413', async () => {
    const items = Array.from({ length: 400 }, (_, i) => ({ id: `i${i}`, text: 'x'.repeat(190), state: 'none' }));
    const res = await call('POST', '/api/list', { body: { doc: { title: 'Big', groups: [{ id: 'g', name: 'G', items }] } } });
    expect(res.status).toBe(413);
  });
});

describe('GET /api/list/:id', () => {
  it('round-trips the doc and never leaks the secret or its hash', async () => {
    const created = await createList();
    const res = await call('GET', `/api/list/${created.id}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.id).toBe(created.id);
    expect(body.doc).toEqual(sampleDoc);
    expect(body.rev).toBe(1);
    expect(typeof body.updatedAt).toBe('string');
    expect(JSON.stringify(body)).not.toContain(created.editSecret);
    expect('edit_secret_hash' in body).toBe(false);
  });

  it('returns 404 for an unknown or malformed id', async () => {
    expect((await call('GET', '/api/list/does-not-exist')).status).toBe(404);
    expect((await call('GET', '/api/list/%')).status).toBe(404);
  });
});

describe('PUT /api/list/:id', () => {
  const edited = { ...sampleDoc, title: 'Edited' };

  it('rejects a missing secret (401) and a wrong secret (403), leaving the list untouched', async () => {
    const created = await createList();
    expect((await put(created.id, edited, { 'If-Match': '1' })).status).toBe(401);
    expect((await put(created.id, edited, { Authorization: 'Bearer wrong', 'If-Match': '1' })).status).toBe(403);
    const after = await getList(created.id);
    expect(after.doc.title).toBe('Weekend');
    expect(after.rev).toBe(1);
  });

  it('edits with the right secret and bumps the revision', async () => {
    const created = await createList();
    const res = await put(created.id, edited, { Authorization: `Bearer ${created.editSecret}`, 'If-Match': '"1"' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string; rev: number; updatedAt: string };
    expect(body.id).toBe(created.id);
    expect(body.rev).toBe(2);
    const after = await getList(created.id);
    expect(after.doc.title).toBe('Edited');
    expect(after.rev).toBe(2);
  });

  it('requires If-Match (400) and rejects a stale revision (409)', async () => {
    const created = await createList();
    const auth = { Authorization: `Bearer ${created.editSecret}` };
    expect((await put(created.id, edited, auth)).status).toBe(400);
    expect((await put(created.id, edited, { ...auth, 'If-Match': 'abc' })).status).toBe(400);

    expect((await put(created.id, edited, { ...auth, 'If-Match': '1' })).status).toBe(200);
    const stale = await put(created.id, { ...sampleDoc, title: 'Stale' }, { ...auth, 'If-Match': '1' });
    expect(stale.status).toBe(409);

    const after = await getList(created.id);
    expect(after.doc.title).toBe('Edited');
    expect(after.rev).toBe(2);
  });

  it('rejects an invalid doc (400) and an oversize body (413)', async () => {
    const created = await createList();
    const headers = { Authorization: `Bearer ${created.editSecret}`, 'If-Match': '1' };
    expect((await put(created.id, { title: 'x', groups: [{ id: 'g' }] }, headers)).status).toBe(400);
    const big = 'x'.repeat(70 * 1024);
    expect((await call('PUT', `/api/list/${created.id}`, { rawBody: JSON.stringify({ doc: { title: big } }), headers })).status).toBe(413);
    expect((await getList(created.id)).rev).toBe(1);
  });

  it('returns 404 when editing an unknown id', async () => {
    expect((await put('nope', edited, { Authorization: 'Bearer x', 'If-Match': '1' })).status).toBe(404);
  });
});
