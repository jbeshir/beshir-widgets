// The packing-list document model: types, limits, the bundled starter set, counters and pure,
// immutable edit operations. Every op returns a NEW ListDoc (unchanged inputs are never mutated), so
// the store can keep the previous doc for comparisons and the UI can rely on reference equality.
//
// The Worker (worker/index.ts) imports these same types and limits and enforces them; the UI uses
// them to disable inputs before a save would be rejected.

export type ItemState = 'none' | 'packed' | 'confirm' | 'skipped' | 'handling';

export interface Item {
  id: string;
  text: string;
  state: ItemState;
}

export interface Group {
  id: string;
  name: string;
  items: Item[];
}

export interface ListDoc {
  title: string;
  isTemplate: boolean;
  groups: Group[];
}

export const LIMITS = {
  maxBodyBytes: 64 * 1024,
  maxGroups: 50,
  maxItems: 600,
  maxTitleLen: 120,
  maxGroupNameLen: 80,
  maxItemTextLen: 200,
  maxIdLen: 32,
} as const;

export const DEFAULT_TITLE = 'Packing list';
export const DEFAULT_GROUP_NAME = 'Untitled group';

/** Display order of the five states (legend, counters, state menu). */
export const STATES: readonly ItemState[] = ['none', 'packed', 'confirm', 'skipped', 'handling'];

export const STATE_LABELS: Record<ItemState, string> = {
  none: 'To do',
  packed: 'Packed',
  confirm: 'Confirm on exit',
  skipped: 'Skipped',
  handling: 'Needs handling',
};

export const STATE_DESCRIPTIONS: Record<ItemState, string> = {
  none: 'Not dealt with yet.',
  packed: 'In the bag.',
  confirm: 'Packed, but check it again on the way out.',
  skipped: 'Deliberately not taking it this time.',
  handling: 'Needs something done first (buy, find, charge…).',
};

// ── ids ──────────────────────────────────────────────────────────────────────────────────────

/** Short random base36 id. Math.random is fine here (ids only need to be unique within a doc) and
 * keeps journey captures deterministic, since the harness seeds Math.random. */
export function newId(): string {
  let id = '';
  while (id.length < 10) id += Math.random().toString(36).slice(2);
  return id.slice(0, 10);
}

// ── construction ─────────────────────────────────────────────────────────────────────────────

const STARTER: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['Pre-Departure Prep', ['Booked Time Off', 'Fully Charged Phone', 'Fully Charged Battery Pack', 'All Clothes Washed', 'Watered Plants', 'Put Rubbish Out']],
  ['Bags', ['Suitcase', 'Backpack']],
  ['Toiletries', ['Toothbrush', 'Toothpaste', 'Deodorant', 'Shampoo', 'Body Wash', 'Sunscreen', 'Hairbrush', 'Tissues', 'Medication']],
  ['Clothing (Including Worn)', ['Coat', 'Shoes', 'T-shirts', 'Trousers', 'Underwear', 'Socks', 'Sweater', 'Umbrella']],
  ['Electronics', ['USB Wall Charger', 'USB-C Cables', 'Battery Pack', 'Earbuds']],
  ['Travel Essentials', ['Phone', 'Keys', 'Wallet', 'Passport', 'Paper Tickets & Itinerary', 'Pen']],
  ['Digital Prep', ['Digital Travel Itinerary', 'Phone Data Package', 'Contact Details For Meeting People']],
  ['Snacks & Comfort', ['Water Bottle', 'Travel Food']],
];

/** A new list seeded with the bundled starter set, every item `none`. */
export function starterDoc(): ListDoc {
  return {
    title: DEFAULT_TITLE,
    isTemplate: false,
    groups: STARTER.map(([name, items]) => ({
      id: newId(),
      name,
      items: items.map((text) => ({ id: newId(), text, state: 'none' as const })),
    })),
  };
}

export function emptyDoc(): ListDoc {
  return { title: DEFAULT_TITLE, isTemplate: false, groups: [] };
}

// ── queries ──────────────────────────────────────────────────────────────────────────────────

export interface Counts {
  total: number;
  /** none + handling — what still needs doing. */
  remaining: number;
  none: number;
  packed: number;
  confirm: number;
  skipped: number;
  handling: number;
}

