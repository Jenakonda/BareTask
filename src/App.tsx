import { useCallback, useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import baretaskIconUrl from "@/assets/baretask-icon.svg";
import { HeaderStrip } from "@/components/HeaderStrip";
import { InfrastructureView } from "@/components/InfrastructureView";
import { PortsAndLocksView } from "@/components/PortsAndLocksView";
import { ProcessDetailsPanel } from "@/components/ProcessDetailsPanel";
import { ProcessesView } from "@/components/ProcessesView";
import { QuickCommandBar } from "@/components/QuickCommandBar";
import { SettingsModal } from "@/components/SettingsModal";
import {
  api,
  formatError,
  onInfraSnapshot,
  onPortsSnapshot,
  onSystemSnapshot,
} from "@/lib/tauri";
import { useAppStore } from "@/store/useAppStore";
import type { ActiveView } from "@/types/ipc";

export default function App() {
  const {
    system,
    config,
    activeView,
    hideSystem,
    listeningOnly,
    quickBarOpen,
    settingsOpen,
    selectedProcess,
    errorBanner,
    toasts,
    applyInitialState,
    setSystem,
    setPorts,
    setInfra,
    setConfig,
    setActiveView,
    setSelectedProcess,
    setQuickBarOpen,
    setSettingsOpen,
    setErrorBanner,
  } = useAppStore();

  useEffect(() => {
    let mounted = true;
    const unlisteners: Array<() => void> = [];

    (async () => {
      try {
        const [initial, cfg] = await Promise.all([
          api.getInitialState(),
          api.getConfig(),
        ]);
        if (!mounted) return;
        applyInitialState(initial);
        setConfig(cfg);
      } catch (err) {
        if (mounted) setErrorBanner(formatError(err));
      }

      const [u1, u2, u3] = await Promise.all([
        onSystemSnapshot((snap) => setSystem(snap)),
        onPortsSnapshot((ports) => setPorts(ports)),
        onInfraSnapshot((infra) => setInfra(infra)),
      ]);
      if (!mounted) {
        u1();
        u2();
        u3();
        return;
      }
      unlisteners.push(u1, u2, u3);
    })();

    return () => {
      mounted = false;
      for (const unlisten of unlisteners) unlisten();
    };
  }, [applyInitialState, setConfig, setErrorBanner, setInfra, setPorts, setSystem]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setQuickBarOpen(!quickBarOpen);
        return;
      }
      if (e.key === "Escape") {
        if (quickBarOpen) {
          setQuickBarOpen(false);
        } else if (settingsOpen) {
          setSettingsOpen(false);
        } else if (selectedProcess) {
          setSelectedProcess(null);
        } else {
          void getCurrentWindow().close();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    quickBarOpen,
    selectedProcess,
    settingsOpen,
    setQuickBarOpen,
    setSelectedProcess,
    setSettingsOpen,
  ]);

  const handleSelectView = useCallback(
    async (view: ActiveView) => {
      setActiveView(view);
      try {
        const updated = await api.setUiFilters(view, hideSystem, listeningOnly);
        applyInitialState(updated);
      } catch (err) {
        setErrorBanner(formatError(err));
      }
    },
    [applyInitialState, hideSystem, listeningOnly, setActiveView, setErrorBanner],
  );

  const handleDismissTrayError = async () => {
    try {
      await api.dismissTrayError();
      if (system) {
        setSystem({ ...system, tray_error: null });
      }
    } catch (err) {
      setErrorBanner(formatError(err));
    }
  };

  return (
    <div className="app-shell">
      {/* 50px Navigation Rail */}
      <aside className="icon-rail" aria-label="Primary navigation">
        <div className="rail-top">
          <button
            type="button"
            className="rail-brand"
            onClick={() => void handleSelectView("processes")}
            title="BareTask"
            aria-label="BareTask"
          >
            <img src={baretaskIconUrl} alt="BareTask" />
          </button>

          <button
            type="button"
            className={`rail-btn ${activeView === "processes" ? "active" : ""}`}
            onClick={() => void handleSelectView("processes")}
            data-tooltip="Processes"
            aria-label="Processes"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="square"
            >
              <path d="M4 6h11M4 12h16M4 18h8" />
              <rect x="17" y="16" width="3" height="3" fill="currentColor" stroke="none" />
            </svg>
          </button>

          <button
            type="button"
            className={`rail-btn ${activeView === "ports" ? "active" : ""}`}
            onClick={() => void handleSelectView("ports")}
            data-tooltip="Ports & Locks"
            aria-label="Ports and Locks"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="square"
            >
              <path d="M4 7h6M14 7h6M4 17h6M14 17h6M10 7l4 10M14 7l-4 10" />
            </svg>
          </button>

          <button
            type="button"
            className={`rail-btn ${activeView === "infrastructure" ? "active" : ""}`}
            onClick={() => void handleSelectView("infrastructure")}
            data-tooltip="Infrastructure"
            aria-label="Infrastructure"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="square"
            >
              <rect x="3" y="4" width="18" height="6" />
              <rect x="3" y="14" width="18" height="6" />
              <path d="M7 7h2M7 17h2M12 7h5M12 17h5" />
            </svg>
          </button>
        </div>

        <div className="rail-bottom">
          <button
            type="button"
            className="rail-btn"
            onClick={() => setQuickBarOpen(true)}
            data-tooltip="Command Palette (Ctrl+K)"
            aria-label="Open Command Palette"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="square"
            >
              <path d="M5 7l5 5-5 5M12 17h7" />
            </svg>
          </button>

          <button
            type="button"
            className="rail-btn"
            onClick={() => setSettingsOpen(true)}
            data-tooltip="Settings"
            aria-label="Open Settings"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="square"
            >
              <path d="M4 7h8M16 7h4M4 17h4M12 17h8M4 12h16" />
              <rect x="12" y="5" width="4" height="4" />
              <rect x="8" y="15" width="4" height="4" />
            </svg>
          </button>
        </div>
      </aside>

      {/* Main Frame */}
      <div className="main-frame">
        <HeaderStrip onSelectView={(v) => void handleSelectView(v)} />

        {system?.shortcut_error && (
          <div className="alert-band warn">
            <div>
              <span className="alert-band-label">Shortcut</span>
              <span>{system.shortcut_error}</span>
            </div>
          </div>
        )}

        {system?.tray_error && (
          <div className="alert-band">
            <div>
              <span className="alert-band-label">Tray</span>
              <span>{system.tray_error}</span>
            </div>
            <button
              type="button"
              className="btn-close"
              onClick={() => void handleDismissTrayError()}
              aria-label="Dismiss tray error"
            >
              ×
            </button>
          </div>
        )}

        {errorBanner && (
          <div className="alert-band">
            <div>
              <span className="alert-band-label">Error</span>
              <span>{errorBanner}</span>
            </div>
            <button
              type="button"
              className="btn-close"
              onClick={() => setErrorBanner(null)}
              aria-label="Dismiss error"
            >
              ×
            </button>
          </div>
        )}

        <div className="workspace-body">
          <main className="view-stage">
            {activeView === "processes" && <ProcessesView />}
            {activeView === "ports" && <PortsAndLocksView />}
            {activeView === "infrastructure" && <InfrastructureView />}
          </main>

          {selectedProcess && <ProcessDetailsPanel />}
        </div>

        <footer className="bottom-strip">
          <span>
            Hotkey <kbd>{config?.global_shortcut ?? "Ctrl+Alt+P"}</kbd> · Tray idle teardown 30s
          </span>
          <span>
            <kbd>Ctrl+K</kbd> Search · <kbd>Esc</kbd> Close to tray
          </span>
        </footer>
      </div>

      <QuickCommandBar onNavigateView={(v) => void handleSelectView(v)} />
      <SettingsModal />

      <div className="toast-container" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.message}
          </div>
        ))}
      </div>
    </div>
  );
}
