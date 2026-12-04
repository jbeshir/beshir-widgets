import { useEffect, useRef, useState } from 'preact/hooks';
import {
  DEFAULT_TITLE,
  LIMITS,
  STATES,
  STATE_DESCRIPTIONS,
  STATE_LABELS,
  addGroup,
  canAddGroup,
  canAddItem,
  copyTitle,
  counts,
  duplicateDoc,
  resetStates,
  setTemplate,
  setTitle,
  type ItemState,
  type ListDoc,
} from '../lib/doc';
import { capabilityUrls, editHash } from '../lib/route';
import { listStore, type ActiveList, type SaveStatus } from '../store';
import { GroupCard } from './GroupCard';
import { CHIP_LABELS } from './ItemRow';
import { StateIcon } from './Icons';
import { ConfirmDialog, Dialog, useOverlay } from './Overlay';
import { DemoNote } from './Landing';

interface Props {
  active: ActiveList;
  status: SaveStatus;
  message: string | null;
}

export function ListView({ active, status, message }: Props) {
  const editable = active.secret !== null;
  const { doc } = active;
  const overlay = useOverlay();
  const [outstandingOnly, setOutstandingOnly] = useState(false);
  const addGroupRef = useRef<HTMLInputElement>(null);
  const resetRef = useRef<HTMLButtonElement>(null);
  const c = counts(doc);
  const allowItem = canAddItem(doc);

  function openDuplicate() {
    overlay.openDialog(<DuplicateDialog source={doc} onClose={overlay.closeDialog} />);
  }

  function confirmReset() {
    if (c.total === c.none) {
      overlay.toast('Nothing to reset — every item is To do');
      return;
    }
    overlay.openDialog(
      <ConfirmDialog
        title="Reset item states?"
        message="Every item goes back to “To do”. Items and groups are kept."
        confirmLabel="Reset states"
        onClose={overlay.closeDialog}
        onConfirm={() => {
          listStore.edit(resetStates);
          resetRef.current?.focus();
        }}
      />
    );
  }

  return (
    <div class="list-view" data-testid="list-view" data-mode={editable ? 'edit' : 'readonly'}>
      <div class="list-head">
        <a class="back-link" href="#" data-testid="back-to-lists">
          ← All lists
        </a>
        <div class="title-row">
          {editable ? <TitleInput title={doc.title} /> : <h2 class="list-title">{doc.title}</h2>}
          <div class="badges">
            {doc.isTemplate && <span class="badge" data-testid="template-badge">Template</span>}
            {!editable && <span class="badge" data-testid="readonly-badge">Read-only</span>}
          </div>
        </div>
        {editable && <SaveStatusSlot status={status} message={message} />}
      </div>

      <SharePanel active={active} open={editable && listStore.createdHere(active.id)} onDuplicate={openDuplicate} />

      {doc.groups.length === 0 && (
        <div class="empty-list" data-testid="empty-list">
          <p class="empty-title">This list is empty</p>
          {editable && <p>Add a group (like “Toiletries”) to start adding items.</p>}
          {editable && <AddGroupForm inputRef={addGroupRef} enabled={canAddGroup(doc)} />}
        </div>
      )}

      {/* Counters and the key mean nothing at zero items, so they wait until the first item. */}
      {c.total > 0 && (
        <div class="summary">
          <Counters c={c} />
          <Legend editable={editable} />
        </div>
      )}

      <div class="toolbar" role="group" aria-label="List actions">
        <button
          type="button"
          role="switch"
          aria-checked={outstandingOnly ? 'true' : 'false'}
          class="switch"
          data-testid="outstanding-toggle"
          onClick={() => setOutstandingOnly((v) => !v)}
        >
          <span class="switch-track" aria-hidden="true">
            <span class="switch-thumb" />
          </span>
          <span>Show only outstanding</span>
        </button>
        {editable && (
          <label class="check">
            <input
              type="checkbox"
              checked={doc.isTemplate}
              onChange={(e) => listStore.edit((d) => setTemplate(d, (e.target as HTMLInputElement).checked))}
              data-testid="template-toggle"
            />
            <span>Use as template</span>
          </label>
        )}
        <span class="toolbar-spacer" />
        <button type="button" class="btn" onClick={openDuplicate} data-testid="duplicate-list">
          {editable ? 'Duplicate…' : 'Duplicate to edit…'}
        </button>
        {editable && (
          <button ref={resetRef} type="button" class="btn" onClick={confirmReset} data-testid="reset-states">
            Reset states…
          </button>
        )}
      </div>

      {outstandingOnly && c.total > 0 && c.remaining === 0 && (
        <p class="all-packed" role="status" data-testid="all-packed">
          <StateIcon state="packed" /> Everything is packed
        </p>
      )}

      {doc.groups.length > 0 && (
        // On wide screens the board scrolls sideways; focusable so keyboard users can scroll it.
        <div
          class="groups"
          data-testid="groups"
          data-filter={outstandingOnly ? 'outstanding' : 'all'}
          role="region"
          aria-label="Groups"
          tabIndex={0}
        >
          {doc.groups.map((g, i) => (
            <GroupCard
              key={g.id}
              group={g}
              index={i}
              groups={doc.groups}
              editable={editable}
              outstandingOnly={outstandingOnly}
              canAddItem={allowItem}
              // The add-group form moves into the empty card when the last group goes, so focus after render.
              onDeleted={() => requestAnimationFrame(() => addGroupRef.current?.focus())}
            />
          ))}
        </div>
      )}

      {editable && doc.groups.length > 0 && <AddGroupForm inputRef={addGroupRef} enabled={canAddGroup(doc)} />}
    </div>
  );
}