/** Invariant: total = remaining + packed + confirm + skipped (handling is a subset of remaining). */
export function counts(doc: ListDoc): Counts {
  const c: Counts = { total: 0, remaining: 0, none: 0, packed: 0, confirm: 0, skipped: 0, handling: 0 };
  for (const g of doc.groups) {
    for (const it of g.items) {
      c.total++;
      c[it.state]++;
    }
  }
  c.remaining = c.none + c.handling;
  return c;
}

/** Shown by the "outstanding only" filter. */
export function isOutstanding(state: ItemState): boolean {
  return state === 'none' || state === 'handling';
}

export function itemCount(doc: ListDoc): number {
  return doc.groups.reduce((n, g) => n + g.items.length, 0);
}

export function canAddGroup(doc: ListDoc): boolean {
  return doc.groups.length < LIMITS.maxGroups;
}

export function canAddItem(doc: ListDoc): boolean {
  return itemCount(doc) < LIMITS.maxItems;
}

/** UTF-8 size of the request body the store would send for this doc. */
export function bodyBytes(doc: ListDoc): number {
  return new TextEncoder().encode(JSON.stringify({ doc })).length;
}

export function findItem(doc: ListDoc, itemId: string): { group: Group; index: number; item: Item } | null {
  for (const group of doc.groups) {
    const index = group.items.findIndex((it) => it.id === itemId);
    if (index >= 0) return { group, index, item: group.items[index] };
  }
  return null;
}

/** Primary tap rule: none → packed, packed → none, any other state → packed. */
export function tapState(state: ItemState): ItemState {
  return state === 'packed' ? 'none' : 'packed';
}

// ── edit ops (pure) ──────────────────────────────────────────────────────────────────────────

export function setTitle(doc: ListDoc, title: string): ListDoc {
  const next = title.slice(0, LIMITS.maxTitleLen);
  return next === doc.title ? doc : { ...doc, title: next };
}

export function setTemplate(doc: ListDoc, isTemplate: boolean): ListDoc {
  return isTemplate === doc.isTemplate ? doc : { ...doc, isTemplate };
}

export function addGroup(doc: ListDoc, name: string): ListDoc {
  if (!canAddGroup(doc)) return doc;
  const clean = name.trim().slice(0, LIMITS.maxGroupNameLen) || DEFAULT_GROUP_NAME;
  return { ...doc, groups: [...doc.groups, { id: newId(), name: clean, items: [] }] };
}

export function renameGroup(doc: ListDoc, groupId: string, name: string): ListDoc {
  const clean = name.trim().slice(0, LIMITS.maxGroupNameLen);
  const group = doc.groups.find((g) => g.id === groupId);
  if (!clean || !group || group.name === clean) return doc;
  return mapGroup(doc, groupId, (g) => ({ ...g, name: clean }));
}

export function deleteGroup(doc: ListDoc, groupId: string): ListDoc {
  if (!doc.groups.some((g) => g.id === groupId)) return doc;
  return { ...doc, groups: doc.groups.filter((g) => g.id !== groupId) };
}

/** Move a group one place earlier (-1) or later (+1); no-op at the ends. */
export function moveGroup(doc: ListDoc, groupId: string, delta: -1 | 1): ListDoc {
  const i = doc.groups.findIndex((g) => g.id === groupId);
  const groups = swap(doc.groups, i, i + delta);
  return groups === doc.groups ? doc : { ...doc, groups };
}

export function addItem(doc: ListDoc, groupId: string, text: string): ListDoc {
  const clean = text.trim().slice(0, LIMITS.maxItemTextLen);
  if (!clean || !canAddItem(doc)) return doc;
  return mapGroup(doc, groupId, (g) => ({ ...g, items: [...g.items, { id: newId(), text: clean, state: 'none' }] }));
}

export function renameItem(doc: ListDoc, itemId: string, text: string): ListDoc {
  const clean = text.trim().slice(0, LIMITS.maxItemTextLen);
  if (!clean || findItem(doc, itemId)?.item.text === clean) return doc;
  return mapItem(doc, itemId, (it) => ({ ...it, text: clean }));
}

