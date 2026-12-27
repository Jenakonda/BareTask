import { useEffect, useMemo, useState } from "react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import {
  AlertTriangle,
  Check,
  Container,
  Copy,
  ExternalLink,
  FileLock2,
  FolderSearch,
  GitBranch,
  Network,
  RefreshCw,
  Search,
  Shield,
  Skull,
  Square,
  Upload,
  X,
} from "lucide-react";
import { formatPortsMarkdown } from "@/lib/format";
import { api, formatError, onDragDropEvent } from "@/lib/tauri";
import { useAppStore } from "@/store/useAppStore";
import type { FileLockEntry, FileLockResult, FileLockSource, PortEntry } from "@/types/ipc";

type SubTab = "ports" | "locks";

const LOCK_SOURCE_LABEL: Record<FileLockSource, { label: string; className: string }> = {
  restart_manager: {
    label: "Restart Manager",
    className: "border-[#f85149]/40 bg-[#f85149]/10 text-[#f85149]",
  },
  loaded_module: {
    label: "Loaded Module",
    className: "border-[#a371f7]/40 bg-[#a371f7]/10 text-[#a371f7]",
  },
  working_directory: {
    label: "Working Directory",
    className: "border-[#d29922]/40 bg-[#d29922]/10 text-[#d29922]",
  },
};