// ── header bits ────────────────────────────────────────────────────────────────────────────

function TitleInput({ title }: { title: string }) {
  const [draft, setDraft] = useState(title);
  // Follow external changes (conflict reload, another list).
  useEffect(() => setDraft(title), [title]);
  function commit() {
    const next = draft.trim();
    if (next && next !== title) listStore.edit((d) => setTitle(d, next));
    else setDraft(title);
  }
  return (
    <>
      <label class="sr-only" for="list-title-input">
        List title
      </label>
      <input
        id="list-title-input"
        class="title-input"
        type="text"
        value={draft}
        maxLength={LIMITS.maxTitleLen}
        onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') setDraft(title);
        }}
        data-testid="list-title"
      />
    </>
  );
}

const STATUS_TEXT: Record<SaveStatus, { icon: string; text: string }> = {
  idle: { icon: '✓', text: 'Saved' },
  saved: { icon: '✓', text: 'Saved' },
  saving: { icon: '…', text: 'Saving' },
  error: { icon: '!', text: 'Not saved' },
  denied: { icon: '!', text: 'Not saved' },
  conflict: { icon: '↻', text: 'Reloaded' },
};

/** One status area with a reserved height: the pill, plus the reason (and Retry, unless the edit link
 * was refused) when a save failed. */
function SaveStatusSlot({ status, message }: { status: SaveStatus; message: string | null }) {
  const s = STATUS_TEXT[status];
  const problem = (status === 'error' || status === 'denied' || status === 'conflict') && message;
  return (
    <div class={`save-slot save-slot--${status}`}>
      <span class="save-status" role="status" data-testid="save-status" data-status={status}>
        <span aria-hidden="true" class="save-status-icon">
          {s.icon}
        </span>
        {s.text}
      </span>
      {problem && (
        <span class="save-message" role="alert" data-testid="save-message">
          {message}
        </span>
      )}
      {problem && status === 'error' && (
        <button type="button" class="btn btn-small" onClick={() => listStore.retry()} data-testid="save-retry">
          Retry
        </button>
      )}
    </div>
  );
}

// ── share panel ────────────────────────────────────────────────────────────────────────────

function SharePanel({ active, open, onDuplicate }: { active: ActiveList; open: boolean; onDuplicate: () => void }) {
  const urls = capabilityUrls(active.id, active.secret);
  return (
    <details class="share-panel" open={open} data-testid="share-panel">
      <summary class="section-title">Share links</summary>
      {urls.edit && (
        <LinkRow
          label="Edit link"
          help="Private — anyone with this link can edit. Bookmark it to come back."
          value={urls.edit}
          testid="copy-edit-link"
          inputTestid="edit-link-input"
        />
      )}
      <LinkRow
        label="Share link"
        help="Read-only — anyone with this link can view and duplicate."
        value={urls.share}
        testid="copy-share-link"
        inputTestid="share-link-input"
      />
      {!urls.edit && (
        <p class="share-help">
          Want your own copy?{' '}
          <button type="button" class="link-btn" onClick={onDuplicate}>
            Duplicate to edit
          </button>
        </p>
      )}
      <DemoNote />
    </details>
  );
}

function LinkRow({
  label,
  help,
  value,
  testid,
  inputTestid,
}: {
  label: string;
  help: string;
  value: string;
  testid: string;
  inputTestid: string;
}) {
  const overlay = useOverlay();
  const inputRef = useRef<HTMLInputElement>(null);
  const id = `link-${inputTestid}`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      overlay.toast('Link copied');
    } catch {
      // No clipboard API / permission: select the text so the user can copy it themselves.
      inputRef.current?.focus();
      inputRef.current?.select();
      overlay.toast('Link selected — copy it from the field');
    }
  }

  return (
    <div class="link-row">
      <label class="link-label" for={id}>
        {label}
      </label>
      <div class="link-field">
        <input
          ref={inputRef}
          id={id}
          class="text-input link-input"
          type="text"
          readOnly
          value={value}
          aria-describedby={`${id}-help`}
          onFocus={(e) => (e.target as HTMLInputElement).select()}
          data-testid={inputTestid}
        />
        <button type="button" class="btn" onClick={() => void copy()} data-testid={testid} aria-label={`Copy ${label.toLowerCase()}`}>
          Copy
        </button>
      </div>
      <p class="link-help" id={`${id}-help`}>
        {help}
      </p>
    </div>
  );
}

