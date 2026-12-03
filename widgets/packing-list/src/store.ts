// ListStore — the single persistence seam for the packing list. UI-agnostic: it owns the active list
// (id, secret, rev, doc) and its save status, and notifies subscribers with immutable snapshots.
//
//   open(id, secret)   GET  /api/list/:id   — load an existing list (edit if secret, else read-only)
//   create(doc)        POST /api/list       — make a new list, become its editor
//   edit(op)           PUT  /api/list/:id   — debounced, serialised, coalesced, If-Match on rev
//
// Save algorithm: an edit updates the in-memory doc instantly and (re)starts a 500 ms debounce. At
// most one PUT is in flight; when it returns, if more edits arrived meanwhile, one follow-up PUT
// sends the latest doc with the new rev — so rapid taps never conflict with themselves. A 409 means
// someone else saved first: the server copy is reloaded and replaces the local doc (status
// `conflict`). Network/5xx/429 failures keep the edit dirty (status `error`); the next edit or
// retry() sends it again. flush() runs on pagehide / hidden visibility with `keepalive`.
//
// *** Offline-safe networking *** (same contract as pennsic-mapper)
// The render + journey gates run under `file://` with no network, and the journey harness fails a
// cell on any console error such as a failed fetch(). So the backend is chosen PER CALL by
// remoteEnabled(): HttpBackend normally, MemoryBackend (an in-page Map with the same semantics)
// under file:// — unless the journey's `mockFetch` step set `window.__journeyMockFetch`, which opts
// back into the real HTTP path against an in-page fetch interceptor.
//
// localStorage is used ONLY by lib/deviceLists.ts for a non-authoritative shortcut list.

import { bodyBytes, LIMITS, type ListDoc } from './lib/doc';
import { rememberDeviceList } from './lib/deviceLists';

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error' | 'conflict';

export interface ActiveList {
  id: string;
  secret: string | null; // present ⇒ editable; null ⇒ read-only view
  rev: number;
  doc: ListDoc;
  updatedAt: string | null;
}

export interface StoreState {
  active: ActiveList | null;
  status: SaveStatus;
  /** Human-readable detail for `error` / `conflict`; null otherwise. */
  message: string | null;
}

export type OpenResult = { ok: true } | { ok: false; reason: 'notfound' | 'error' };
export type CreateResult = { ok: true; id: string; secret: string } | { ok: false; message: string };

// ── backends ─────────────────────────────────────────────────────────────────────────────────

/** `status` 0 = network failure (no response). */
export type BackendResult<T> = { ok: true; value: T } | { ok: false; status: number };

export interface Backend {
  create(doc: ListDoc): Promise<BackendResult<{ id: string; editSecret: string; rev: number }>>;
  get(id: string): Promise<BackendResult<{ id: string; doc: ListDoc; rev: number; updatedAt: string | null }>>;
  put(
    id: string,
    secret: string,
    rev: number,
    doc: ListDoc,
    keepalive?: boolean
  ): Promise<BackendResult<{ rev: number; updatedAt: string }>>;
}

const API_BASE = '/api/list';

async function request<T>(url: string, init: RequestInit): Promise<BackendResult<T>> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    return { ok: false, status: 0 };
  }
  if (!res.ok) return { ok: false, status: res.status };
  try {
    return { ok: true, value: (await res.json()) as T };
  } catch {
    return { ok: false, status: 0 };
  }
}

export class HttpBackend implements Backend {
  create(doc: ListDoc) {
    return request<{ id: string; editSecret: string; rev: number }>(API_BASE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ doc }),
    });
  }

  get(id: string) {
    return request<{ id: string; doc: ListDoc; rev: number; updatedAt: string | null }>(
      `${API_BASE}/${encodeURIComponent(id)}`,
      { headers: { Accept: 'application/json' } }
    );
  }

  put(id: string, secret: string, rev: number, doc: ListDoc, keepalive = false) {
    return request<{ rev: number; updatedAt: string }>(`${API_BASE}/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}`, 'If-Match': String(rev) },
      body: JSON.stringify({ doc }),
      keepalive,
    });
  }
}

/** In-page stand-in with the Worker's semantics (403 wrong secret, 409 stale rev) and deterministic
 * ids (`demo-1`, `secret-1`, …). Lives only as long as the page; used under file://. */
export class MemoryBackend implements Backend {
  private lists = new Map<string, { doc: string; secret: string; rev: number; updatedAt: string }>();
  private seq = 0;

