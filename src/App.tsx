import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Activity, AlertTriangle, Cpu, Network, Server, X } from "lucide-react";
import {
  api,
  formatError,
  onInfraSnapshot,
  onPortsSnapshot,
  onSystemSnapshot,
} from "@/lib/tauri";
import { useAppStore } from "@/store/useAppStore";
import type { ActiveView } from "@/types/ipc";

const TABS: { id: ActiveView; label: string; icon: typeof Cpu }[] = [
  { id: "processes", label: "Processes", icon: Cpu },
  { id: "ports", label: "Ports & Locks", icon: Network },
  { id: "infrastructure", label: "Infrastructure", icon: Server },
];

export default function App() {
  const {
    system,
    activeView,
    hideSystem,
    listeningOnly,
    quickBarOpen,
    settingsOpen,
    selectedProcess,
    errorBanner,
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

  const handleSelectTab = async (view: ActiveView) => {
    setActiveView(view);
    try {
      const updated = await api.setUiFilters(view, hideSystem, listeningOnly);
      applyInitialState(updated);
    } catch (err) {
      setErrorBanner(formatError(err));
    }
  };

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
    <div className="flex h-screen flex-col bg-[#0d1117] text-[#e6edf3]">
      <header className="flex items-center justify-between border-b border-[#30363d] bg-[#161b22] px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <Activity className="h-4 w-4 text-[#58a6ff]" />
          <span className="text-sm font-semibold tracking-tight">BareTask</span>
          <span className="rounded bg-[#21262d] px-1.5 py-0.5 font-mono text-[11px] text-[#8b949e]">
            Phase 0 Shell
          </span>
        </div>
        <div className="flex items-center gap-2 text-xs text-[#8b949e]">
          <span className="rounded border border-[#30363d] bg-[#0d1117] px-2 py-0.5 font-mono">
            Esc → Tray
          </span>
        </div>
      </header>

      {system?.shortcut_error && (
        <div className="flex items-center gap-2 border-b border-[#d29922]/40 bg-[#d29922]/10 px-4 py-2 text-xs text-[#d29922]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span className="flex-1">{system.shortcut_error}</span>
        </div>
      )}

      {system?.tray_error && (
        <div className="flex items-center gap-2 border-b border-[#f85149]/40 bg-[#f85149]/10 px-4 py-2 text-xs text-[#f85149]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span className="flex-1">{system.tray_error}</span>
          <button
            type="button"
            onClick={handleDismissTrayError}
            className="rounded p-0.5 hover:bg-[#f85149]/20"
            aria-label="Dismiss tray error"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {errorBanner && (
        <div className="flex items-center gap-2 border-b border-[#f85149]/40 bg-[#f85149]/10 px-4 py-2 text-xs text-[#f85149]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span className="flex-1">{errorBanner}</span>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="rounded p-0.5 hover:bg-[#f85149]/20"
            aria-label="Dismiss error"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <nav className="flex items-center gap-1 border-b border-[#30363d] bg-[#161b22] px-4">
        {TABS.map(({ id, label, icon: Icon }) => {
          const isActive = activeView === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => void handleSelectTab(id)}
              className={`flex items-center gap-2 border-b-2 px-3 py-2 text-xs font-medium transition-colors ${
                isActive
                  ? "border-[#58a6ff] text-[#e6edf3]"
                  : "border-transparent text-[#8b949e] hover:text-[#e6edf3]"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          );
        })}
      </nav>

      <main className="flex flex-1 items-center justify-center p-6">
        <div className="max-w-md rounded-lg border border-[#30363d] bg-[#161b22] p-6 text-center">
          <h2 className="text-sm font-semibold text-[#e6edf3]">
            {TABS.find((t) => t.id === activeView)?.label}
          </h2>
          <p className="mt-2 text-xs text-[#8b949e]">
            Phase 0 scaffold active. Session tab state, tray lifecycle (30s grace →
            WebView2 teardown), single-instance focus, and config persistence are ready.
          </p>
        </div>
      </main>
    </div>
  );
}