// ── counters + legend ──────────────────────────────────────────────────────────────────────

function Counters({ c }: { c: ReturnType<typeof counts> }) {
  const rows: { state: ItemState; label: string; n: number }[] = [
    { state: 'packed', label: 'Packed', n: c.packed },
    { state: 'confirm', label: 'Confirm', n: c.confirm },
    { state: 'skipped', label: 'Skipped', n: c.skipped },
    { state: 'handling', label: 'Needs handling', n: c.handling },
  ];
  return (
    <div class="counters" data-testid="counters">
      <div class="counter counter--remaining" data-testid="counter-remaining">
        <span class="counter-n">{c.remaining}</span>
        <span class="counter-label">
          <StateIcon state="none" /> Remaining
        </span>
      </div>
      <dl class="counter-list">
        <div class="counter">
          <dt>Total</dt>
          <dd>{c.total}</dd>
        </div>
        {rows.map((r) => (
          <div class={`counter counter--${r.state}`} key={r.state}>
            <dt>
              <StateIcon state={r.state} /> {r.label}
            </dt>
            <dd>{r.n}</dd>
          </div>
        ))}
      </dl>
      <span class="sr-only" role="status">
        {`${c.remaining} remaining of ${c.total}`}
      </span>
    </div>
  );
}

function Legend({ editable }: { editable: boolean }) {
  return (
    <section class="legend" aria-label="Key">
      <ul class="legend-chips" data-testid="legend">
        {STATES.map((s) => (
          <li key={s} class={`legend-chip swatch--${s}`}>
            <StateIcon state={s} />
            {s === 'handling' ? STATE_LABELS[s] : CHIP_LABELS[s]}
          </li>
        ))}
      </ul>
      <details class="legend-more">
        <summary>What do these mean?</summary>
        <ul class="legend-list">
          {STATES.map((s) => (
            <li key={s}>
              <strong>{STATE_LABELS[s]}</strong> — {STATE_DESCRIPTIONS[s]}
            </li>
          ))}
        </ul>
        <p class="legend-help">
          {editable
            ? 'Tap an item to switch it between To do and Packed. Use the menu button beside it for the other states, renaming and moving.'
            : 'Read-only view — duplicate to make your own editable copy.'}
        </p>
      </details>
    </section>
  );
}

// ── add group ──────────────────────────────────────────────────────────────────────────────

function AddGroupForm({ inputRef, enabled }: { inputRef: { current: HTMLInputElement | null }; enabled: boolean }) {
  const [draft, setDraft] = useState('');
  return (
    <form
      class="add-row add-group"
      onSubmit={(e) => {
        e.preventDefault();
        if (listStore.edit((d) => addGroup(d, draft))) setDraft('');
      }}
    >
      <label class="sr-only" for="add-group-input">
        New group name
      </label>
      <input
        ref={inputRef}
        id="add-group-input"
        class="text-input"
        type="text"
        placeholder={enabled ? 'New group name' : 'Group limit reached'}
        maxLength={LIMITS.maxGroupNameLen}
        value={draft}
        disabled={!enabled}
        onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
        data-testid="add-group-input"
      />
      <button type="submit" class="btn" disabled={!enabled} data-testid="add-group">
        Add group
      </button>
    </form>
  );
}

// ── duplicate ──────────────────────────────────────────────────────────────────────────────

function DuplicateDialog({ source, onClose }: { source: ListDoc; onClose: () => void }) {
  const [title, setTitleDraft] = useState(copyTitle(source.title));
  const [reset, setReset] = useState(source.isTemplate);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    if (busy) return;
    setBusy(true);
    setError(null);
    const r = await listStore.create(duplicateDoc(source, { resetStates: reset, title: title.trim() || DEFAULT_TITLE }));
    setBusy(false);
    if (!r.ok) {
      setError(r.message);
      return;
    }
    onClose();
    location.hash = editHash(r.id, r.secret);
  }

  return (
    <Dialog
      title="Duplicate list"
      testid="duplicate-dialog"
      onClose={onClose}
      onSubmit={() => void create()}
      footer={
        <>
          <button type="button" class="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" class="btn btn-primary" disabled={busy} data-testid="duplicate-create">
            {busy ? 'Creating…' : 'Create copy'}
          </button>
        </>
      }
    >
      <label class="field">
        <span class="field-label">Title</span>
        <input
          type="text"
          class="text-input"
          value={title}
          maxLength={LIMITS.maxTitleLen}
          onInput={(e) => setTitleDraft((e.target as HTMLInputElement).value)}
          data-testid="duplicate-title"
        />
      </label>
      <label class="check">
        <input
          type="checkbox"
          checked={reset}
          onChange={(e) => setReset((e.target as HTMLInputElement).checked)}
          data-testid="duplicate-reset"
        />
        <span>Reset item states (everything back to To do)</span>
      </label>
      <p class="field-help">The copy is a new list with its own links{source.isTemplate ? ', not a template' : ''}.</p>
      {error && (
        <p class="form-error" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}
