// The single overlay layer. App renders <OverlayRoot> as the LAST child of the widget root and every
// floating layer — popover menus, dialogs, toasts — renders inside it (no portal library). Stacking is
// the token scale in theme.css: --z-popover < --z-dialog < --z-toast. Components reach it through
// useOverlay(): openMenu / openDialog / toast.
import { createContext, type ComponentChildren, type VNode } from 'preact';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

// ── API ────────────────────────────────────────────────────────────────────────────────────

export type MenuEntry =
  | { type: 'radio'; label: string; checked: boolean; icon?: VNode; onSelect: () => void }
  | { type: 'action'; label: string; disabled?: boolean; danger?: boolean; onSelect: () => void }
  | { type: 'separator' };

export interface MenuRequest {
  /** Stable id of the trigger, so it can reflect aria-expanded. */
  ownerId: string;
  anchor: HTMLElement;
  label: string;
  testid: string;
  entries: MenuEntry[];
  /** Which item gets focus on open. Default: the checked radio, else the first item. */
  focus?: 'first' | 'last';
}

export interface OverlayApi {
  openMenuId: string | null;
  openMenu(req: MenuRequest): void;
  closeMenu(): void;
  /** Show a dialog; focus returns to whatever was focused when it opened. */
  openDialog(node: VNode): void;
  closeDialog(): void;
  toast(message: string): void;
}

export const OverlayContext = createContext<OverlayApi | null>(null);

export function useOverlay(): OverlayApi {
  const api = useContext(OverlayContext);
  if (!api) throw new Error('useOverlay outside OverlayContext');
  return api;
}

export const MENU_ID = 'overlay-menu';
const TOAST_MS = 4000;

/** Overlay state + API, owned by App. */
export function useOverlayState() {
  const [menu, setMenu] = useState<MenuRequest | null>(null);
  const [dialog, setDialog] = useState<{ node: VNode; returnFocus: HTMLElement | null } | null>(null);
  const [toastMsg, setToastMsg] = useState<{ text: string; n: number } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);

  const api: OverlayApi = {
    openMenuId: menu?.ownerId ?? null,
    openMenu: (req) => setMenu(req),
    closeMenu: () => setMenu(null),
    openDialog: (node) => {
      setMenu(null);
      setDialog({ node, returnFocus: document.activeElement as HTMLElement | null });
    },
    closeDialog: () => setDialog(null),
    toast: (text) => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
      setToastMsg((prev) => ({ text, n: (prev?.n ?? 0) + 1 }));
      toastTimer.current = setTimeout(() => setToastMsg(null), TOAST_MS);
    },
  };
  return { api, menu, dialog, toastMsg };
}

// ── root ───────────────────────────────────────────────────────────────────────────────────

export function OverlayRoot({
  api,
  menu,
  dialog,
  toastMsg,
}: ReturnType<typeof useOverlayState>) {
  return (
    <div class="overlay-root">
      {menu && <Menu key={menu.ownerId} req={menu} onClose={api.closeMenu} />}
      {dialog && <DialogHost returnFocus={dialog.returnFocus}>{dialog.node}</DialogHost>}
      <div class="toast-region" aria-live="polite">
        {toastMsg && (
          <div class="toast" data-testid="toast" key={toastMsg.n}>
            {toastMsg.text}
          </div>
        )}
      </div>
    </div>
  );
}

// ── menu ───────────────────────────────────────────────────────────────────────────────────

function Menu({ req, onClose }: { req: MenuRequest; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [layoutTick, setLayoutTick] = useState(0);

  const items = (): HTMLElement[] =>
    Array.from(ref.current?.querySelectorAll<HTMLElement>('[role^=menuitem]') ?? []);

  function close(returnFocus: boolean) {
    onClose();
    if (returnFocus && req.anchor.isConnected) req.anchor.focus();
  }

  // Position from the anchor rect (document coordinates; the overlay root has no positioned
  // ancestor): below the trigger, right-aligned with it, flipped above when there is no room below,
  // clamped inside the viewport horizontally.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const a = req.anchor.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const gap = 4;
    let top = a.bottom + gap;
    if (top + h > vh && a.top - gap - h >= 0) top = a.top - gap - h;
    const left = Math.min(Math.max(8, a.right - w), Math.max(8, vw - w - 8));
    setPos({ top: top + window.scrollY, left: left + window.scrollX });
  }, [req, layoutTick]);

  // Initial focus once positioned (layout effect: focus lands in the same commit that shows the menu).
  useLayoutEffect(() => {
    if (!pos) return;
    const list = items();
    let target = list[0];
    if (req.focus === 'last') target = list[list.length - 1];
    else if (req.focus !== 'first') target = list.find((b) => b.getAttribute('aria-checked') === 'true') ?? list[0];
    target?.focus();
    // Only on first positioning.
  }, [pos === null]);

  // Outside pointer closes (without stealing focus back). A viewport resize, or any scroll (the
  // board and its columns scroll on their own), re-positions it next to its trigger.
  useEffect(() => {
    function onDown(e: PointerEvent) {
      const t = e.target as Node;
      if (ref.current?.contains(t) || req.anchor.contains(t)) return;
      onClose();
    }
    function reposition() {
      setLayoutTick((n) => n + 1);
    }
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('resize', reposition);
    document.addEventListener('scroll', reposition, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('resize', reposition);
      document.removeEventListener('scroll', reposition, true);
    };
  }, [req]);

  function onKeyDown(e: KeyboardEvent) {
    const list = items();
    const i = list.indexOf(document.activeElement as HTMLElement);
    let next: HTMLElement | undefined;
    switch (e.key) {
      case 'ArrowDown':
        next = list[(i + 1) % list.length];
        break;
      case 'ArrowUp':
        next = list[(i - 1 + list.length) % list.length];
        break;
      case 'Home':
        next = list[0];
        break;
      case 'End':
        next = list[list.length - 1];
        break;
      case 'Escape':
      case 'Tab':
        e.preventDefault();
        close(true);
        return;
      default:
        return;
    }
    e.preventDefault();
    next?.focus();
  }

  function select(entry: Exclude<MenuEntry, { type: 'separator' }>) {
    if (entry.type === 'action' && entry.disabled) return;
    close(true); // focus back on the trigger first, so a dialog opened by onSelect returns there
    entry.onSelect();
  }

  return (
    <div
      ref={ref}
      id={MENU_ID}
      class="menu"
      role="menu"
      aria-label={req.label}
      data-testid={req.testid}
      style={pos ? { top: `${pos.top}px`, left: `${pos.left}px` } : { visibility: 'hidden', top: '0', left: '0' }}
      onKeyDown={onKeyDown}
    >
      {req.entries.map((entry, i) =>
        entry.type === 'separator' ? (
          <div key={`sep-${i}`} class="menu-sep" role="separator" />
        ) : entry.type === 'radio' ? (
          <button
            key={entry.label}
            type="button"
            role="menuitemradio"
            aria-checked={entry.checked ? 'true' : 'false'}
            tabIndex={-1}
            class="menu-item menu-item--radio"
            onClick={() => select(entry)}
          >
            <span class="menu-check" aria-hidden="true">{entry.checked ? '●' : ''}</span>
            {entry.icon}
            <span>{entry.label}</span>
          </button>
        ) : (
          <button
            key={entry.label}
            type="button"
            role="menuitem"
            tabIndex={-1}
            aria-disabled={entry.disabled ? 'true' : undefined}
            class={`menu-item${entry.danger ? ' menu-item--danger' : ''}`}
            onClick={() => select(entry)}
          >
            {entry.label}
          </button>
        )
      )}
    </div>
  );
}

