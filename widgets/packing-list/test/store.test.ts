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