  async create(doc: ListDoc) {
    this.seq++;
    const id = `demo-${this.seq}`;
    const editSecret = `secret-${this.seq}`;
    this.lists.set(id, { doc: JSON.stringify(doc), secret: editSecret, rev: 1, updatedAt: new Date().toISOString() });
    return { ok: true as const, value: { id, editSecret, rev: 1 } };
  }

  async get(id: string) {
    const row = this.lists.get(id);
    if (!row) return { ok: false as const, status: 404 };
    return { ok: true as const, value: { id, doc: JSON.parse(row.doc) as ListDoc, rev: row.rev, updatedAt: row.updatedAt } };
  }

  async put(id: string, secret: string, rev: number, doc: ListDoc) {
    const row = this.lists.get(id);
    if (!row) return { ok: false as const, status: 404 };
    if (row.secret !== secret) return { ok: false as const, status: 403 };
    if (row.rev !== rev) return { ok: false as const, status: 409 };
    row.doc = JSON.stringify(doc);
    row.rev++;
    row.updatedAt = new Date().toISOString();
    return { ok: true as const, value: { rev: row.rev, updatedAt: row.updatedAt } };
  }
}

/**
 * NEVER fetch under `file://`, with ONE test-only seam: the journey harness's `mockFetch` step
 * installs an in-page fetch interceptor and sets `window.__journeyMockFetch`. In production (https)
 * the flag is never read.
 */
export function remoteEnabled(): boolean {
  if (typeof location === 'undefined') return false;
  if (location.protocol !== 'file:') return true;
  return (globalThis as { __journeyMockFetch?: boolean }).__journeyMockFetch === true;
}

const httpBackend = new HttpBackend();
const memoryBackend = new MemoryBackend();

function backend(): Backend {
  return remoteEnabled() ? httpBackend : memoryBackend;
}

// ── store ────────────────────────────────────────────────────────────────────────────────────

export const SAVE_DEBOUNCE_MS = 500;
const MSG_CONFLICT = 'Changed elsewhere — showing the latest version. Your last change may be lost.';
const MSG_RETRY = 'Couldn’t save — check your connection.';
const MSG_REJECTED = 'Save rejected.';

export class ListStore {
  private state: StoreState = { active: null, status: 'idle', message: null };
  private listeners = new Set<(state: StoreState) => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;
  private inflight = false;
  private saving: Promise<void> = Promise.resolve(); // the most recently started save
  private createdIds = new Set<string>();