export function PortsAndLocksView() {
  const ports = useAppStore((s) => s.ports);
  const activeView = useAppStore((s) => s.activeView);
  const hideSystem = useAppStore((s) => s.hideSystem);
  const listeningOnly = useAppStore((s) => s.listeningOnly);
  const applyInitialState = useAppStore((s) => s.applyInitialState);
  const setPorts = useAppStore((s) => s.setPorts);
  const setSelectedProcess = useAppStore((s) => s.setSelectedProcess);
  const setErrorBanner = useAppStore((s) => s.setErrorBanner);

  const [subTab, setSubTab] = useState<SubTab>("ports");
  const [portQuery, setPortQuery] = useState("");
  const [refreshingPorts, setRefreshingPorts] = useState(false);
  const [copiedPorts, setCopiedPorts] = useState(false);
  const [busyPortKey, setBusyPortKey] = useState<string | null>(null);

  // File Locks state
  const [lockPath, setLockPath] = useState("");
  const [scanningLocks, setScanningLocks] = useState(false);
  const [lockResult, setLockResult] = useState<FileLockResult | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [busyLockPid, setBusyLockPid] = useState<number | null>(null);

  const runFileLockScan = async (targetPath: string) => {
    const cleaned = targetPath.trim().replace(/^"(.*)"$/, "$1");
    if (!cleaned) return;
    setLockPath(cleaned);
    setScanningLocks(true);
    try {
      const res = await api.findFileLocks(cleaned);
      setLockResult(res);
    } catch (err) {
      setErrorBanner(formatError(err));
    } finally {
      setScanningLocks(false);
    }
  };

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;

    void onDragDropEvent((payload) => {
      if (!active) return;
      if (payload.type === "enter" || payload.type === "over") {
        setIsDragging(true);
      } else if (payload.type === "leave") {
        setIsDragging(false);
      } else if (payload.type === "drop") {
        setIsDragging(false);
        if (payload.paths.length > 0) {
          setSubTab("locks");
          void runFileLockScan(payload.paths[0]);
        }
      }
    }).then((fn) => {
      if (active) {
        unlisten = fn;
      } else {
        fn();
      }
    });

    return () => {
      active = false;
      if (unlisten) unlisten();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filteredPorts = useMemo(() => {
    const q = portQuery.trim().replace(/^:/, "").toLowerCase();
    return ports.filter((p) => {
      if (!q) return true;
      return (
        String(p.port).includes(q) ||
        p.local_addr.toLowerCase().includes(q) ||
        p.protocol.toLowerCase().includes(q) ||
        p.state.toLowerCase().includes(q) ||
        (p.pid !== null && String(p.pid).includes(q)) ||
        (p.display_label?.toLowerCase().includes(q) ?? false) ||
        (p.process_name?.toLowerCase().includes(q) ?? false) ||
        (p.docker_container?.name.toLowerCase().includes(q) ?? false) ||
        (p.docker_container?.image.toLowerCase().includes(q) ?? false)
      );
    });
  }, [ports, portQuery]);

  const handleToggleListening = async () => {
    const nextListening = !listeningOnly;
    try {
      const updated = await api.setUiFilters(activeView, hideSystem, nextListening);
      applyInitialState(updated);
    } catch (err) {
      setErrorBanner(formatError(err));
    }
  };

  const handleRefreshPorts = async () => {
    setRefreshingPorts(true);
    try {
      const fresh = await api.listPortsNow();
      setPorts(fresh);
    } catch (err) {
      setErrorBanner(formatError(err));
    } finally {
      setRefreshingPorts(false);
    }
  };

  const handleCopyPortsMarkdown = async () => {
    try {
      await writeText(formatPortsMarkdown(filteredPorts));
      setCopiedPorts(true);
      window.setTimeout(() => setCopiedPorts(false), 1800);
    } catch (err) {
      setErrorBanner(formatError(err));
    }
  };

  const portRowKey = (p: PortEntry) =>
    `${p.protocol}:${p.local_addr}:${p.port}:${p.pid ?? "none"}:${p.state}`;

  const handleStopContainer = async (p: PortEntry) => {
    if (!p.docker_container) return;
    const key = portRowKey(p);
    setBusyPortKey(key);
    try {
      await api.dockerAction(p.docker_container.id, "stop");
      const fresh = await api.listPortsNow();
      setPorts(fresh);
    } catch (err) {
      setErrorBanner(formatError(err));
    } finally {
      setBusyPortKey(null);
    }
  };

  const handleKillPortTree = async (p: PortEntry) => {
    if (
      p.is_protected ||
      p.owner_kind === "wsl_relay" ||
      p.pid === null ||
      p.start_time === null
    ) {
      return;
    }
    const key = portRowKey(p);
    setBusyPortKey(key);
    try {
      const report = await api.killProcessTree(p.pid, p.start_time);
      if (report.failed.length > 0) {
        setErrorBanner(
          `Kill Tree partial failure: ${report.failed.map((f) => `PID ${f.pid} (${f.code})`).join(", ")}`,
        );
      }
      const fresh = await api.listPortsNow();
      setPorts(fresh);
    } catch (err) {
      setErrorBanner(formatError(err));
    } finally {
      setBusyPortKey(null);
    }
  };

  const handleKillBlocker = async (entry: FileLockEntry, tree: boolean) => {
    if (entry.is_protected || entry.start_time === null) return;
    setBusyLockPid(entry.pid);
    try {
      if (tree) {
        const report = await api.killProcessTree(entry.pid, entry.start_time);
        if (report.failed.length > 0) {
          setErrorBanner(
            `Kill Tree partial failure: ${report.failed.map((f) => `PID ${f.pid} (${f.code})`).join(", ")}`,
          );
        }
      } else {
        await api.killProcess(entry.pid, entry.start_time);
      }
      if (lockPath.trim()) {
        await runFileLockScan(lockPath);
      }
    } catch (err) {
      setErrorBanner(formatError(err));
    } finally {
      setBusyLockPid(null);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Subtab Bar */}
      <div className="flex items-center justify-between border-b border-[#30363d] bg-[#161b22]/60 px-4 py-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setSubTab("ports")}
            className={`flex items-center gap-1.5 rounded px-3 py-1 text-xs font-medium transition-colors ${
              subTab === "ports"
                ? "bg-[#58a6ff]/20 text-[#58a6ff]"
                : "text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
            }`}
          >
            <Network className="h-3.5 w-3.5" />
            Network Ports
            <span className="rounded bg-[#21262d] px-1.5 py-0.5 font-mono text-[10px]">
              {ports.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setSubTab("locks")}
            className={`flex items-center gap-1.5 rounded px-3 py-1 text-xs font-medium transition-colors ${
              subTab === "locks"
                ? "bg-[#58a6ff]/20 text-[#58a6ff]"
                : "text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
            }`}
          >
            <FileLock2 className="h-3.5 w-3.5" />
            File Locks
          </button>
        </div>

        {subTab === "ports" && (
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8b949e]" />
              <input
                type="text"
                value={portQuery}
                onChange={(e) => setPortQuery(e.target.value)}
                placeholder="Filter :port, container, PID..."
                className="w-52 rounded border border-[#30363d] bg-[#0d1117] py-1 pl-7 pr-6 text-xs text-[#e6edf3] placeholder-[#6e7681] focus:border-[#58a6ff] focus:outline-none"
              />
              {portQuery && (
                <button
                  type="button"
                  onClick={() => setPortQuery("")}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[#8b949e] hover:text-[#e6edf3]"
                  aria-label="Clear port filter"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => void handleToggleListening()}
              className={`rounded border px-2.5 py-1 text-xs font-medium transition-colors ${
                listeningOnly
                  ? "border-[#3fb950]/40 bg-[#3fb950]/10 text-[#3fb950]"
                  : "border-[#30363d] bg-[#0d1117] text-[#8b949e] hover:text-[#e6edf3]"
              }`}
              title="Show only LISTENING TCP and UDP ports"
            >
              LISTENING
            </button>

            <button
              type="button"
              onClick={() => void handleCopyPortsMarkdown()}
              className="flex items-center gap-1 rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1 text-xs text-[#e6edf3] hover:border-[#58a6ff]"
            >
              {copiedPorts ? (
                <>
                  <Check className="h-3.5 w-3.5 text-[#3fb950]" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copy as Markdown
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => void handleRefreshPorts()}
              disabled={refreshingPorts}
              className="rounded border border-[#30363d] bg-[#0d1117] p-1 text-[#8b949e] hover:border-[#58a6ff] hover:text-[#e6edf3]"
              title="Refresh ports now"
              aria-label="Refresh ports"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshingPorts ? "animate-spin" : ""}`}
              />
            </button>
          </div>
        )}
      </div>

      {/* Network Ports Subtab */}
      {subTab === "ports" && (
        <div className="flex flex-1 flex-col overflow-hidden">
          <div className="grid grid-cols-[64px_76px_130px_96px_68px_minmax(200px,1fr)_180px] items-center gap-2 border-b border-[#30363d] bg-[#161b22] px-4 py-1.5 text-[11px] font-medium uppercase tracking-wider text-[#8b949e]">
            <span>Proto</span>
            <span>Port</span>
            <span>Local Addr</span>
            <span>State</span>
            <span className="text-right">PID</span>
            <span>Owner</span>
            <span className="text-right">Actions</span>
          </div>

          <div className="flex-1 overflow-auto">
            {filteredPorts.length === 0 ? (
              <div className="flex h-40 items-center justify-center text-xs text-[#8b949e]">
                No matching ports.
              </div>
            ) : (
              filteredPorts.map((p) => {
                const key = portRowKey(p);
                const isBusy = busyPortKey === key;
                const isDocker =
                  p.owner_kind === "docker_container" && p.docker_container !== null;
                const isWslRelay = p.owner_kind === "wsl_relay";
                const canKill =
                  !isDocker &&
                  !isWslRelay &&
                  !p.is_protected &&
                  p.pid !== null &&
                  p.start_time !== null;

                return (
                  <div
                    key={key}
                    onClick={() => {
                      if (p.pid !== null && p.start_time !== null && !isDocker) {
                        setSelectedProcess({ pid: p.pid, start_time: p.start_time });
                      }
                    }}
                    className={`grid grid-cols-[64px_76px_130px_96px_68px_minmax(200px,1fr)_180px] items-center gap-2 border-b border-[#30363d]/40 px-4 py-2 text-xs hover:bg-[#21262d]/50 ${
                      p.pid !== null && p.start_time !== null && !isDocker
                        ? "cursor-pointer"
                        : ""
                    }`}
                  >
                    <span className="font-mono uppercase text-[#8b949e]">
                      {p.protocol}
                    </span>
                    <span className="tabular-nums font-mono font-semibold text-[#58a6ff]">
                      :{p.port}
                    </span>
                    <span className="truncate font-mono text-[#8b949e]" title={p.local_addr}>
                      {p.local_addr}
                    </span>
                    <span
                      className={`font-mono text-[11px] ${
                        p.state === "LISTEN" ? "text-[#3fb950]" : "text-[#8b949e]"
                      }`}
                    >
                      {p.state || "—"}
                    </span>
                    <span className="tabular-nums text-right font-mono text-[#8b949e]">
                      {p.pid ?? "—"}
                    </span>
                    <div className="flex min-w-0 items-center gap-1.5">
                      {isDocker ? (
                        <>
                          <Container className="h-3.5 w-3.5 shrink-0 text-[#58a6ff]" />
                          <span
                            className="truncate font-medium text-[#e6edf3]"
                            title={`${p.docker_container!.name} (${p.docker_container!.image})`}
                          >
                            {p.docker_container!.name}
                          </span>
                          <span className="shrink-0 rounded border border-[#58a6ff]/40 bg-[#58a6ff]/10 px-1.5 py-0.5 text-[10px] text-[#58a6ff]">
                            Docker
                          </span>
                        </>
                      ) : isWslRelay ? (
                        <>
                          <span className="truncate font-medium text-[#e6edf3]">
                            wslrelay.exe
                          </span>
                          <span className="shrink-0 rounded border border-[#d29922]/40 bg-[#d29922]/10 px-1.5 py-0.5 text-[10px] text-[#d29922]">
                            WSL2 Relay
                          </span>
                        </>
                      ) : (
                        <>
                          {p.is_protected && (
                            <Shield className="h-3.5 w-3.5 shrink-0 text-[#d29922]" />
                          )}
                          <span
                            className="truncate text-[#e6edf3]"
                            title={p.display_label || p.process_name || "System"}
                          >
                            {p.display_label || p.process_name || "System"}
                          </span>
                        </>
                      )}
                    </div>

                    <div
                      className="flex items-center justify-end gap-1.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {p.protocol === "tcp" && p.port > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            void api
                              .openLocalhostUrl(p.port)
                              .catch((err) => setErrorBanner(formatError(err)))
                          }
                          className="rounded border border-[#30363d] bg-[#0d1117] p-1 text-[#8b949e] hover:border-[#58a6ff] hover:text-[#58a6ff]"
                          title={`Open http://localhost:${p.port} in browser`}
                          aria-label={`Open port ${p.port} in browser`}
                        >
                          <ExternalLink className="h-3 w-3" />
                        </button>
                      )}

                      {isDocker ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleStopContainer(p)}
                          className="flex items-center gap-1 rounded border border-[#f85149]/40 bg-[#f85149]/10 px-2 py-0.5 text-[11px] text-[#f85149] hover:bg-[#f85149]/20 disabled:opacity-50"
                        >
                          <Square className="h-3 w-3" />
                          Stop Container
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={!canKill || isBusy}
                          onClick={() => void handleKillPortTree(p)}
                          className="flex items-center gap-1 rounded border border-[#d29922]/40 bg-[#d29922]/10 px-2 py-0.5 text-[11px] text-[#d29922] hover:bg-[#d29922]/20 disabled:cursor-not-allowed disabled:border-[#30363d]/50 disabled:bg-transparent disabled:text-[#484f58]"
                          title={
                            isWslRelay
                              ? "WSL2 Relay cannot be killed directly"
                              : p.is_protected
                                ? "Protected process"
                                : "Kill process tree"
                          }
                        >
                          <GitBranch className="h-3 w-3" />
                          Kill Tree
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* File Locks Subtab */}
      {subTab === "locks" && (
        <div className="flex flex-1 flex-col gap-4 overflow-auto p-4">
          {/* Input + Dropzone */}
          <div
            className={`rounded-lg border-2 border-dashed p-4 transition-colors ${
              isDragging
                ? "border-[#58a6ff] bg-[#58a6ff]/10"
                : "border-[#30363d] bg-[#161b22]/50"
            }`}
          >
            <div className="flex flex-col gap-3">
              <div className="flex items-center gap-2 text-xs text-[#8b949e]">
                <Upload className="h-4 w-4 text-[#58a6ff]" />
                <span>
                  Drag &amp; drop a locked file or directory (e.g.{" "}
                  <code className="rounded bg-[#21262d] px-1 py-0.5 text-[#e6edf3]">
                    node_modules
                  </code>
                  ) anywhere in this window, or paste its path below:
                </span>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void runFileLockScan(lockPath);
                }}
                className="flex items-center gap-2"
              >
                <input
                  type="text"
                  value={lockPath}
                  onChange={(e) => setLockPath(e.target.value)}
                  placeholder="C:\Projects\my-app\node_modules"
                  className="flex-1 rounded border border-[#30363d] bg-[#0d1117] px-3 py-1.5 font-mono text-xs text-[#e6edf3] placeholder-[#6e7681] focus:border-[#58a6ff] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={scanningLocks || !lockPath.trim()}
                  className="flex items-center gap-1.5 rounded bg-[#238636] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#2ea043] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <FolderSearch className="h-3.5 w-3.5" />
                  {scanningLocks ? "Scanning..." : "Find Locks"}
                </button>
              </form>
            </div>
          </div>

          {/* Warnings */}
          {lockResult && (lockResult.truncated || lockResult.entries.length === 0) && (
            <div className="flex items-start gap-2 rounded border border-[#d29922]/40 bg-[#d29922]/10 p-3 text-xs text-[#d29922]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="space-y-1">
                {lockResult.truncated && (
                  <p className="font-medium">
                    Partial scan: traversed {lockResult.scanned_files} files before
                    hitting the safety limit (512 files / 2s timeout).
                  </p>
                )}
                <p className="text-[#d29922]/90">
                  Note: Non-elevated lock detection checks open files (Restart Manager),
                  loaded modules, and process working directories (CWD). Directory
                  watchers using{" "}
                  <code className="rounded bg-[#0d1117]/60 px-1">
                    ReadDirectoryChangesW
                  </code>{" "}
                  (e.g. chokidar/Vite) without an open file handle or CWD cannot be
                  detected without administrator privileges.
                </p>
              </div>
            </div>
          )}

          {/* Results Table */}
          {lockResult && (
            <div className="overflow-hidden rounded-lg border border-[#30363d] bg-[#161b22]">
              <div className="flex items-center justify-between border-b border-[#30363d] px-4 py-2 text-xs">
                <span className="font-medium text-[#e6edf3]">
                  Locking Processes ({lockResult.entries.length})
                </span>
                <span className="tabular-nums text-[#8b949e]">
                  Scanned {lockResult.scanned_files} files
                </span>
              </div>

              {lockResult.entries.length === 0 ? (
                <div className="px-4 py-8 text-center text-xs text-[#8b949e]">
                  No locking processes detected for this path.
                </div>
              ) : (
                <div className="divide-y divide-[#30363d]/50">
                  {lockResult.entries.map((entry) => {
                    const src = LOCK_SOURCE_LABEL[entry.lock_source];
                    const disabled =
                      entry.is_protected ||
                      entry.start_time === null ||
                      busyLockPid === entry.pid;

                    return (
                      <div
                        key={entry.pid}
                        className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs hover:bg-[#21262d]/40"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            {entry.is_protected && (
                              <Shield className="h-3.5 w-3.5 shrink-0 text-[#d29922]" />
                            )}
                            <span className="truncate font-medium text-[#e6edf3]">
                              {entry.display_label}
                            </span>
                            <span className="font-mono text-[#8b949e]">
                              PID {entry.pid}
                            </span>
                            <span
                              className={`rounded border px-1.5 py-0.5 text-[10px] ${src.className}`}
                            >
                              {src.label}
                            </span>
                          </div>
                          {entry.cwd && (
                            <div className="mt-0.5 truncate font-mono text-[11px] text-[#8b949e]">
                              CWD: {entry.cwd}
                            </div>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            disabled={disabled}
                            onClick={() => void handleKillBlocker(entry, false)}
                            className="flex items-center gap-1 rounded border border-[#f85149]/40 bg-[#f85149]/10 px-2 py-1 text-[11px] text-[#f85149] hover:bg-[#f85149]/20 disabled:cursor-not-allowed disabled:opacity-35"
                            title={
                              entry.is_protected
                                ? "Protected process"
                                : entry.start_time === null
                                  ? "Process start time unavailable; kill disabled for safety"
                                  : "Kill process"
                            }
                          >
                            <Skull className="h-3 w-3" />
                            Kill
                          </button>
                          <button
                            type="button"
                            disabled={disabled}
                            onClick={() => void handleKillBlocker(entry, true)}
                            className="flex items-center gap-1 rounded border border-[#d29922]/40 bg-[#d29922]/10 px-2 py-1 text-[11px] text-[#d29922] hover:bg-[#d29922]/20 disabled:cursor-not-allowed disabled:opacity-35"
                            title={
                              entry.is_protected
                                ? "Protected process"
                                : entry.start_time === null
                                  ? "Process start time unavailable; kill disabled for safety"
                                  : "Kill process tree"
                            }
                          >
                            <GitBranch className="h-3 w-3" />
                            Kill Tree
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
