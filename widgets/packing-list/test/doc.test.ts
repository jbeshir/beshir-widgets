// Pure doc-logic tests (src/lib/doc.ts). They need no bindings; they share the workers pool with
// worker.test.ts so the suite has a single TS toolchain.
import { describe, it, expect } from 'vitest';
import {
  counts,
  duplicateDoc,
  moveItem,
  moveItemTo,
  moveItemToGroup,
  setState,
  starterDoc,
  tapState,
  toggleItem,
  type ItemState,
  type ListDoc,
} from '../src/lib/doc';

function weekend(): ListDoc {
  // FINDINGS.md §2 validation example.
  const states: [string, ItemState][] = [
    ['Toothbrush', 'packed'], ['Passport', 'confirm'], ['Charger', 'none'], ['Jacket', 'confirm'],
    ['Umbrella', 'skipped'], ['Sunscreen', 'handling'], ['Socks', 'packed'], ['Laptop', 'none'],
    ['Hat', 'handling'], ['Book', 'packed'],
  ];
  return {
    title: 'Weekend',
    isTemplate: true,
    groups: [
      { id: 'a', name: 'A', items: states.slice(0, 5).map(([text, state], i) => ({ id: `i${i + 1}`, text, state })) },
      { id: 'b', name: 'B', items: states.slice(5).map(([text, state], i) => ({ id: `i${i + 6}`, text, state })) },
    ],
  };
}

describe('counts', () => {
  it('matches the worked example and its invariant', () => {
    const c = counts(weekend());
    expect(c).toEqual({ total: 10, remaining: 4, none: 2, packed: 3, confirm: 2, skipped: 1, handling: 2 });
    expect(c.remaining + c.packed + c.confirm + c.skipped).toBe(c.total);
  });

  it('starter set has 40 items in 8 groups, all to do', () => {
    const doc = starterDoc();
    expect(doc.groups.map((g) => g.name)).toEqual([
      'Pre-Departure Prep', 'Bags', 'Toiletries', 'Clothing (Including Worn)', 'Electronics',
      'Travel Essentials', 'Digital Prep', 'Snacks & Comfort',
    ]);
    const c = counts(doc);
    expect(c.total).toBe(40);
    expect(c.none).toBe(40);
    const ids = doc.groups.flatMap((g) => [g.id, ...g.items.map((it) => it.id)]);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('tap toggle', () => {
  it('none ↔ packed; any other state → packed', () => {
    expect(tapState('none')).toBe('packed');
    expect(tapState('packed')).toBe('none');
    expect(tapState('confirm')).toBe('packed');
    expect(tapState('skipped')).toBe('packed');
    expect(tapState('handling')).toBe('packed');
  });

  it('is immutable and updates counters', () => {
    const doc = weekend();
    const next = toggleItem(doc, 'i3'); // Charger none → packed
    expect(doc.groups[0].items[2].state).toBe('none');
    expect(counts(next).packed).toBe(4);
    expect(counts(next).remaining).toBe(3);
    const back = toggleItem(next, 'i3');
    expect(counts(back).remaining).toBe(4);
    const handled = toggleItem(doc, 'i6'); // Sunscreen handling → packed
    expect(counts(handled)).toMatchObject({ remaining: 3, handling: 1 });
    expect(setState(doc, 'i1', 'packed')).toBe(doc); // no-op returns the same doc
  });
});

describe('duplicateDoc', () => {
  it('copies structure with fresh ids, resets states, clears the template flag', () => {
    const src = weekend();
    const copy = duplicateDoc(src, { resetStates: true });
    expect(copy.title).toBe('Copy of Weekend');
    expect(copy.isTemplate).toBe(false);
    expect(copy.groups.map((g) => g.items.map((it) => it.text))).toEqual(src.groups.map((g) => g.items.map((it) => it.text)));
    expect(counts(copy)).toEqual({ total: 10, remaining: 10, none: 10, packed: 0, confirm: 0, skipped: 0, handling: 0 });
    const srcIds = new Set(src.groups.flatMap((g) => [g.id, ...g.items.map((it) => it.id)]));
    for (const g of copy.groups) {
      expect(srcIds.has(g.id)).toBe(false);
      for (const it of g.items) expect(srcIds.has(it.id)).toBe(false);
    }
    expect(counts(src).packed).toBe(3); // source unchanged
  });

  it('keeps states when not resetting and truncates a long title', () => {
    const src = { ...weekend(), title: 'x'.repeat(120) };
    const copy = duplicateDoc(src, { resetStates: false });
    expect(counts(copy)).toEqual(counts(src));
    expect(copy.title.length).toBe(120);
    expect(copy.title.startsWith('Copy of ')).toBe(true);
  });
});

describe('moveItemToGroup', () => {
  it('moves an item to the end of the target group, keeping its state', () => {
    const doc = weekend();
    const next = moveItemToGroup(doc, 'i2', 'b');
    expect(next.groups[0].items.map((it) => it.id)).toEqual(['i1', 'i3', 'i4', 'i5']);
    expect(next.groups[1].items.at(-1)).toEqual({ id: 'i2', text: 'Passport', state: 'confirm' });
    expect(counts(next)).toEqual(counts(doc));
    expect(moveItemToGroup(doc, 'i2', 'a')).toBe(doc); // same group: no-op
    expect(moveItemToGroup(doc, 'i2', 'missing')).toBe(doc);
  });
});

describe('moveItemTo', () => {
  const ids = (doc: ListDoc) => doc.groups.map((g) => g.items.map((it) => it.id));

  it('moves an item to an index within its own group only', () => {
    const doc = weekend();
    expect(ids(moveItemTo(doc, 'i1', 3))).toEqual([['i2', 'i3', 'i4', 'i1', 'i5'], ['i6', 'i7', 'i8', 'i9', 'i10']]);
    expect(ids(moveItemTo(doc, 'i5', 0))).toEqual([['i5', 'i1', 'i2', 'i3', 'i4'], ['i6', 'i7', 'i8', 'i9', 'i10']]);
    expect(ids(moveItemTo(doc, 'i2', 99))[0]).toEqual(['i1', 'i3', 'i4', 'i5', 'i2']); // clamped
    expect(ids(doc)[0]).toEqual(['i1', 'i2', 'i3', 'i4', 'i5']); // input untouched
  });

  it('returns the same doc when nothing moves', () => {
    const doc = weekend();
    expect(moveItemTo(doc, 'i3', 2)).toBe(doc);
    expect(moveItemTo(doc, 'i1', -1)).toBe(doc);
    expect(moveItemTo(doc, 'missing', 0)).toBe(doc);
    expect(moveItem(doc, 'i5', 1)).toBe(doc);
    expect(ids(moveItem(doc, 'i5', -1))[0]).toEqual(['i1', 'i2', 'i3', 'i5', 'i4']);
  });
});
