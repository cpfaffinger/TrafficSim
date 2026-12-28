import { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiClient, type BackendStatus } from './api/client';
import { AboutDialog } from './components/AboutDialog';
import { ModeTabs, type AppMode } from './components/ModeTabs';
import { mergeAttributions } from './lib/attribution';
import { isKioskQuery } from './lib/showcaseDirector';
import { NetworkViewer } from './views/NetworkViewer';
import { shareTokenFrom } from './scenarios/shareUrl';

import { UpdateBanner } from './components/UpdateBanner';
import { BUILD_ID, isOutdated, VERSION_CHECK_MS } from './lib/version';

export function App() {
  const api = useMemo(() => new ApiClient(), []);
  const kioskQuery = useMemo(() => isKioskQuery(window.location.search), []);
  const demoQuery = useMemo(() => {
    const raw = new URLSearchParams(window.location.search).get('demo');
    return raw !== null && (raw === '' || raw === '1' || raw.toLowerCase() === 'true');
  }, []);
  const [dirty, setDirty] = useState(false);
  const [mode, setMode] = useState<AppMode>(demoQuery ? 'demo' : 'network');
  const [kioskActive, setKioskActive] = useState(false);
  const [status, setStatus] = useState<BackendStatus | 'unknown'>('unknown');
  const [version, setVersion] = useState<string | null>(null);
  const [metaAttributions, setMetaAttributions] = useState<string[]>([]);
  const [viewerAttributions, setViewerAttributions] = useState<string[]>([]);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [outdated, setOutdated] = useState(false);

  // Detect a newer deployment while this tab is open (hashed assets + no-cache index.html).
  useEffect(() => {
    const controller = new AbortController();
    const check = () =>
      api
        .getMeta(controller.signal)
        .then((meta) => setOutdated(isOutdated(BUILD_ID, meta.version)))
        .catch(() => undefined);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check();
    };
    const interval = setInterval(check, VERSION_CHECK_MS);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      controller.abort();
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [api]);
  const shareToken = useMemo(() => shareTokenFrom(window.location.search), []);

  // Backend status and metadata.
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () =>
      api
        .getStatus(controller.signal)
        .then(setStatus)
        .catch(() => undefined);
    void refresh();
    api
      .getMeta(controller.signal)
      .then((meta) => {
        setVersion(meta.version);
        setOutdated(isOutdated(BUILD_ID, meta.version));
        setMetaAttributions(meta.attributions);
      })
      .catch(() => undefined);
    const interval = setInterval(refresh, 15_000);
    return () => {
      controller.abort();
      clearInterval(interval);
    };
  }, [api]);

  const attributions = useMemo(
    () => mergeAttributions(viewerAttributions, metaAttributions),
    [viewerAttributions, metaAttributions],
  );
  const closeAbout = useCallback(() => setAboutOpen(false), []);

  function changeMode(next: AppMode) {
    if (mode === next) return true;
    if (dirty && !window.confirm('Switch modes and discard unsaved changes?')) return false;
    setDirty(false);
    setMode(next);
    return true;
  }

  return (
    <div className={kioskActive ? 'app kiosk-active' : 'app'}>
      <header className="app-header">
        <h1>
          <svg aria-hidden="true" viewBox="0 0 32 32" width="30" height="30">
            <rect width="32" height="32" rx="9" fill="#087e75" />
            <path d="M6 26C6 13 17 18 17 6M15 26C15 16 26 19 26 6" fill="none" stroke="white" strokeWidth="3" />
            <path d="M10.5 26C10.5 14 21.5 18 21.5 6" fill="none" stroke="white" strokeDasharray="3 3" />
          </svg>
          TrafficSim
        </h1>
        <ModeTabs mode={mode} onChange={changeMode} />
        <button type="button" className="link-button header-about" aria-label="About and sources" onClick={() => setAboutOpen(true)}>
          About
        </button>
        <span className={`status-dot ${status}`} role="img" aria-label={`Backend ${status}`} title={`Backend ${status}`} />
      </header>
      {outdated && !kioskActive && <UpdateBanner onReload={() => window.location.reload()} />}
      <main className="app-main" id={`panel-${mode}`} role="tabpanel" aria-labelledby={`tab-${mode}`}>
        {mode === 'network' ? (
          <NetworkViewer
            key="network"
            onDirty={setDirty}
            api={api}
            onAttributions={setViewerAttributions}
            shareToken={shareToken}
            onSources={() => setAboutOpen(true)}
            autoShowcase={kioskQuery}
            onKioskChange={setKioskActive}
          />
        ) : (
          <NetworkViewer
            key="demo"
            demo
            api={api}
            onAttributions={setViewerAttributions}
            onSources={() => setAboutOpen(true)}
            autoShowcase={kioskQuery}
            onKioskChange={setKioskActive}
          />
        )}
      </main>
      <AboutDialog open={aboutOpen} version={version} attributions={attributions} onClose={closeAbout} />
    </div>
  );
}
