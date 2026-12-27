import { useEffect, useMemo, useState } from "react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { formatPortsMarkdown } from "@/lib/format";
import { api, formatError, onDragDropEvent } from "@/lib/tauri";
import { useAppStore } from "@/store/useAppStore";
import type { FileLockEntry, FileLockResult, FileLockSource, PortEntry } from "@/types/ipc";

type Subtab = "ports" | "locks";

const LOCK_SOURCE_META: Record<FileLockSource, { label: string; cls: string }> = {
  restart_manager: { label: "Restart Manager", cls: "is-hot" },
  loaded_module: { label: "Loaded Module", cls: "" },
  working_directory: { label: "Working Directory", cls: "is-warn" },
};

function ShieldFlag() {
  return (
    <svg
      className="flag-svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="square"
    >
      <title>Protected system process</title>
      <path d="M12 3l7 3v6c0 5-3.5 8-7 9-3.5-1-7-4-7-9V6l7-3z" />
    </svg>
  );
}

export function PortsAndLocksView() {
  const ports = useAppStore((s) => s.ports);
  const activeView = useAppStore((s) => s.activeView);
  const hideSystem = useAppStore((s) => s.hideSystem);
  const listeningOnly = useAppStore((s) => s.listeningOnly);
  const portSearchQuery = useAppStore((s) => s.portSearchQuery);
  const applyInitialState = useAppStore((s) => s.applyInitialState);
  const setPorts = useAppStore((s) => s.setPorts);
  const setListeningOnly = useAppStore((s) => s.setListeningOnly);
  const setPortSearchQuery = useAppStore((s) => s.setPortSearchQuery);
  const setErrorBanner = useAppStore((s) => s.setErrorBanner);
  const pushToast = useAppStore((s) => s.pushToast);

  const [subtab, setSubtab] = useState<Subtab>("ports");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // File Locks state
  const [lockPath, setLockPath] = useState("");
  const [lastScannedPath, setLastScannedPath] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [lockResult, setLockResult] = useState<FileLockResult | null>(null);

  const runLockScan = async (targetPath: string) => {
    const clean = targetPath.trim();
    if (!clean) return;
    setLockPath(clean);
    setLastScannedPath(clean);
    setScanning(true);
    try {
      const res = await api.findFileLocks(clean);
      setLockResult(res);
      pushToast(`Found ${res.entries.length} locking process(es)`, "info");
    } catch (err) {
      setErrorBanner(formatError(err));
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    if (subtab !== "locks") {
      setDragging(false);
      return;
    }
    let mounted = true;
    let unlisten: (() => void) | null = null;

    onDragDropEvent((payload) => {
      if (!mounted) return;
      if (payload.type === "enter" || payload.type === "over") {
        setDragging(true);
      } else if (payload.type === "leave") {
        setDragging(false);
      } else if (payload.type === "drop") {
        setDragging(false);
        const dropped = payload.paths?.[0];
        if (dropped) {
          void runLockScan(dropped);
        }
      }
    }).then((fn) => {
      if (mounted) unlisten = fn;
      else fn();
    });

    return () => {
      mounted = false;
      if (unlisten) unlisten();
    };
  }, [subtab]);

  const filteredPorts = useMemo(() => {
    const q = portSearchQuery.trim().replace(/^:/, "").toLowerCase();
    if (!q) return ports;
    return ports.filter(
      (p) =>
        String(p.port).includes(q) ||
        p.local_addr.toLowerCase().includes(q) ||
        (p.docker_container?.name.toLowerCase().includes(q) ?? false) ||
        (p.docker_container?.image.toLowerCase().includes(q) ?? false) ||
        (p.display_label?.toLowerCase().includes(q) ?? false) ||
        (p.process_name?.toLowerCase().includes(q) ?? false) ||
        (p.pid !== null && String(p.pid).includes(q)),
    );
  }, [ports, portSearchQuery]);

  const handleToggleListening = async () => {
    const next = !listeningOnly;
    setListeningOnly(next);
    try {
      const updated = await api.setUiFilters(activeView, hideSystem, next);
      applyInitialState(updated);
    } catch (err) {
      setErrorBanner(formatError(err));
    }
  };

  const handleRefreshPorts = async () => {
    setRefreshing(true);
    try {
      const fresh = await api.listPortsNow();
      setPorts(fresh);
      pushToast("Port list refreshed", "info");
    } catch (err) {
      setErrorBanner(formatError(err));
    } finally {
      setRefreshing(false);
    }
  };

  const handleCopyPorts = async () => {
    try {
      await writeText(formatPortsMarkdown(filteredPorts));
      pushToast("Ports table copied as Markdown", "live");
    } catch (err) {
      setErrorBanner(formatError(err));
    }
  };

  const handleOpenInBrowser = async (port: number) => {
    try {
      await api.openLocalhostUrl(port);
    } catch (err) {
      setErrorBanner(formatError(err));
    }
  };

  const handleStopDocker = async (entry: PortEntry) => {
    if (!entry.docker_container) return;
    const key = `docker:${entry.docker_container.id}`;
    setBusyKey(key);
    try {
      await api.dockerAction(entry.docker_container.id, "stop");
      pushToast(`Stopped container ${entry.docker_container.name}`, "warn");
      const fresh = await api.listPortsNow();
      setPorts(fresh);
    } catch (err) {
      setErrorBanner(formatError(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleKillPortProcess = async (entry: PortEntry) => {
    if (entry.pid === null || entry.start_time === null) return;
    const key = `pid:${entry.pid}`;
    setBusyKey(key);
    try {
      const report = await api.killProcessTree(entry.pid, entry.start_time);
      if (report.failed.length > 0) {
        setErrorBanner(
          `Kill Tree partial failure (${report.killed_pids.length} killed, ${report.failed.length} failed): ${report.failed[0].message}`,
        );
      } else {
        pushToast(
          `Terminated process tree on :${entry.port} (${report.killed_pids.length} processes)`,
          "live",
        );
      }
      const fresh = await api.listPortsNow();
      setPorts(fresh);
    } catch (err) {
      setErrorBanner(formatError(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleKillLocker = async (entry: FileLockEntry, tree: boolean) => {
    if (entry.start_time === null || entry.is_protected) return;
    const key = `lock:${entry.pid}`;
    setBusyKey(key);
    try {
      if (tree) {
        await api.killProcessTree(entry.pid, entry.start_time);
      } else {
        await api.killProcess(entry.pid, entry.start_time);
      }
      pushToast(`Terminated ${entry.display_label} (PID ${entry.pid})`, "live");
      setLockResult((prev) =>
        prev
          ? { ...prev, entries: prev.entries.filter((e) => e.pid !== entry.pid) }
          : null,
      );
    } catch (err) {
      setErrorBanner(formatError(err));
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <section className="view-panel" aria-label="Ports and Locks view">
      {/* Flush Sub-Bar */}
      <div className="subbar">
        <div className="tab-strip">
          <button
            type="button"
            className={`tab-item ${subtab === "ports" ? "active" : ""}`}
            onClick={() => setSubtab("ports")}
          >
            Network Ports <span className="tab-num">{filteredPorts.length}</span>
          </button>
          <button
            type="button"
            className={`tab-item ${subtab === "locks" ? "active" : ""}`}
            onClick={() => setSubtab("locks")}
          >
            File Locks
          </button>
        </div>

        {subtab === "ports" && (
          <div className="subbar-right">
            <div className="flush-search">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="square"
              >
                <path d="M16 16l4 4M4 11a7 7 0 1 0 14 0a7 7 0 1 0-14 0" />
              </svg>
              <input
                type="text"
                value={portSearchQuery}
                onChange={(e) => setPortSearchQuery(e.target.value)}
                placeholder="Filter :port, container, PID..."
                autoComplete="off"
              />
              {portSearchQuery && (
                <button
                  type="button"
                  className="flush-clear"
                  onClick={() => setPortSearchQuery("")}
                  aria-label="Clear port filter"
                >
                  ×
                </button>
              )}
            </div>

            <button
              type="button"
              className={`rocker-btn live ${listeningOnly ? "active" : ""}`}
              onClick={() => void handleToggleListening()}
            >
              <span className="rocker-switch" aria-hidden="true">
                <i />
              </span>
              <span>Listening only</span>
            </button>

            <button
              type="button"
              className="flush-btn"
              onClick={() => void handleCopyPorts()}
            >
              Copy Markdown
            </button>
            <button
              type="button"
              className="flush-btn"
              disabled={refreshing}
              onClick={() => void handleRefreshPorts()}
            >
              {refreshing ? "Refreshing..." : "Refresh"}
            </button>
          </div>
        )}
      </div>

      {/* Subtab: Network Ports */}
      {subtab === "ports" ? (
        <div className="table-scroll">
          <div className="table-head ports-grid">
            <span>Proto</span>
            <span>Port</span>
            <span>Address</span>
            <span>State</span>
            <span className="right">PID</span>
            <span>Owner</span>
            <span className="right">Actions</span>
          </div>

          {filteredPorts.length === 0 ? (
            <div className="empty-state">No ports match the current filter.</div>
          ) : (
            filteredPorts.map((p, idx) => {
              const isDocker =
                p.owner_kind === "docker_container" && p.docker_container !== null;
              const isWsl = p.owner_kind === "wsl_relay";
              const isSystem = p.owner_kind === "system";
              const stateCls = p.state === "LISTEN" ? "is-up" : "";
              const canKill =
                !isDocker &&
                !isWsl &&
                !isSystem &&
                !p.is_protected &&
                p.pid !== null &&
                p.start_time !== null;

              return (
                <div
                  key={`${p.protocol}:${p.local_addr}:${p.port}:${p.pid ?? "none"}:${p.state}:${idx}`}
                  className="port-row ports-grid"
                >
                  <span
                    className="mono"
                    style={{
                      textTransform: "uppercase",
                      color: "var(--ink-muted)",
                      fontSize: "11px",
                    }}
                  >
                    {p.protocol}
                  </span>
                  <span
                    className="mono tabular port-num"
                    style={{ fontWeight: 600, fontSize: "12.5px" }}
                  >
                    {p.port}
                  </span>
                  <span
                    className="mono"
                    style={{ color: "var(--ink-secondary)", fontSize: "11.5px" }}
                  >
                    {p.local_addr}
                  </span>
                  <span className={`state-label ${stateCls}`}>
                    <span className="state-sq" />
                    {p.state || "Bound"}
                  </span>
                  <span
                    className="mono right tabular"
                    style={{ color: "var(--ink-muted)", fontSize: "11.5px" }}
                  >
                    {p.pid ?? "—"}
                  </span>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                      minWidth: 0,
                      overflow: "hidden",
                    }}
                  >
                    {isDocker ? (
                      <>
                        <span className="meta-tag accent">Docker</span>
                        <span style={{ fontWeight: 500 }}>
                          {p.docker_container!.name}
                        </span>
                        <span
                          className="mono"
                          style={{
                            fontSize: "11px",
                            color: "var(--ink-muted)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {p.docker_container!.image}
                        </span>
                      </>
                    ) : isWsl ? (
                      <>
                        <span className="meta-tag">WSL2 Relay</span>
                        <span style={{ fontWeight: 500 }}>
                          {p.process_name ?? "wslrelay.exe"}
                        </span>
                      </>
                    ) : (
                      <>
                        {p.is_protected && <ShieldFlag />}
                        <span
                          style={{
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {p.display_label ?? p.process_name ?? "System"}
                        </span>
                      </>
                    )}
                  </div>
                  <div className="row-actions">
                    {p.protocol === "tcp" && (
                      <button
                        type="button"
                        className="btn btn-xs"
                        title={`Open http://localhost:${p.port}`}
                        onClick={() => void handleOpenInBrowser(p.port)}
                      >
                        Open ↗
                      </button>
                    )}
                    {isDocker ? (
                      <button
                        type="button"
                        className="btn btn-xs btn-kill"
                        disabled={busyKey === `docker:${p.docker_container!.id}`}
                        onClick={() => void handleStopDocker(p)}
                      >
                        Stop Container
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-xs btn-tree"
                        disabled={!canKill || busyKey === `pid:${p.pid}`}
                        onClick={() => void handleKillPortProcess(p)}
                      >
                        Kill Tree
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      ) : (
        /* Subtab: File Locks */
        <div className="locks-layout">
          <div className={`drop-band ${dragging ? "dragging" : ""}`}>
            <div style={{ fontSize: "12.5px", color: "var(--ink-secondary)" }}>
              Drop a locked file or folder (e.g.{" "}
              <code className="mono" style={{ color: "var(--ink-primary)" }}>
                node_modules
              </code>
              ) here, or enter a path:
            </div>

            <form
              className="drop-form"
              onSubmit={(e) => {
                e.preventDefault();
                void runLockScan(lockPath);
              }}
            >
              <input
                type="text"
                value={lockPath}
                onChange={(e) => setLockPath(e.target.value)}
                placeholder="C:\Projects\my-app\node_modules"
              />
              <button type="submit" disabled={scanning || !lockPath.trim()}>
                {scanning ? "Scanning..." : "Find locks"}
              </button>
            </form>
          </div>

          <div className="caveat-band">
            <strong>Non-UAC inspection:</strong>
            <span>
              Checks open file handles (Restart Manager), loaded modules, and working
              directories (CWD) without administrator rights. Directory watchers using{" "}
              <code className="mono">ReadDirectoryChangesW</code> (chokidar / Vite)
              without open handles cannot be detected without elevation.
            </span>
          </div>

          {!lockResult ? (
            <div className="empty-state">
              Drop a file or folder above, or click Find locks to locate blocking
              processes.
            </div>
          ) : (
            <div>
              <div className="section-bar">
                <span>Locking processes ({lockResult.entries.length})</span>
                <span className="section-meta">
                  Scanned {lockResult.scanned_files} files
                  {lockResult.truncated ? " · Safety limit reached (512)" : ""}
                </span>
              </div>

              {lockResult.entries.length === 0 ? (
                <div className="empty-state">
                  <span>
                    No locking processes detected for{" "}
                    <code className="mono">{lastScannedPath ?? lockPath}</code>
                  </span>
                  <span style={{ fontSize: "11.5px", color: "var(--ink-faint)" }}>
                    If deletion is still blocked, the folder may be held by a directory
                    watcher (ReadDirectoryChangesW) or an elevated process.
                  </span>
                </div>
              ) : (
                lockResult.entries.map((en) => {
                  const meta = LOCK_SOURCE_META[en.lock_source];
                  const disabled =
                    en.is_protected ||
                    en.start_time === null ||
                    busyKey === `lock:${en.pid}`;

                  return (
                    <div key={`${en.pid}-${en.lock_source}`} className="deck-row">
                      <div className="deck-row-main">
                        <div className="deck-row-top">
                          {en.is_protected && <ShieldFlag />}
                          <span className="deck-row-name">{en.display_label}</span>
                          <span
                            className="mono"
                            style={{ fontSize: "11px", color: "var(--ink-muted)" }}
                          >
                            PID {en.pid}
                          </span>
                          <span className={`state-label ${meta.cls}`}>
                            <span className="state-sq" />
                            {meta.label}
                          </span>
                        </div>
                        <div className="deck-row-meta">
                          CWD: {en.cwd ?? "Unavailable"}
                        </div>
                      </div>
                      <div className="deck-row-actions">
                        <button
                          type="button"
                          className="btn btn-xs btn-kill"
                          disabled={disabled}
                          onClick={() => void handleKillLocker(en, false)}
                        >
                          Kill
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs btn-tree"
                          disabled={disabled}
                          onClick={() => void handleKillLocker(en, true)}
                        >
                          Kill Tree
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
