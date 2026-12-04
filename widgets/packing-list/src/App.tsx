import { useEffect, useRef, useState } from 'preact/hooks';
import { emptyDoc, itemCount, starterDoc } from './lib/doc';
import { forgetDeviceList, listDeviceLists, type DeviceList } from './lib/deviceLists';
import { editHash, parseHash, type Route } from './lib/route';
import { listStore, type StoreState } from './store';
import { Landing } from './components/Landing';
import { ListView } from './components/ListView';
import { OverlayContext, OverlayRoot, useOverlayState } from './components/Overlay';

type Phase = 'landing' | 'loading' | 'list' | 'notfound' | 'error';

const MSG_LEAVE_UNSAVED = 'Your last change couldn’t be saved. Leave this list and lose it?';

function initialPhase(): Phase {
  return parseHash(location.hash).mode === 'landing' ? 'landing' : 'loading';
}

export function App() {
  const [store, setStore] = useState<StoreState>(listStore.getState());
  const [phase, setPhase] = useState<Phase>(initialPhase);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [devices, setDevices] = useState<DeviceList[]>(() => listDeviceLists());
  const rootRef = useRef<HTMLDivElement>(null);
  const routeSeq = useRef(0);
  const closing = useRef<Promise<boolean>>(Promise.resolve(true)); // the latest listStore.close()
  const overlay = useOverlayState();

  // Resolve a route into a phase, loading the list when it isn't already the active one.
  async function applyRoute(route: Route) {
    const seq = ++routeSeq.current;
    overlay.api.closeMenu();
    overlay.api.closeDialog();
    if (route.mode === 'landing') {
      const closed = listStore.close();
      closing.current = closed;
      setPhase('landing');
      setDevices(listDeviceLists());
      setReady(true);
      if (!(await closed) && seq === routeSeq.current) leaveUnsaved(route);
      return;
    }
    // Let a pending close (which may still be saving) finish first, so reopening the same list reloads it.
    await closing.current;
    if (seq !== routeSeq.current) return;
    const secret = route.mode === 'edit' ? route.secret : null;
    const cur = listStore.getState().active;
    if (cur && cur.id === route.id && cur.secret === secret) {
      setPhase('list');
      setReady(true);
      return;
    }
    setPhase('loading');
    const r = await listStore.open(route.id, secret);
    if (seq !== routeSeq.current) return; // a newer navigation won
    if (!r.ok && r.reason === 'unsaved') {
      leaveUnsaved(route);
      return;
    }
    setPhase(r.ok ? 'list' : r.reason === 'notfound' ? 'notfound' : 'error');
    setReady(true);
  }

  // Leaving a list whose last edit couldn't be saved: the store kept it, so ask before losing it.
  function leaveUnsaved(route: Route) {
    if (confirm(MSG_LEAVE_UNSAVED)) {
      listStore.discard();
      void applyRoute(route);
      return;
    }
    // Stay: put the list's URL back (without a new navigation) and show it, error and Retry included.
    const cur = listStore.getState().active;
    if (cur?.secret) history.replaceState(null, '', editHash(cur.id, cur.secret));
    setPhase('list');
  }

  useEffect(() => {
    const unsub = listStore.subscribe(setStore);
    const onHash = () => void applyRoute(parseHash(location.hash));
    window.addEventListener('hashchange', onHash);
    void applyRoute(parseHash(location.hash));
    return () => {
      unsub();
      window.removeEventListener('hashchange', onHash);
    };
  }, []);

  // Embedding: report the natural height to the host page.
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      window.parent.postMessage({ type: 'resize', height: Math.ceil(el.scrollHeight) }, '*');
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const active = phase === 'list' ? store.active : null;

  // Lifecycle marker for the journey harness.
  useEffect(() => {
    let state: string;
    if (phase === 'landing') state = createError ? 'error' : 'ready';
    else if (phase === 'loading') state = 'loading';
    else if (phase !== 'list' || store.status === 'error' || store.status === 'denied' || store.status === 'conflict') state = 'error';
    else state = active && itemCount(active.doc) > 0 ? 'populated' : 'empty';
    document.documentElement.dataset.widgetState = state;
  }, [phase, store, createError, active]);

  async function create(starter: boolean) {
    if (busy) return;
    setBusy(true);
    setCreateError(null);
    const r = await listStore.create(starter ? starterDoc() : emptyDoc());
    setBusy(false);
    if (!r.ok) {
      setCreateError(r.message);
      return;
    }
    setPhase('list');
    location.hash = editHash(r.id, r.secret);
  }

  return (
    <div class="container" ref={rootRef}>
      <main class="card" inert={overlay.dialog !== null}>
        <header class="card-header">
          <h1>Packing List</h1>
          <p class="hint">Shareable checklists with five item states</p>
        </header>
        <div class="card-body">
          <OverlayContext.Provider value={overlay.api}>
            {phase === 'landing' && (
              <Landing
                busy={busy}
                error={createError}
                devices={devices}
                onCreate={(s) => void create(s)}
                onForget={(id) => {
                  forgetDeviceList(id);
                  setDevices(listDeviceLists());
                }}
              />
            )}
            {phase === 'loading' && (
              <p class="loading" data-testid="loading">
                Opening list…
              </p>
            )}
            {(phase === 'notfound' || phase === 'error') && (
              <div class="load-error" data-testid="load-error" role="alert">
                <p class="empty-title">{phase === 'notfound' ? 'List not found' : 'Couldn’t load that list'}</p>
                <p>
                  {phase === 'notfound'
                    ? 'This link doesn’t point to a list — it may have been mistyped.'
                    : 'Something went wrong reaching the server. Try again in a moment.'}
                </p>
                <div class="landing-actions">
                  {phase === 'error' && (
                    <button type="button" class="btn btn-primary" onClick={() => void applyRoute(parseHash(location.hash))}>
                      Try again
                    </button>
                  )}
                  <a class="btn" href="#">
                    All lists
                  </a>
                </div>
              </div>
            )}
            {active && <ListView key={active.id} active={active} status={store.status} message={store.message} />}
          </OverlayContext.Provider>
        </div>
      </main>
      {ready && <div id="widget-ready" hidden />}
      <OverlayContext.Provider value={overlay.api}>
        <OverlayRoot {...overlay} />
      </OverlayContext.Provider>
    </div>
  );
}
