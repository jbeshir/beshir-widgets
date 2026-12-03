import type { DeviceList } from '../lib/deviceLists';
import { editHash, shareHash } from '../lib/route';
import { remoteEnabled } from '../store';

interface Props {
  busy: boolean;
  error: string | null;
  devices: DeviceList[];
  onCreate: (starter: boolean) => void;
  onForget: (id: string) => void;
}

/** Shown when lists only live in this page (file:// preview without the Worker API). */
export function DemoNote() {
  if (remoteEnabled()) return null;
  return (
    <p class="demo-note" data-testid="demo-note">
      Offline preview: lists are kept in this page only and are lost when it reloads.
    </p>
  );
}

export function Landing({ busy, error, devices, onCreate, onForget }: Props) {
  const templates = devices.filter((d) => d.isTemplate);
  const lists = devices.filter((d) => !d.isTemplate);
  return (
    <div class="landing" data-testid="landing">
      <p class="intro">
        Make a packing checklist you can share. Each list lives at its own link — keep the edit link
        private, send the share link to anyone who should see it.
      </p>
      <div class="landing-actions">
        <button type="button" class="btn btn-primary btn-large" disabled={busy} onClick={() => onCreate(true)} data-testid="create-list">
          {busy ? 'Creating…' : 'Create new list'}
        </button>
        <button type="button" class="btn btn-large" disabled={busy} onClick={() => onCreate(false)} data-testid="create-empty">
          Start empty
        </button>
      </div>
      <p class="landing-help">
        A new list starts with a ready-made set of 8 groups and 40 everyday items, all “To do”.
      </p>
      {error && (
        <p class="form-error" role="alert" data-testid="create-error">
          {error}
        </p>
      )}
      <DemoNote />

      <section class="device-lists" data-testid="device-lists" aria-labelledby="device-h">
        <h2 id="device-h" class="section-title">
          On this device
        </h2>
        {devices.length === 0 ? (
          <p class="landing-help" data-testid="device-lists-empty">
            Lists you create or open here will show up in this section. They’re shortcuts only — the
            lists themselves live at their links.
          </p>
        ) : (
          <>
            {templates.length > 0 && <DeviceSection title="Templates" entries={templates} onForget={onForget} />}
            {lists.length > 0 && <DeviceSection title="Your lists" entries={lists} onForget={onForget} />}
          </>
        )}
      </section>
    </div>
  );
}

function DeviceSection({ title, entries, onForget }: { title: string; entries: DeviceList[]; onForget: (id: string) => void }) {
  return (
    <div class="device-section">
      <h3 class="device-section-title">{title}</h3>
      <ul class="device-list">
        {entries.map((e) => (
          <li key={e.id} class="device-entry">
            <a class="device-link" href={e.secret ? editHash(e.id, e.secret) : shareHash(e.id)}>
              {e.title}
            </a>
            {!e.secret && <span class="device-meta">read-only</span>}
            <button type="button" class="btn btn-small" onClick={() => onForget(e.id)} aria-label={`Forget ${e.title}`}>
              Forget
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