// ── dialogs ────────────────────────────────────────────────────────────────────────────────

/** Restores focus to the element that was focused when the dialog opened. */
function DialogHost({ returnFocus, children }: { returnFocus: HTMLElement | null; children: ComponentChildren }) {
  useEffect(
    () => () => {
      if (returnFocus?.isConnected) returnFocus.focus();
    },
    [returnFocus]
  );
  return <>{children}</>;
}

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

let dialogSeq = 0;

/** Modal dialog chrome: backdrop, focus trap, Escape and backdrop-click close. */
export function Dialog({
  title,
  testid,
  onClose,
  children,
  footer,
  onSubmit,
}: {
  title: string;
  testid: string;
  onClose: () => void;
  children: ComponentChildren;
  footer: ComponentChildren;
  onSubmit?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [titleId] = useState(() => `dialog-title-${++dialogSeq}`);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const first = el.querySelector<HTMLElement>('[data-autofocus]') ?? el.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus();
    if (first instanceof HTMLInputElement && first.type === 'text') first.select();
  }, []);

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== 'Tab' || !ref.current) return;
    const list = Array.from(ref.current.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (list.length === 0) return;
    const firstEl = list[0];
    const lastEl = list[list.length - 1];
    if (e.shiftKey && document.activeElement === firstEl) {
      e.preventDefault();
      lastEl.focus();
    } else if (!e.shiftKey && document.activeElement === lastEl) {
      e.preventDefault();
      firstEl.focus();
    }
  }

  return (
    <div
      class="dialog-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        class="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid={testid}
        onKeyDown={onKeyDown}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit?.();
          }}
        >
          <h2 id={titleId} class="dialog-title">
            {title}
          </h2>
          <div class="dialog-body">{children}</div>
          <div class="dialog-actions">{footer}</div>
        </form>
      </div>
    </div>
  );
}

/** Yes/no confirmation (testid confirm-dialog). */
export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  onConfirm,
  onClose,
}: {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      title={title}
      testid="confirm-dialog"
      onClose={onClose}
      onSubmit={() => {
        onClose();
        onConfirm();
      }}
      footer={
        <>
          <button type="button" class="btn" onClick={onClose} data-autofocus>
            Cancel
          </button>
          <button type="submit" class="btn btn-danger" data-testid="confirm-ok">
            {confirmLabel}
          </button>
        </>
      }
    >
      <p>{message}</p>
    </Dialog>
  );
}

/** Single text field (rename group / item). */
export function TextDialog({
  title,
  label,
  initial,
  maxLength,
  submitLabel,
  onSubmit,
  onClose,
}: {
  title: string;
  label: string;
  initial: string;
  maxLength: number;
  submitLabel: string;
  onSubmit: (value: string) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  const valid = value.trim().length > 0;
  return (
    <Dialog
      title={title}
      testid="text-dialog"
      onClose={onClose}
      onSubmit={() => {
        if (!valid) return;
        onClose();
        onSubmit(value);
      }}
      footer={
        <>
          <button type="button" class="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" class="btn btn-primary" disabled={!valid}>
            {submitLabel}
          </button>
        </>
      }
    >
      <label class="field">
        <span class="field-label">{label}</span>
        <input
          type="text"
          class="text-input"
          value={value}
          maxLength={maxLength}
          onInput={(e) => setValue((e.target as HTMLInputElement).value)}
          data-testid="text-dialog-input"
        />
      </label>
    </Dialog>
  );
}
