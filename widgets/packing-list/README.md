# Packing List

A shareable packing checklist, embedded as a single-page Preact widget served via
Cloudflare Workers, with a small list API backed by Cloudflare D1.

## Features

- **Landing** — *Create new list* (seeded with the bundled starter set: 8 groups, 40 items,
  all To do) or *Start empty*. Lists you created or opened on this device appear under
  **Templates** and **Your lists**, each with a *Forget* button (shortcuts only).
- **Five item states** — To do ○, Packed ✓, Confirm on exit ↻, Skipped ⊖, Needs handling ⚠.
  Each state has an icon and a label as well as a tint. A compact key shows the five state
  chips (the key spells out *Needs handling*; item rows use the short *Handle*), with the meanings and usage hint under *What do these mean?*. Tapping
  an item's row toggles To do ↔ Packed (any other state → Packed). The row's ⋯ button opens a
  menu with the five states (radio items), then *Rename…*, *Move up*, *Move down*,
  *Move to group…* (a dialog with a group picker) and *Delete*. It supports the keyboard
  fully: arrows, Home/End, Escape, and focus returns to the button. In edit mode each row also
  has a grip handle on the left: drag it (mouse or touch) to reorder the item within its group.
  A line shows where it will land. Only the handle blocks touch scrolling, and *Move up* /
  *Move down* stay the keyboard path. The read-only view has no handle.
- **Counters** — Remaining (To do + Needs handling) shown prominently, plus Total, Packed,
  Confirm, Skipped and Needs handling, updated live. The five smaller tiles sit in a
  two- or three-column grid with the last tile spanning two columns, so no cell is left empty.
  Counters and the key appear once the list has at least one item.
- **Show only outstanding** — a switch that hides everything except To do and Needs handling.
  A finished group collapses to "All done", and a finished list shows "Everything is packed".
  When marking an item hides it, focus moves to the next visible item in the group (else the
  previous one, else the group heading).
- **Editing** — rename the list inline. Add groups. Each group's ⋯ menu has Rename, Move
  earlier/later, and Delete (asks first if the group has items). Add items at the bottom of
  each group. The UI enforces the Worker's limits (inputs disable at the caps). Empty groups say so. An
  empty list shows a *This list is empty* card near the top with the *Add group* form inside it.
- **Templates and duplicates** — tick *Use as template* to get a Template badge. *Duplicate…*
  works from any list, including a read-only one. It opens a dialog with the title prefilled
  "Copy of …" and a *Reset item states* option, which is on by default when the source is a
  template. *Reset states…* sets everything back to To do after a confirmation, then focus
  returns to the button; if nothing has a state yet it just says so in a toast.
- **Saving** — one status area under the title: a pill shows Saving / Saved / Not saved /
  Reloaded (Saved is green, Not saved red, Reloaded amber). When a save fails the reason and
  a *Retry* button appear beside it. If someone else saved first, it says so (no Retry) and
  loads the latest version (or, if that load fails, shows an error with Retry). An invalid
  edit link says so, with no Retry. Leaving a list whose last change couldn't be saved asks
  first; cancelling stays on the list.
- **Sharing** — a collapsible *Share links* section holds the private edit link and the
  read-only share link, each with a Copy button. It is open right after you create or
  duplicate a list, collapsed otherwise. Copying shows a toast at the top of the screen. If
  the clipboard is unavailable, the link is selected with a "Link selected — copy it from the field" hint. The read-only
  view (Read-only badge) shows the list without any controls and offers *Duplicate to edit*.
- **Kanban board** — from 720 px wide, groups sit side by side as fixed 288 px columns in list
  order, so adding or removing items never moves other groups. When they don't all fit, the
  board scrolls sideways inside itself (it is focusable, named *Groups*, so the keyboard can
  scroll it too). Each column is capped at `max(20rem, 100dvh - 3rem)`; a longer item list
  scrolls inside its column while the heading, count, ⋯ menu and *Add item* row stay visible
  (a whole column fits on screen once the page is scrolled to the board).
  Below 720 px (two columns no longer fit) groups stack full width and the page scrolls.
- **Accessible and responsive** — Item and menu targets are at least 44 px, and every button is at least 44 px on
  phones and touch screens, except the pointer-only drag handle (28 × 44 px, kept narrow so
  item text keeps its width). Focus rings are always visible. Dialogs trap focus and close
  with Escape or the backdrop. Menus, dialogs and toasts all render in one overlay root with a
  z-index token scale. Light/dark themes, reduced motion, and iframe-ready (auto-height via
  `postMessage`). In any iframe the columns use a fixed `36rem` cap instead of the viewport one:
  the host sizes the frame from the reported height, so a viewport-relative cap would feed
  back on itself and grow the frame every time.
- **Offline preview** — opened from `file://` (or with no API), lists live in the page only.
  A note says so.

## Storage

Lists are **remote-by-default**, stored in Cloudflare D1 and reached by capability URLs.
There is no durable local copy: `localStorage` holds only a non-authoritative "your lists on
this device" shortcut list (`packing-list:device-lists:v1`, max 50, with Forget per entry),
so clearing it loses the shortcuts, never a list.

- **Edit URL** `…/#/l/<id>/<secret>` — the secret lives in the URL fragment, so it never
  reaches the server or its logs. Grants editing. Anyone with this link can edit.
- **Share URL** `…/#/l/<id>` — read-only view, with a "Duplicate to edit" action.

A list is one JSON document (`{ title, isTemplate, groups: [{ id, name, items: [{ id, text,
state }] }] }`) stored in a single column; see `schema.sql`.

