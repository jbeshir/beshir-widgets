// Inline SVG state icons. Shapes differ at 16 px (circle / check / loop arrow / dash / warning
// triangle) so state never relies on colour alone; every use is paired with a text label.
import type { JSX } from 'preact';
import type { ItemState } from '../lib/doc';

const PATHS: Record<ItemState, JSX.Element> = {
  none: <circle cx="10" cy="10" r="6.5" />,
  packed: <path d="M4.5 10.5l3.5 3.5 7.5-8" />,
  confirm: (
    <>
      <path d="M15.5 10a5.5 5.5 0 1 1-1.8-4.1" />
      <path d="M14.5 2.5v4h-4" />
    </>
  ),
  skipped: (
    <>
      <circle cx="10" cy="10" r="6.5" />
      <path d="M6.5 10h7" />
    </>
  ),
  handling: (
    <>
      <path d="M10 3l7.5 13.5h-15z" />
      <path d="M10 8.5v3.5M10 14.2v.3" />
    </>
  ),
};

export function StateIcon({ state, class: cls }: { state: ItemState; class?: string }) {
  return (
    <svg
      class={`state-icon state-icon--${state}${cls ? ` ${cls}` : ''}`}
      viewBox="0 0 20 20"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      stroke-width="2.2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[state]}
    </svg>
  );
}

export function MoreIcon() {
  return (
    <svg viewBox="0 0 20 20" width="20" height="20" fill="currentColor" aria-hidden="true" focusable="false">
      <circle cx="4.5" cy="10" r="1.9" />
      <circle cx="10" cy="10" r="1.9" />
      <circle cx="15.5" cy="10" r="1.9" />
    </svg>
  );
}

export function GripIcon() {
  return (
    <svg viewBox="0 0 20 20" width="20" height="20" fill="currentColor" aria-hidden="true" focusable="false">
      <circle cx="7" cy="4.5" r="1.6" />
      <circle cx="13" cy="4.5" r="1.6" />
      <circle cx="7" cy="10" r="1.6" />
      <circle cx="13" cy="10" r="1.6" />
      <circle cx="7" cy="15.5" r="1.6" />
      <circle cx="13" cy="15.5" r="1.6" />
    </svg>
  );
}
