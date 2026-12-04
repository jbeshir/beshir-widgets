// ListStore save-sequencing tests, against the in-page MemoryBackend with a slowed-down PUT so a
// save is genuinely in flight while further edits arrive. Runs in the same workers pool as the
// other suites; the store's window/localStorage hooks are guarded and simply inactive here.
import { describe, it, expect } from 'vitest';
import { ListStore, MemoryBackend, type Backend } from '../src/store';
import { starterDoc, toggleItem } from '../src/lib/doc';

function slowBackend(delayMs: number): Backend {
  const mem = new MemoryBackend();
  return {
    create: (doc) => mem.create(doc),
    get: (id) => mem.get(id),
    put: async (id, secret, rev, doc) => {
      await new Promise((r) => setTimeout(r, delayMs));
      return mem.put(id, secret, rev, doc);
    },
  };
}

describe('ListStore', () => {
  it('keeps edits made while a save is in flight when leaving the list', async () => {
    const be = slowBackend(50);
    const store = new ListStore(() => be);
    const created = await store.create(starterDoc());
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const [a, b] = store.getState().active!.doc.groups[0].items;

    store.edit((d) => toggleItem(d, a.id));
    store.retry(); // send A now (skip the debounce) so a PUT is in flight
    store.edit((d) => toggleItem(d, b.id)); // B arrives mid-flight
    await store.close();

    const r = await be.get(created.id);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const [ra, rb] = r.value.doc.groups[0].items;
    expect([ra.state, rb.state]).toEqual(['packed', 'packed']);
    expect(store.getState().active).toBeNull();
  });

  it('coalesces rapid edits without self-conflicting', async () => {
    const be = slowBackend(20);
    const store = new ListStore(() => be);
    const created = await store.create(starterDoc());
    if (!created.ok) throw new Error('create failed');
    const ids = store.getState().active!.doc.groups[2].items.map((i) => i.id);
    for (const id of ids) {
      store.edit((d) => toggleItem(d, id));
      store.retry();
    }
    await store.close();
    const r = await be.get(created.id);
    if (!r.ok) throw new Error('get failed');
    expect(r.value.doc.groups[2].items.every((i) => i.state === 'packed')).toBe(true);
  });
});

// A MemoryBackend with knobs: failing/slow PUTs and GETs, and a log of every PUT sent.
function knobBackend() {
  const mem = new MemoryBackend();
  const knobs = {
    putDelay: 0,
    putStatus: null as number | null, // when set, every PUT fails with this status
    getFails: false,
    getDelay: (_id: string) => 0,
    puts: [] as { rev: number; keepalive: boolean }[],
  };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const be: Backend = {
    create: (doc) => mem.create(doc),
    get: async (id) => {
      await sleep(knobs.getDelay(id));
      return knobs.getFails ? { ok: false as const, status: 0 } : mem.get(id);
    },
    put: async (id, secret, rev, doc, keepalive = false) => {
      knobs.puts.push({ rev, keepalive });
      await sleep(knobs.putDelay);
      return knobs.putStatus !== null ? { ok: false as const, status: knobs.putStatus } : mem.put(id, secret, rev, doc);
    },
  };
  return { be, mem, knobs };
}

function waitForStatus(store: ListStore, status: string): Promise<void> {
  return new Promise((resolve) => {
    if (store.getState().status === status) return resolve();
    const unsub = store.subscribe((s) => {
      if (s.status === status) {
        unsub();
        resolve();
      }
    });
  });
}