### API (`worker/index.ts`)

| Route | Purpose |
|---|---|
| `POST /api/list` | Create from `{ doc }`; returns `{ id, editSecret, rev: 1 }` (201). Rate-limited (429). |
| `GET /api/list/:id` | Read; returns `{ id, doc, rev, updatedAt }` (never the secret hash), or 404. |
| `PUT /api/list/:id` | Edit with `{ doc }`; `Authorization: Bearer <secret>` + `If-Match: <rev>`; returns `{ id, rev, updatedAt }`. 401 missing secret, 403 wrong secret, 400 bad `If-Match`, 409 stale rev, 404. |

The id is 128-bit and the secret 256-bit (both base64url). Only the SHA-256 hash of the
secret is stored, compared in constant time; edits use optimistic concurrency (`If-Match` +
a conditional `UPDATE … WHERE id = ? AND rev = ?`). The Worker validates and normalises every
doc (trims strings, unknown state → `none`, blank title → "Packing list", unique ids) and
rejects bad shapes with 400.

**Limits** (Worker-enforced; mirrored in `src/lib/doc.ts` so the UI disables inputs first):
request body ≤ 64 KiB (413 otherwise), ≤ 50 groups, ≤ 600 items, title ≤ 120 characters,
group name ≤ 80, item text ≤ 200.

### Store seam (`src/store.ts`)

`ListStore` is the single persistence seam; the UI never touches the API or `localStorage`
directly. It talks to a `Backend` (`create`, `get`, `put`) chosen **per call**:

- `HttpBackend` — `fetch` against `/api/list`; used whenever the page is served over http(s).
- `MemoryBackend` — an in-page `Map` with the same semantics (403/409, rev bumps) and
  deterministic ids (`demo-1`, `secret-1`, …). Used under `file://`, so the offline render and
  journey gates never touch the network. A journey that installs a `mockFetch` (which sets
  `window.__journeyMockFetch`) opts back into `HttpBackend` against the in-page interceptor.

Edits apply instantly and are saved on a 500 ms debounce, with at most one `PUT` in flight;
edits made meanwhile are coalesced into one follow-up `PUT` with the new rev, so rapid taps
never conflict with themselves. A 409 (someone else saved first) reloads the server copy and
shows a conflict notice; a network/5xx failure shows "Couldn't save" with a Retry and is
re-sent on the next change; 401/403 shows "This edit link isn't valid" with no Retry.
Pending edits are flushed on `pagehide` / hidden visibility (with `keepalive`). If a `PUT` is
still in flight at `pagehide`, the latest doc is sent at once (fire-and-forget) against the rev
that `PUT` will produce (rev + 1), since the usual follow-up may never run during unload. If the
in-flight `PUT` fails it usually just gets a 409 — but if it failed because exactly one other save
landed meanwhile, the unload save overwrites that one (last writer wins); this narrow window is
accepted over losing the edits made during the `PUT`. `close()`/`open()` keep a list whose edit still failed to
save (the app asks before `discard()`), and `open()` ignores a response that a newer
`open()`/`close()` has superseded.

### One-time Cloudflare setup

The production database has been created and its id is in `wrangler.jsonc`. To recreate it
(e.g. in another Cloudflare account):

```bash
cd widgets/packing-list

# 1. Create the database (name must match wrangler.jsonc).
npx wrangler d1 create widget-packing-list

# 2. Paste the returned database_id into wrangler.jsonc → d1_databases[0].database_id,
#    replacing the existing id.

# 3. Create the table.
npx wrangler d1 execute widget-packing-list --remote --file=./schema.sql
```

The deploy token also needs **D1 → Edit**.

`POST /api/list` is unauthenticated by design, so creation is rate-limited inside the Worker
via the native `ratelimits` binding (`CREATE_LIMITER` in `wrangler.jsonc`, namespace `1004`,
10 creates per minute per IP) — no dashboard WAF rule is required. The limit is per-colo and
best-effort, which is proportionate here; tighten it, or add a bot gate on create, if abuse
ever shows up.

## Data

`static` mode: the only bundled data is the starter set in `src/lib/doc.ts` (original content
written for this widget). Nothing external is fetched.

## Dev / build

```bash
npm install          # install dependencies
npm run dev          # Vite dev server (SPA only; use `npx wrangler dev` for the API + local D1)
npm run build        # production build → dist/
npm run typecheck    # typecheck the SPA and the Worker
npm test             # Worker/D1 + doc-logic tests via vitest-pool-workers (offline)
npm run favicon      # regenerate public/favicon.ico from public/favicon.svg
```

For `npx wrangler dev`, apply the schema to the local D1 first:
`npx wrangler d1 execute widget-packing-list --local --file=./schema.sql`.

## Embed

```html
<iframe
  id="packing-list-frame"
  src="https://packing-list.widgets.beshir.org"
  loading="lazy"
  style="width:100%;height:820px;border:0"
></iframe>
```

Inside an iframe the widget drops its outer page chrome (append `?embed=0` to keep it). It
posts `{ type: "resize", height }` to the parent whenever its height changes; listen for it
to size the frame automatically:

```js
window.addEventListener('message', (e) => {
  if (e.data?.type === 'resize') {
    document.getElementById('packing-list-frame').style.height = e.data.height + 'px';
  }
});
```

## Deployment

The widget deploys as a Cloudflare Worker (`widget-packing-list`) serving static assets from
`dist/` and the `/api/*` list routes (`run_worker_first`). After the one-time D1 setup above,
`npm run build` then `npx wrangler deploy`.
