import { useRef, useState } from 'preact/hooks';
import {
  LIMITS,
  addItem,
  deleteGroup,
  isOutstanding,
  moveGroup,
  moveItemTo,
  renameGroup,
  type Group,
} from '../lib/doc';
import { listStore } from '../store';
import { MoreIcon } from './Icons';
import { ItemRow, type DragHandlers } from './ItemRow';
import { ConfirmDialog, MENU_ID, TextDialog, useOverlay } from './Overlay';

interface Props {
  group: Group;
  index: number;
  groups: Group[];
  editable: boolean;
  outstandingOnly: boolean;
  canAddItem: boolean;
  /** Focus target after this group is deleted. */
  onDeleted: () => void;
}

export function GroupCard({ group, index, groups, editable, outstandingOnly, canAddItem, onDeleted }: Props) {
  const overlay = useOverlay();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const menuBtn = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState('');
  const listRef = useRef<HTMLUListElement>(null);
  /** The row being dragged by its handle: pointer offset since pointerdown and the drop slot among the other visible rows. */
  const [drag, setDrag] = useState<{ id: string; startY: number; dy: number; slot: number } | null>(null);
  const ownerId = `group-${group.id}`;
  const expanded = overlay.openMenuId === ownerId;
  const headingId = `group-h-${group.id}`;

  const left = group.items.filter((it) => isOutstanding(it.state)).length;
  const visible = outstandingOnly ? group.items.filter((it) => isOutstanding(it.state)) : group.items;
  const allDone = outstandingOnly && group.items.length > 0 && visible.length === 0;

  function remove() {
    listStore.edit((d) => deleteGroup(d, group.id));
    onDeleted();
  }

  function openMenu(focus?: 'first' | 'last') {
    if (!menuBtn.current) return;
    overlay.openMenu({
      ownerId,
      anchor: menuBtn.current,
      label: `${group.name} — group actions`,
      testid: 'group-menu',
      focus: focus ?? 'first',
      entries: [
        {
          type: 'action',
          label: 'Rename…',
          onSelect: () =>
            overlay.openDialog(
              <TextDialog
                title="Rename group"
                label="Group name"
                initial={group.name}
                maxLength={LIMITS.maxGroupNameLen}
                submitLabel="Rename"
                onClose={overlay.closeDialog}
                onSubmit={(v) => void listStore.edit((d) => renameGroup(d, group.id, v))}
              />
            ),
        },
        {
          type: 'action',
          label: 'Move earlier',
          disabled: index === 0,
          onSelect: () => void listStore.edit((d) => moveGroup(d, group.id, -1)),
        },
        {
          type: 'action',
          label: 'Move later',
          disabled: index === groups.length - 1,
          onSelect: () => void listStore.edit((d) => moveGroup(d, group.id, 1)),
        },
        { type: 'separator' },
        {
          type: 'action',
          label: 'Delete group',
          danger: true,
          onSelect: () => {
            if (group.items.length === 0) {
              remove();
              return;
            }
            overlay.openDialog(
              <ConfirmDialog
                title={`Delete “${group.name}”?`}
                message={`This also deletes its ${group.items.length} item${group.items.length === 1 ? '' : 's'}.`}
                confirmLabel="Delete group"
                onClose={overlay.closeDialog}
                onConfirm={remove}
              />
            );
          },
        },
      ],
    });
  }

  // With the filter on, a row that stops being outstanding disappears: focus the next visible item,
  // else the previous one, else the group heading.
  function focusAfterHiding(itemId: string) {
    const i = visible.findIndex((it) => it.id === itemId);
    const target = visible[i + 1] ?? visible[i - 1];
    const toggle =
      target && document.querySelector<HTMLElement>(`[data-item-id="${target.id}"] [data-testid=item-toggle]`);
    (toggle ?? headingRef.current)?.focus();
  }

  // ── drag to reorder (within this group) ──
  // The slot is how many of the other visible rows sit above the pointer. Those rows never move
  // during a drag (only the dragged row is translated), so their rects are a stable reference.
  function slotAt(id: string, y: number): number {
    const rows = [...(listRef.current?.children ?? [])].filter((li) => (li as HTMLElement).dataset.itemId !== id);
    return rows.filter((li) => {
      const r = li.getBoundingClientRect();
      return r.top + r.height / 2 < y;
    }).length;
  }

  // Drop position in the full group: before the visible row now at `slot`, else just after the last
  // visible row (rows hidden by the outstanding filter keep their relative order).
  function dropIndex(id: string, slot: number): number {
    const others = group.items.filter((it) => it.id !== id);
    const shown = visible.filter((it) => it.id !== id);
    return slot < shown.length ? others.indexOf(shown[slot]) : others.indexOf(shown[shown.length - 1]) + 1;
  }

  function dragHandlers(id: string): DragHandlers {
    return {
      onPointerDown: (e) => {
        if (e.button !== 0) return;
        e.preventDefault(); // no text selection or focus shuffle
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        setDrag({ id, startY: e.clientY, dy: 0, slot: slotAt(id, e.clientY) });
      },
      onPointerMove: (e) => {
        if (drag?.id === id) setDrag({ ...drag, dy: e.clientY - drag.startY, slot: slotAt(id, e.clientY) });
      },
      onPointerUp: () => {
        if (drag?.id !== id) return;
        setDrag(null);
        // Dropping back in its own slot (the line is hidden) must not shuffle it past rows the filter hides.
        if (drag.slot !== dragFrom) listStore.edit((d) => moveItemTo(d, id, dropIndex(id, drag.slot)));
      },
      onPointerCancel: () => setDrag(null),
    };
  }

  // Where to draw the insertion line: hidden when dropping would leave the row where it is.
  const dragFrom = drag ? visible.findIndex((it) => it.id === drag.id) : -1;
  const shownOthers = drag ? visible.filter((it) => it.id !== drag.id) : [];
  const dropLine = (itemId: string): 'before' | 'after' | undefined => {
    if (!drag || drag.slot === dragFrom) return undefined;
    if (shownOthers[drag.slot]?.id === itemId) return 'before';
    if (drag.slot === shownOthers.length && shownOthers[shownOthers.length - 1]?.id === itemId) return 'after';
    return undefined;
  };

  function submitItem(e: Event) {
    e.preventDefault();
    if (listStore.edit((d) => addItem(d, group.id, draft))) {
      setDraft('');
      // A capped column scrolls its list; bring the new last item into view once it renders.
      requestAnimationFrame(() => listRef.current && (listRef.current.scrollTop = listRef.current.scrollHeight));
    }
    inputRef.current?.focus();
  }

  return (
    <section class="group" data-testid="group" aria-labelledby={headingId}>
      <header class="group-head">
        <h2 class="group-name" id={headingId} ref={headingRef} tabIndex={-1}>
          {group.name}
        </h2>
        {group.items.length > 0 && <span class="group-left">{left === 0 ? 'Done' : `${left} left`}</span>}
        {editable && (
          <button
            ref={menuBtn}
            type="button"
            class="icon-btn"
            data-testid="group-menu-button"
            aria-haspopup="menu"
            aria-expanded={expanded ? 'true' : 'false'}
            aria-controls={expanded ? MENU_ID : undefined}
            aria-label={`${group.name}: group actions`}
            onClick={() => (expanded ? overlay.closeMenu() : openMenu())}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                openMenu(e.key === 'ArrowDown' ? 'first' : 'last');
              }
            }}
          >
            <MoreIcon />
          </button>
        )}
      </header>

      {group.items.length === 0 ? (
        <p class="group-note" data-testid="group-empty">
          No items yet
        </p>
      ) : allDone ? (
        <p class="group-note group-note--done" data-testid="group-done">
          All done
        </p>
      ) : (
        <ul class="items" aria-label={group.name} ref={listRef}>
          {visible.map((item) => (
            <ItemRow
              key={item.id}
              item={item}
              group={group}
              index={group.items.indexOf(item)}
              groups={groups}
              editable={editable}
              onDeleted={() => headingRef.current?.focus()}
              onHidden={outstandingOnly ? () => focusAfterHiding(item.id) : undefined}
              drag={editable ? dragHandlers(item.id) : undefined}
              dragOffset={drag?.id === item.id ? drag.dy : undefined}
              dropLine={dropLine(item.id)}
            />
          ))}
        </ul>
      )}

      {editable && (
        <form class="add-row" onSubmit={submitItem}>
          <label class="sr-only" for={`add-item-${group.id}`}>
            Add item to {group.name}
          </label>
          <input
            ref={inputRef}
            id={`add-item-${group.id}`}
            class="text-input"
            type="text"
            placeholder={canAddItem ? 'Add item' : 'Item limit reached'}
            maxLength={LIMITS.maxItemTextLen}
            value={draft}
            disabled={!canAddItem}
            onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
            data-testid="add-item-input"
          />
          <button type="submit" class="btn" disabled={!canAddItem || !draft.trim()} data-testid="add-item-button">
            Add
          </button>
        </form>
      )}
    </section>
  );
}
