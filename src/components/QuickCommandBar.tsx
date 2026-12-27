import { useEffect, useMemo, useRef, useState } from "react";
import {
  Container,
  Cpu,
  GitBranch,
  Network,
  Search,
  Shield,
  Square,
  X,
} from "lucide-react";
import { formatBytes, formatPercent } from "@/lib/format";
import { filterQuickCommandItems, type QuickFilterItem } from "@/lib/quickFilter";
import { api, formatError } from "@/lib/tauri";
import { useAppStore } from "@/store/useAppStore";

export function QuickCommandBar() {
  const quickBarOpen = useAppStore((s) => s.quickBarOpen);
  const setQuickBarOpen = useAppStore((s) => s.setQuickBarOpen);
  const system = useAppStore((s) => s.system);
  const ports = useAppStore((s) => s.ports);
  const hideSystem = useAppStore((s) => s.hideSystem);
  const listeningOnly = useAppStore((s) => s.listeningOnly);
  const applyInitialState = useAppStore((s) => s.applyInitialState);
  const setActiveView = useAppStore((s) => s.setActiveView);
  const setSelectedProcess = useAppStore((s) => s.setSelectedProcess);
  const setErrorBanner = useAppStore((s) => s.setErrorBanner);

  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const processes = system?.processes ?? [];

  const result = useMemo(
    () => filterQuickCommandItems(query, processes, ports, 50),
    [query, processes, ports],
  );

  useEffect(() => {
    if (quickBarOpen) {
      setQuery("");
      setSelectedIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [quickBarOpen]);

  useEffect(() => {
    setSelectedIndex((prev) =>
      result.items.length === 0 ? 0 : Math.min(prev, result.items.length - 1),
    );
  }, [result.items.length]);

  if (!quickBarOpen) return null;

  const handleOpenItem = async (item: QuickFilterItem) => {
    setQuickBarOpen(false);
    if (item.kind === "process") {
      setSelectedProcess({
        pid: item.process.pid,
        start_time: item.process.start_time,
      });
      setActiveView("processes");
      try {
        const updated = await api.setUiFilters("processes", hideSystem, listeningOnly);
        applyInitialState(updated);
      } catch (err) {
        setErrorBanner(formatError(err));
      }
      return;
    }

    setActiveView("ports");
    try {
      const updated = await api.setUiFilters("ports", hideSystem, listeningOnly);
      applyInitialState(updated);
    } catch (err) {
      setErrorBanner(formatError(err));
    }
  };

  const canActOnItem = (item: QuickFilterItem): boolean => {
    if (item.kind === "process") {
      return !item.process.is_protected;
    }
    const p = item.port;
    if (p.owner_kind === "docker_container" && p.docker_container) {
      return true;
    }
    if (p.owner_kind === "wsl_relay" || p.is_protected) {
      return false;
    }
    return p.pid !== null && p.start_time !== null;
  };

  const handleAction = async (item: QuickFilterItem) => {
    if (!canActOnItem(item)) return;
    setBusyId(item.id);
    try {
      if (item.kind === "port" && item.port.owner_kind === "docker_container" && item.port.docker_container) {
        await api.dockerAction(item.port.docker_container.id, "stop");
      } else if (item.kind === "port" && item.port.pid !== null && item.port.start_time !== null) {
        const report = await api.killProcessTree(item.port.pid, item.port.start_time);
        if (report.failed.length > 0) {
          setErrorBanner(
            `Kill Tree partial failure: ${report.failed.map((f) => `PID ${f.pid} (${f.code})`).join(", ")}`,
          );
        }
      } else if (item.kind === "process") {
        const report = await api.killProcessTree(
          item.process.pid,
          item.process.start_time,
        );
        if (report.failed.length > 0) {
          setErrorBanner(
            `Kill Tree partial failure: ${report.failed.map((f) => `PID ${f.pid} (${f.code})`).join(", ")}`,
          );
        }
      }
    } catch (err) {
      setErrorBanner(formatError(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (result.items.length > 0) {
        setSelectedIndex((prev) => (prev + 1) % result.items.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (result.items.length > 0) {
        setSelectedIndex(
          (prev) => (prev - 1 + result.items.length) % result.items.length,
        );
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      const active = result.items[selectedIndex];
      if (active) void handleOpenItem(active);
    } else if (e.key === "Backspace" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      const active = result.items[selectedIndex];
      if (active) void handleAction(active);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 pt-16 backdrop-blur-[1px]"
      onClick={() => setQuickBarOpen(false)}
    >
      <div
        className="w-full max-w-2xl overflow-hidden rounded-lg border border-[#30363d] bg-[#161b22] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        {/* Search Input */}
        <div className="flex items-center gap-2 border-b border-[#30363d] px-3.5 py-2.5">
          <Search className="h-4 w-4 shrink-0 text-[#8b949e]" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            placeholder="Search processes, PIDs, SmartLabels, or type :3000 / :5432 for ports..."
            className="flex-1 bg-transparent text-sm text-[#e6edf3] placeholder-[#6e7681] focus:outline-none"
          />
          {result.mode === "port" && (
            <span className="rounded border border-[#58a6ff]/40 bg-[#58a6ff]/10 px-1.5 py-0.5 font-mono text-[10px] text-[#58a6ff]">
              :PORT MODE
            </span>
          )}
          <button
            type="button"
            onClick={() => setQuickBarOpen(false)}
            className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
            aria-label="Close command palette"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Results */}
        <div className="max-h-96 overflow-auto py-1">
          {result.items.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-[#8b949e]">
              No matching processes or ports.
            </div>
          ) : (
            result.items.map((item, idx) => {
              const isSelected = idx === selectedIndex;
              const isBusy = busyId === item.id;
              const actionable = canActOnItem(item);

              if (item.kind === "port") {
                const p = item.port;
                const isDocker =
                  p.owner_kind === "docker_container" && p.docker_container !== null;
                const ownerLabel = isDocker
                  ? `${p.docker_container!.name}`
                  : p.owner_kind === "wsl_relay"
                    ? "WSL2 Relay"
                    : p.display_label || p.process_name || "System";

                return (
                  <div
                    key={item.id}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => void handleOpenItem(item)}
                    className={`flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2 text-xs ${
                      isSelected ? "bg-[#58a6ff]/15" : "hover:bg-[#21262d]/60"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      {isDocker ? (
                        <Container className="h-4 w-4 shrink-0 text-[#58a6ff]" />
                      ) : (
                        <Network className="h-4 w-4 shrink-0 text-[#3fb950]" />
                      )}
                      <span className="shrink-0 rounded bg-[#21262d] px-1.5 py-0.5 font-mono font-semibold text-[#58a6ff]">
                        :{p.port}
                      </span>
                      <span className="truncate font-medium text-[#e6edf3]">
                        {ownerLabel}
                      </span>
                      {isDocker && (
                        <span className="shrink-0 rounded border border-[#58a6ff]/40 bg-[#58a6ff]/10 px-1.5 py-0.5 text-[10px] text-[#58a6ff]">
                          Docker
                        </span>
                      )}
                      {p.owner_kind === "wsl_relay" && (
                        <span className="shrink-0 rounded border border-[#d29922]/40 bg-[#d29922]/10 px-1.5 py-0.5 text-[10px] text-[#d29922]">
                          WSL2 Relay
                        </span>
                      )}
                      <span className="shrink-0 font-mono text-[11px] text-[#8b949e]">
                        {p.protocol.toUpperCase()} {p.state}
                      </span>
                    </div>

                    <div
                      className="flex shrink-0 items-center gap-2"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {isDocker ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleAction(item)}
                          className="flex items-center gap-1 rounded border border-[#f85149]/40 bg-[#f85149]/10 px-2 py-0.5 text-[11px] text-[#f85149] hover:bg-[#f85149]/20 disabled:opacity-50"
                        >
                          <Square className="h-3 w-3" />
                          Stop Container
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={!actionable || isBusy}
                          onClick={() => void handleAction(item)}
                          className="flex items-center gap-1 rounded border border-[#d29922]/40 bg-[#d29922]/10 px-2 py-0.5 text-[11px] text-[#d29922] hover:bg-[#d29922]/20 disabled:cursor-not-allowed disabled:opacity-35"
                        >
                          <GitBranch className="h-3 w-3" />
                          Kill Tree
                        </button>
                      )}
                    </div>
                  </div>
                );
              }

              const proc = item.process;
              return (
                <div
                  key={item.id}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={() => void handleOpenItem(item)}
                  className={`flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2 text-xs ${
                    isSelected ? "bg-[#58a6ff]/15" : "hover:bg-[#21262d]/60"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    {proc.is_protected ? (
                      <Shield className="h-4 w-4 shrink-0 text-[#d29922]" />
                    ) : (
                      <Cpu className="h-4 w-4 shrink-0 text-[#8b949e]" />
                    )}
                    <span className="truncate font-medium text-[#e6edf3]">
                      {proc.display_label}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-[#8b949e]">
                      PID {proc.pid}
                    </span>
                    {proc.ports.slice(0, 2).map((port) => (
                      <span
                        key={port}
                        className="shrink-0 rounded bg-[#21262d] px-1 py-0.5 font-mono text-[10px] text-[#58a6ff]"
                      >
                        :{port}
                      </span>
                    ))}
                  </div>

                  <div
                    className="flex shrink-0 items-center gap-3"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span className="tabular-nums text-[11px] text-[#8b949e]">
                      {formatPercent(proc.cpu_pct)} · {formatBytes(proc.ram_bytes)}
                    </span>
                    <button
                      type="button"
                      disabled={!actionable || isBusy}
                      onClick={() => void handleAction(item)}
                      className="flex items-center gap-1 rounded border border-[#d29922]/40 bg-[#d29922]/10 px-2 py-0.5 text-[11px] text-[#d29922] hover:bg-[#d29922]/20 disabled:cursor-not-allowed disabled:opacity-35"
                    >
                      <GitBranch className="h-3 w-3" />
                      Kill Tree
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer Hints */}
        <div className="flex items-center justify-between border-t border-[#30363d] bg-[#0d1117] px-3.5 py-2 text-[11px] text-[#8b949e]">
          <div className="flex items-center gap-3">
            <span>
              <kbd className="rounded bg-[#21262d] px-1 py-0.5 font-mono text-[10px]">
                ↑/↓
              </kbd>{" "}
              Navigate
            </span>
            <span>
              <kbd className="rounded bg-[#21262d] px-1 py-0.5 font-mono text-[10px]">
                Enter
              </kbd>{" "}
              Open
            </span>
            <span>
              <kbd className="rounded bg-[#21262d] px-1 py-0.5 font-mono text-[10px]">
                Ctrl+Backspace
              </kbd>{" "}
              Kill Tree / Stop Container
            </span>
          </div>
          <span>
            <kbd className="rounded bg-[#21262d] px-1 py-0.5 font-mono text-[10px]">
              Esc
            </kbd>{" "}
            Close
          </span>
        </div>
      </div>
    </div>
  );
}
