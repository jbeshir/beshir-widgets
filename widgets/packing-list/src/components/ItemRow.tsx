import type { JSX } from 'preact';
import { useRef, useState } from 'preact/hooks';
import {
  LIMITS,
  STATES,
  STATE_LABELS,
  deleteItem,
  isOutstanding,
  moveItem,
  moveItemToGroup,
  renameItem,
  setState,
  tapState,
  type Group,
  type Item,
  type ItemState,
} from '../lib/doc';
import { listStore } from '../store';
import { GripIcon, MoreIcon, StateIcon } from './Icons';
import { Dialog, MENU_ID, TextDialog, useOverlay, type MenuEntry } from './Overlay';

/** Compact chip labels (the full label is in the accessible name, legend and menu). */
export const CHIP_LABELS: Record<ItemState, string> = {
  none: 'To do',
  packed: 'Packed',
  confirm: 'Confirm',
  skipped: 'Skipped',
  handling: 'Handle',
};

function Chip({ state }: { state: ItemState }) {
  return (
    <span class="chip" aria-hidden="true">
      <StateIcon state={state} />
      <span class="chip-label">{CHIP_LABELS[state]}</span>
    </span>
  );
}

type PointerHandler = (e: JSX.TargetedPointerEvent<HTMLButtonElement>) => void;

/** Pointer handlers for the drag handle, owned by GroupCard (which knows the other rows). */
export interface DragHandlers {
  onPointerDown: PointerHandler;
  onPointerMove: PointerHandler;
  onPointerUp: PointerHandler;
  onPointerCancel: PointerHandler;
}

interface Props {
  item: Item;
  group: Group;
  index: number;
  groups: Group[];
  editable: boolean;
  /** Called after the item is deleted, so focus has somewhere sensible to go. */
  onDeleted: () => void;
  /** Set while the outstanding filter is on: moves focus away before the row is hidden. */
  onHidden?: () => void;
  /** Edit mode: handlers for the drag handle. */
  drag?: DragHandlers;
  /** Set while this row is being dragged: its vertical offset from where the drag started. */
  dragOffset?: number;
  /** Draw the drop indicator above or below this row. */
  dropLine?: 'before' | 'after';
}