  /** `pickBackend` is a test seam; the app always uses the default (Http in production, Memory under file://). */
  constructor(private readonly pickBackend: () => Backend = backend) {
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', () => void this.flush());
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') void this.flush();
      });
    }
  }

  getState(): StoreState {
    return this.state;
  }

  subscribe(listener: (state: StoreState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Load a list. With a secret the list is editable (the secret is verified on first save). */
  async open(id: string, secret: string | null): Promise<OpenResult> {
    // Await the pending save so reopening the same list (e.g. edit → share view) reads it back.
    await this.leaveActive();
    this.dirty = false; // anything still unsaved belonged to the list we just left (its status showed the error)
    const r = await this.pickBackend().get(id);
    if (!r.ok) return { ok: false, reason: r.status === 404 ? 'notfound' : 'error' };
    const { doc, rev, updatedAt } = r.value;
    this.set({ active: { id, secret, rev, doc, updatedAt }, status: 'idle', message: null });
    rememberDeviceList({ id, secret, title: doc.title, isTemplate: doc.isTemplate });
    return { ok: true };
  }

  /** Create a new list from `doc` and make it the active, editable list. */
  async create(doc: ListDoc): Promise<CreateResult> {
    if (bodyBytes(doc) > LIMITS.maxBodyBytes) return { ok: false, message: 'That list is too large to save.' };
    const r = await this.pickBackend().create(doc);
    if (!r.ok) {
      return {
        ok: false,
        message: r.status === 429 ? 'Too many new lists — try again in a minute.' : 'Couldn’t create the list — try again.',
      };
    }
    const { id, editSecret, rev } = r.value;
    this.createdIds.add(id);
    await this.leaveActive();
    this.dirty = false;
    this.set({ active: { id, secret: editSecret, rev, doc, updatedAt: null }, status: 'saved', message: null });
    rememberDeviceList({ id, secret: editSecret, title: doc.title, isTemplate: doc.isTemplate });
    return { ok: true, id, secret: editSecret };
  }

  /** True when this page created the list (the UI opens its share links straight away). */
  createdHere(id: string): boolean {
    return this.createdIds.has(id);
  }

  /**
   * Apply a pure doc op (see lib/doc.ts) to the active editable list and schedule a save.
   * Returns false (and changes nothing) when read-only, a no-op, or the result would exceed the size cap.
   */
  edit(op: (doc: ListDoc) => ListDoc): boolean {
    const cur = this.state.active;
    if (!cur || !cur.secret) return false;
    const doc = op(cur.doc);
    if (doc === cur.doc) return false;
    if (bodyBytes(doc) > LIMITS.maxBodyBytes) return false;

    this.set({ active: { ...cur, doc }, status: 'saving', message: null });
    if (doc.title !== cur.doc.title || doc.isTemplate !== cur.doc.isTemplate) {
      rememberDeviceList({ id: cur.id, secret: cur.secret, title: doc.title, isTemplate: doc.isTemplate });
    }
    this.dirty = true;
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.save();
    }, SAVE_DEBOUNCE_MS);
    return true;
  }

  /** Re-send the current doc now (the Retry button after an `error`). */
  retry(): void {
    if (!this.state.active?.secret) return;
    this.dirty = true;
    this.clearTimer();
    void this.save();
  }

  /** Send any pending edit immediately (keepalive so it survives page unload). */
  async flush(): Promise<void> {
    this.clearTimer();
    await this.save(true);
  }

  /** Back to the landing page: flush pending edits, then drop the active list. */
  async close(): Promise<void> {
    const id = this.state.active?.id;
    await this.leaveActive();
    // Only drop the list we were asked to leave (another may have been opened meanwhile).
    if (this.state.active && this.state.active.id === id) {
      this.dirty = false;
      this.set({ active: null, status: 'idle', message: null });
    }
  }

  // ── internal ──────────────────────────────────────────────────────────────────────────────

  private save(keepalive = false): Promise<void> {
    const cur = this.state.active;
    if (this.inflight || !this.dirty || !cur || !cur.secret) return Promise.resolve();

    this.inflight = true;
    this.dirty = false;
    this.saving = this.put(cur, cur.secret, keepalive);
    return this.saving;
  }

  private async put(cur: ActiveList, secret: string, keepalive: boolean): Promise<void> {
    if (this.state.status !== 'saving') this.set({ ...this.state, status: 'saving', message: null });
    const r = await this.pickBackend().put(cur.id, secret, cur.rev, cur.doc, keepalive);

    if (this.state.active?.id !== cur.id) {
      // The user switched lists mid-flight; this result no longer applies.
      this.inflight = false;
      if (this.dirty) void this.save();
      return;
    }

    if (r.ok) {
      this.inflight = false;
      const active = { ...this.state.active, rev: r.value.rev, updatedAt: r.value.updatedAt };
      if (this.dirty) {
        // Edits arrived while the PUT was in flight: send the latest doc with the new rev, once.
        this.set({ ...this.state, active });
        if (!this.timer) void this.save();
      } else {
        this.set({ active, status: 'saved', message: null });
      }
      return;
    }

    if (r.status === 409) {
      // Hold the in-flight lock across the reload so a queued save can't race it.
      const fresh = await this.pickBackend().get(cur.id);
      this.inflight = false;
      this.dirty = false;
      this.clearTimer();
      if (this.state.active?.id !== cur.id) return;
      const active = fresh.ok
        ? { ...this.state.active, doc: fresh.value.doc, rev: fresh.value.rev, updatedAt: fresh.value.updatedAt }
        : this.state.active;
      this.set({ active, status: 'conflict', message: MSG_CONFLICT });
      return;
    }

    this.inflight = false;
    const transient = r.status === 0 || r.status === 429 || r.status >= 500;
    if (transient) this.dirty = true; // keep it pending: the next edit or retry() re-sends it
    this.set({ ...this.state, status: 'error', message: transient ? MSG_RETRY : MSG_REJECTED });
  }

  /** Flush the current list's pending edit (if any) before switching away from it. */
  private async leaveActive(): Promise<void> {
    // Drain: wait out any in-flight PUT (and the follow-up it may start for edits made meanwhile),
    // then send whatever is still pending — so edits made during a save are not lost on leaving.
    for (;;) {
      this.clearTimer();
      if (this.inflight) {
        await this.saving;
        continue;
      }
      if (!this.dirty || !this.state.active?.secret) return;
      await this.save(true);
      if (this.state.status === 'error') return; // transient failure: the error status is shown; stop
    }
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private set(next: StoreState): void {
    this.state = next;
    for (const l of this.listeners) {
      try {
        l(next);
      } catch {
        /* a listener throwing must not break the others */
      }
    }
  }
}

// Singleton — the app imports this one instance.
export const listStore = new ListStore();