describe('ListStore failure handling', () => {
  it('keeps an edit that failed to save when leaving the list, until discard()', async () => {
    const { be, knobs } = knobBackend();
    const store = new ListStore(() => be);
    const created = await store.create(starterDoc());
    if (!created.ok) throw new Error('create failed');
    const other = await be.create(starterDoc());
    if (!other.ok) throw new Error('create failed');
    const a = store.getState().active!.doc.groups[0].items[0];

    knobs.putStatus = 500;
    store.edit((d) => toggleItem(d, a.id));
    expect(await store.close()).toBe(false); // the flush on leaving failed too: the list is kept
    expect(store.getState().status).toBe('error');
    expect(store.getState().active?.doc.groups[0].items[0].state).toBe('packed');
    expect(await store.open(other.value.id, null)).toEqual({ ok: false, reason: 'unsaved' });
    expect(store.getState().active?.id).toBe(created.id);

    knobs.putStatus = null; // back online: Retry saves it and leaving now succeeds
    store.retry();
    expect(await store.close()).toBe(true);
    expect(store.getState().active).toBeNull();
    const r = await be.get(created.id);
    if (!r.ok) throw new Error('get failed');
    expect(r.value.doc.groups[0].items[0].state).toBe('packed');

    await store.open(created.id, created.secret);
    knobs.putStatus = 500;
    store.edit((d) => toggleItem(d, a.id));
    expect(await store.close()).toBe(false);
    store.discard(); // the user agreed to lose it
    expect(store.getState()).toEqual({ active: null, status: 'idle', message: null });
    expect((await store.open(other.value.id, null)).ok).toBe(true);
  });

  it('flush(unloading) sends the latest doc with keepalive while a PUT is in flight, against the next rev', async () => {
    const { be, knobs } = knobBackend();
    knobs.putDelay = 50;
    const store = new ListStore(() => be);
    const created = await store.create(starterDoc());
    if (!created.ok) throw new Error('create failed');
    const [a, b] = store.getState().active!.doc.groups[0].items;

    store.edit((d) => toggleItem(d, a.id));
    store.retry(); // PUT #1 (rev 1) in flight
    store.edit((d) => toggleItem(d, b.id)); // B arrives mid-flight
    await store.flush(true); // pagehide
    expect(knobs.puts).toEqual([
      { rev: 1, keepalive: false },
      { rev: 2, keepalive: true },
    ]);

    // Had the page survived, the normal follow-up 409s against the unload save and reloads it.
    await waitForStatus(store, 'conflict');
    const r = await be.get(created.id);
    if (!r.ok) throw new Error('get failed');
    const [ra, rb] = r.value.doc.groups[0].items;
    expect([ra.state, rb.state]).toEqual(['packed', 'packed']);
    expect(store.getState().active?.doc).toEqual(r.value.doc); // nothing lost
  });

  it('flush() without unloading leaves an in-flight PUT to its follow-up', async () => {
    const { be, knobs } = knobBackend();
    knobs.putDelay = 20;
    const store = new ListStore(() => be);
    const created = await store.create(starterDoc());
    if (!created.ok) throw new Error('create failed');
    const [a, b] = store.getState().active!.doc.groups[0].items;
    store.edit((d) => toggleItem(d, a.id));
    store.retry();
    store.edit((d) => toggleItem(d, b.id));
    await store.flush(); // hidden tab: the page is still alive
    await store.close();
    expect(knobs.puts).toEqual([
      { rev: 1, keepalive: false },
      { rev: 2, keepalive: false },
    ]);
  });

  it('a 409 whose reload fails shows a retryable error, not "showing the latest version"', async () => {
    const { be, mem, knobs } = knobBackend();
    const store = new ListStore(() => be);
    const created = await store.create(starterDoc());
    if (!created.ok) throw new Error('create failed');
    const [a, b] = store.getState().active!.doc.groups[0].items;
    // Someone else saves first (rev 1 → 2).
    await mem.put(created.id, created.secret, 1, toggleItem(starterDoc(), b.id));

    knobs.getFails = true;
    store.edit((d) => toggleItem(d, a.id));
    store.retry();
    await waitForStatus(store, 'error');
    expect(store.getState().message).not.toMatch(/showing the latest version/);
    expect(store.getState().active?.rev).toBe(1);

    knobs.getFails = false;
    store.retry(); // 409 again → the reload now works
    await waitForStatus(store, 'conflict');
    expect(store.getState().message).toMatch(/showing the latest version/);
    expect(store.getState().active?.rev).toBe(2);
  });

  it('a refused edit secret is reported as an invalid link, not retryable', async () => {
    const { be } = knobBackend();
    const store = new ListStore(() => be);
    const created = await store.create(starterDoc());
    if (!created.ok) throw new Error('create failed');
    await store.open(created.id, 'wrong-secret');
    const a = store.getState().active!.doc.groups[0].items[0];
    store.edit((d) => toggleItem(d, a.id));
    store.retry();
    await waitForStatus(store, 'denied');
    expect(store.getState().message).toMatch(/edit link isn’t valid/);
    expect(await store.close()).toBe(true); // nothing retryable is held back
  });

  it('open() ignores a response for a list that is no longer the one requested', async () => {
    const { be, knobs } = knobBackend();
    const store = new ListStore(() => be);
    const slow = await be.create(starterDoc());
    const fast = await be.create(starterDoc());
    if (!slow.ok || !fast.ok) throw new Error('create failed');
    knobs.getDelay = (id) => (id === slow.value.id ? 50 : 0);

    const first = store.open(slow.value.id, null);
    const second = store.open(fast.value.id, null);
    expect(await second).toEqual({ ok: true });
    expect(await first).toEqual({ ok: false, reason: 'superseded' });
    expect(store.getState().active?.id).toBe(fast.value.id);
  });
});