export function deleteItem(doc: ListDoc, itemId: string): ListDoc {
  const found = findItem(doc, itemId);
  if (!found) return doc;
  return mapGroup(doc, found.group.id, (g) => ({ ...g, items: g.items.filter((it) => it.id !== itemId) }));
}

/** Move an item one place up (-1) or down (+1) within its group; no-op at the ends. */
export function moveItem(doc: ListDoc, itemId: string, delta: -1 | 1): ListDoc {
  const found = findItem(doc, itemId);
  return found ? moveItemTo(doc, itemId, found.index + delta) : doc;
}

/** Move an item to position `index` (clamped) within its own group; no-op if it is already there. */
export function moveItemTo(doc: ListDoc, itemId: string, index: number): ListDoc {
  const found = findItem(doc, itemId);
  if (!found) return doc;
  const to = Math.max(0, Math.min(index, found.group.items.length - 1));
  if (to === found.index) return doc;
  const items = found.group.items.filter((it) => it.id !== itemId);
  items.splice(to, 0, found.item);
  return mapGroup(doc, found.group.id, (g) => ({ ...g, items }));
}

/** Move an item to the end of another group. */
export function moveItemToGroup(doc: ListDoc, itemId: string, targetGroupId: string): ListDoc {
  const found = findItem(doc, itemId);
  if (!found || found.group.id === targetGroupId || !doc.groups.some((g) => g.id === targetGroupId)) return doc;
  return {
    ...doc,
    groups: doc.groups.map((g) => {
      if (g.id === found.group.id) return { ...g, items: g.items.filter((it) => it.id !== itemId) };
      if (g.id === targetGroupId) return { ...g, items: [...g.items, found.item] };
      return g;
    }),
  };
}

export function setState(doc: ListDoc, itemId: string, state: ItemState): ListDoc {
  if (findItem(doc, itemId)?.item.state === state) return doc;
  return mapItem(doc, itemId, (it) => ({ ...it, state }));
}

/** Apply the primary tap rule (see tapState) to one item. */
export function toggleItem(doc: ListDoc, itemId: string): ListDoc {
  return mapItem(doc, itemId, (it) => ({ ...it, state: tapState(it.state) }));
}

export function resetStates(doc: ListDoc): ListDoc {
  if (counts(doc).none === itemCount(doc)) return doc;
  return {
    ...doc,
    groups: doc.groups.map((g) => ({ ...g, items: g.items.map((it) => (it.state === 'none' ? it : { ...it, state: 'none' })) })),
  };
}

export function copyTitle(title: string): string {
  return `Copy of ${title}`.slice(0, LIMITS.maxTitleLen);
}

/**
 * A fresh copy for a new list: new group/item ids, never a template, title from `opts.title`
 * (default "Copy of <title>"), and every state reset to `none` when `opts.resetStates` is set.
 */
export function duplicateDoc(doc: ListDoc, opts: { resetStates: boolean; title?: string }): ListDoc {
  const title = (opts.title ?? copyTitle(doc.title)).trim().slice(0, LIMITS.maxTitleLen) || DEFAULT_TITLE;
  return {
    title,
    isTemplate: false,
    groups: doc.groups.map((g) => ({
      id: newId(),
      name: g.name,
      items: g.items.map((it) => ({ id: newId(), text: it.text, state: opts.resetStates ? 'none' : it.state })),
    })),
  };
}

// ── internals ────────────────────────────────────────────────────────────────────────────────

// Ops return the SAME doc object when nothing changes; the store relies on this to skip no-op saves.
function mapGroup(doc: ListDoc, groupId: string, fn: (g: Group) => Group): ListDoc {
  return { ...doc, groups: doc.groups.map((g) => (g.id === groupId ? fn(g) : g)) };
}

function mapItem(doc: ListDoc, itemId: string, fn: (it: Item) => Item): ListDoc {
  const found = findItem(doc, itemId);
  if (!found) return doc;
  return mapGroup(doc, found.group.id, (g) => ({ ...g, items: g.items.map((it) => (it.id === itemId ? fn(it) : it)) }));
}

/** Returns a new array with positions i and j swapped, or the same array if either is out of range. */
function swap<T>(arr: T[], i: number, j: number): T[] {
  if (i < 0 || j < 0 || i >= arr.length || j >= arr.length) return arr;
  const next = arr.slice();
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}
