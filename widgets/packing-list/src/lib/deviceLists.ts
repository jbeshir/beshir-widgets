// "Your lists on this device" — a non-authoritative convenience list in localStorage.
//
// The durable store is D1 (see store.ts); this list is ONLY a quick-access shortcut so a returning
// visitor can reopen lists and templates they made or opened here without digging through
// bookmarks. Clearing it loses nothing but the shortcuts — every list still lives at its capability
// URL. It records the edit secret so the shortcut links straight into edit mode; treat it as
// device-local and disposable, never as the source of truth for a list.

export interface DeviceList {
  id: string;
  secret: string | null; // null when only ever opened read-only on this device
  title: string;
  isTemplate: boolean;
  savedAt: string; // ISO-8601
}

const KEY = 'packing-list:device-lists:v1';
const MAX = 50;

function readAll(): DeviceList[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const v = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter(
      (e): e is DeviceList =>
        e && typeof e.id === 'string' && typeof e.title === 'string' && typeof e.savedAt === 'string'
    );
  } catch {
    return [];
  }
}

function writeAll(list: DeviceList[]): void {
  try {
    // Most-recently-saved first, so the cap drops the oldest shortcuts.
    const sorted = list.slice().sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    localStorage.setItem(KEY, JSON.stringify(sorted.slice(0, MAX)));
  } catch {
    /* storage may be unavailable (private mode / quota); the list is optional, so degrade silently */
  }
}

/** Most-recently-saved first. */
export function listDeviceLists(): DeviceList[] {
  return readAll().sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

/** Record (or refresh) a list shortcut. A later entry with a real secret upgrades a read-only one. */
export function rememberDeviceList(entry: Omit<DeviceList, 'savedAt'>): void {
  const list = readAll();
  const existing = list.find((e) => e.id === entry.id);
  const savedAt = new Date().toISOString();
  if (existing) {
    existing.title = entry.title;
    existing.isTemplate = entry.isTemplate;
    if (entry.secret) existing.secret = entry.secret; // never downgrade a known secret to null
    existing.savedAt = savedAt;
  } else {
    list.push({ ...entry, savedAt });
  }
  writeAll(list);
}

export function forgetDeviceList(id: string): void {
  writeAll(readAll().filter((e) => e.id !== id));
}