export function ItemRow({ item, group, index, groups, editable, onDeleted, onHidden, drag, dragOffset, dropLine }: Props) {
  const overlay = useOverlay();
  const menuBtn = useRef<HTMLButtonElement>(null);
  const ownerId = `item-${item.id}`;
  const expanded = overlay.openMenuId === ownerId;
  const label = STATE_LABELS[item.state];
  // The toggle's name must contain its visible chip text (label in name), e.g. "Handle (Needs handling)".
  const chip = CHIP_LABELS[item.state];
  const toggleState = label.includes(chip) ? label : `${chip} (${label})`;

  if (!editable) {
    return (
      <li class="item" data-testid="item" data-state={item.state} data-item-id={item.id}>
        <div class="item-main item-main--static">
          <span class="item-text">
            <span class="sr-only">{label}: </span>
            {item.text}
          </span>
          <Chip state={item.state} />
        </div>
      </li>
    );
  }

  function changeState(next: ItemState) {
    if (listStore.edit((d) => setState(d, item.id, next)) && onHidden && !isOutstanding(next)) onHidden();
  }

  function openMenu(focus?: 'first' | 'last') {
    if (!menuBtn.current) return;
    const entries: MenuEntry[] = [
      ...STATES.map(
        (s): MenuEntry => ({
          type: 'radio',
          label: STATE_LABELS[s],
          checked: s === item.state,
          icon: <StateIcon state={s} />,
          onSelect: () => changeState(s),
        })
      ),
      { type: 'separator' },
      {
        type: 'action',
        label: 'Rename…',
        onSelect: () =>
          overlay.openDialog(
            <TextDialog
              title="Rename item"
              label="Item"
              initial={item.text}
              maxLength={LIMITS.maxItemTextLen}
              submitLabel="Rename"
              onClose={overlay.closeDialog}
              onSubmit={(v) => void listStore.edit((d) => renameItem(d, item.id, v))}
            />
          ),
      },
      {
        type: 'action',
        label: 'Move up',
        disabled: index === 0,
        onSelect: () => void listStore.edit((d) => moveItem(d, item.id, -1)),
      },
      {
        type: 'action',
        label: 'Move down',
        disabled: index === group.items.length - 1,
        onSelect: () => void listStore.edit((d) => moveItem(d, item.id, 1)),
      },
      {
        type: 'action',
        label: 'Move to group…',
        disabled: groups.length < 2,
        onSelect: () =>
          overlay.openDialog(
            <MoveDialog item={item} from={group} groups={groups} onClose={overlay.closeDialog} />
          ),
      },
      {
        type: 'action',
        label: 'Delete',
        danger: true,
        onSelect: () => {
          listStore.edit((d) => deleteItem(d, item.id));
          onDeleted();
        },
      },
    ];
    overlay.openMenu({
      ownerId,
      anchor: menuBtn.current,
      label: `${item.text} — state and actions`,
      testid: 'item-menu',
      entries,
      focus,
    });
  }

  const dragging = dragOffset !== undefined;
  return (
    <li
      class={dragging ? 'item item--dragging' : 'item'}
      data-testid="item"
      data-state={item.state}
      data-item-id={item.id}
      data-drop={dropLine}
      style={dragging ? { transform: `translateY(${dragOffset}px)` } : undefined}
    >
      {drag && (
        // Pointer-only affordance; keyboard users reorder with Move up / Move down in the item menu.
        <button
          type="button"
          class="drag-handle"
          data-testid="item-drag-handle"
          tabIndex={-1}
          aria-label={`Reorder ${item.text}`}
          aria-description="Drag up or down. With a keyboard, use Move up or Move down in the item menu."
          {...drag}
        >
          <GripIcon />
        </button>
      )}
      <button
        type="button"
        class="item-main"
        data-testid="item-toggle"
        aria-label={`${item.text}: ${toggleState}`}
        aria-description={item.state === 'packed' ? 'Activate to mark as to do' : 'Activate to mark as packed'}
        onClick={() => changeState(tapState(item.state))}
      >
        <span class="item-text" aria-hidden="true">
          {item.text}
        </span>
        <Chip state={item.state} />
      </button>
      <button
        ref={menuBtn}
        type="button"
        class="icon-btn item-menu-btn"
        data-testid="item-menu-button"
        aria-haspopup="menu"
        aria-expanded={expanded ? 'true' : 'false'}
        aria-controls={expanded ? MENU_ID : undefined}
        aria-label={`${item.text}: ${label}. Change state or edit`}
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
    </li>
  );
}

function MoveDialog({ item, from, groups, onClose }: { item: Item; from: Group; groups: Group[]; onClose: () => void }) {
  const others = groups.filter((g) => g.id !== from.id);
  const [target, setTarget] = useState(others[0]?.id ?? '');
  function submit() {
    if (!target) return;
    onClose();
    listStore.edit((d) => moveItemToGroup(d, item.id, target));
    // The row is re-created in its new group, so the original trigger is gone: refocus the new one.
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-item-id="${item.id}"] [data-testid=item-menu-button]`)?.focus()
    );
  }
  return (
    <Dialog
      title={`Move “${item.text}”`}
      testid="move-dialog"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <button type="button" class="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" class="btn btn-primary" disabled={!target}>
            Move
          </button>
        </>
      }
    >
      <label class="field">
        <span class="field-label">Move to group</span>
        <select
          class="select-input"
          value={target}
          onChange={(e) => setTarget((e.target as HTMLSelectElement).value)}
          data-testid="move-select"
        >
          {others.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
      </label>
      <p class="field-help">It goes to the end of that group.</p>
    </Dialog>
  );
}
