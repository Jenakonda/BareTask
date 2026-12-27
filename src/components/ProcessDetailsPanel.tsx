import { useCallback, useEffect, useState } from "react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import {
  Check,
  Copy,
  ExternalLink,
  FolderOpen,
  GitBranch,
  KeyRound,
  RefreshCw,
  Shield,
  Skull,
  X,
} from "lucide-react";
import { formatProcessMarkdown } from "@/lib/format";
import { api, formatError } from "@/lib/tauri";
import { useAppStore } from "@/store/useAppStore";
import type { ProcessDetails, ProcessEnvResult } from "@/types/ipc";

export function ProcessDetailsPanel() {
  const selectedProcess = useAppStore((s) => s.selectedProcess);
  const system = useAppStore((s) => s.system);
  const setSelectedProcess = useAppStore((s) => s.setSelectedProcess);
  const setErrorBanner = useAppStore((s) => s.setErrorBanner);

  const [details, setDetails] = useState<ProcessDetails | null>(null);
  const [loading, setLoading] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const [envResult, setEnvResult] = useState<ProcessEnvResult | null>(null);
  const [envLoading, setEnvLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);

  const loadDetails = useCallback(async (pid: number, startTime: number) => {
    setLoading(true);
    setLocalError(null);
    setEnvResult(null);
    try {
      const res = await api.getProcessDetails(pid, startTime);
      setDetails(res);
    } catch (err) {
      setDetails(null);
      setLocalError(formatError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!selectedProcess) {
      setDetails(null);
      setEnvResult(null);
      setLocalError(null);
      return;
    }
    void loadDetails(selectedProcess.pid, selectedProcess.start_time);
  }, [selectedProcess, loadDetails]);

  if (!selectedProcess) return null;

  const handleLoadEnv = async () => {
    setEnvLoading(true);
    try {
      const res = await api.getProcessEnv(
        selectedProcess.pid,
        selectedProcess.start_time,
      );
      setEnvResult(res);
    } catch (err) {
      setErrorBanner(formatError(err));
    } finally {
      setEnvLoading(false);
    }
  };

  const handleCopyMarkdown = async () => {
    if (!details) return;
    try {
      await writeText(formatProcessMarkdown(details));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch (err) {
      setErrorBanner(formatError(err));
    }
  };

  const handleOpenPath = async (path: string, reveal: boolean) => {
    try {
      await api.openPath(path, reveal);
    } catch (err) {
      setErrorBanner(formatError(err));
    }
  };

  const handleKill = async (tree: boolean) => {
    if (!details || details.is_protected) return;
    setActionBusy(true);
    try {
      if (tree) {
        const report = await api.killProcessTree(details.pid, details.start_time);
        if (report.failed.length > 0) {
          setErrorBanner(
            `Kill Tree partial failure: ${report.failed.map((f) => `PID ${f.pid} (${f.code})`).join(", ")}`,
          );
        }
      } else {
        await api.killProcess(details.pid, details.start_time);
      }
      setSelectedProcess(null);
    } catch (err) {
      setErrorBanner(formatError(err));
    } finally {
      setActionBusy(false);
    }
  };

  const selectRelatedPid = (pid: number) => {
    const found = system?.processes.find((p) => p.pid === pid);
    if (found) {
      setSelectedProcess({ pid: found.pid, start_time: found.start_time });
    }
  };

  return (
    <aside className="flex h-full w-[420px] shrink-0 flex-col border-l border-[#30363d] bg-[#161b22]">
      {/* Header */}
      <div className="flex items-start justify-between gap-2 border-b border-[#30363d] px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            {details?.is_protected && (
              <Shield className="h-4 w-4 shrink-0 text-[#d29922]" />
            )}
            <h2 className="truncate text-sm font-semibold text-[#e6edf3]">
              {details?.display_label ?? `PID ${selectedProcess.pid}`}
            </h2>
          </div>
          <p className="mt-0.5 font-mono text-[11px] text-[#8b949e]">
            {details ? `${details.name} · ${details.category}` : "Loading details..."}
          </p>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() =>
              void loadDetails(selectedProcess.pid, selectedProcess.start_time)
            }
            className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
            title="Refresh details"
            aria-label="Refresh details"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
          <button
            type="button"
            onClick={() => setSelectedProcess(null)}
            className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
            title="Close panel (Esc)"
            aria-label="Close panel"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 space-y-4 overflow-auto p-4 text-xs">
        {localError && (
          <div className="rounded border border-[#f85149]/40 bg-[#f85149]/10 p-2.5 text-[#f85149]">
            {localError}
          </div>
        )}

        {details && (
          <>
            {details.access_denied && (
              <div className="rounded border border-[#d29922]/40 bg-[#d29922]/10 p-2.5 text-[#d29922]">
                Limited access: this process runs with higher privileges. Some fields
                (CWD, command line, environment) may be unavailable.
              </div>
            )}

            {/* PIDs */}
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded border border-[#30363d] bg-[#0d1117] p-2">
                <div className="text-[10px] uppercase text-[#8b949e]">PID</div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-[#e6edf3]">
                  {details.pid}
                </div>
              </div>
              <div className="rounded border border-[#30363d] bg-[#0d1117] p-2">
                <div className="text-[10px] uppercase text-[#8b949e]">Parent PID</div>
                <div className="mt-0.5 font-mono text-sm text-[#e6edf3]">
                  {details.parent_pid !== null ? (
                    <button
                      type="button"
                      onClick={() => selectRelatedPid(details.parent_pid!)}
                      className="text-[#58a6ff] hover:underline"
                    >
                      {details.parent_pid}
                    </button>
                  ) : (
                    "—"
                  )}
                </div>
              </div>
            </div>

            {/* Child PIDs */}
            <div>
              <div className="mb-1 text-[11px] font-medium uppercase text-[#8b949e]">
                Child PIDs ({details.child_pids.length})
              </div>
              {details.child_pids.length === 0 ? (
                <div className="text-[#6e7681]">None</div>
              ) : (
                <div className="flex flex-wrap gap-1">
                  {details.child_pids.map((cpid) => (
                    <button
                      key={cpid}
                      type="button"
                      onClick={() => selectRelatedPid(cpid)}
                      className="rounded border border-[#30363d] bg-[#0d1117] px-1.5 py-0.5 font-mono text-[11px] text-[#58a6ff] hover:border-[#58a6ff]"
                    >
                      {cpid}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* CWD */}
            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[11px] font-medium uppercase text-[#8b949e]">
                  Working Directory (CWD)
                </span>
                {details.cwd && (
                  <button
                    type="button"
                    onClick={() => void handleOpenPath(details.cwd!, false)}
                    className="flex items-center gap-1 text-[11px] text-[#58a6ff] hover:underline"
                  >
                    <FolderOpen className="h-3 w-3" />
                    Open CWD
                  </button>
                )}
              </div>
              <div className="break-all rounded border border-[#30363d] bg-[#0d1117] p-2 font-mono text-[11px] text-[#e6edf3]">
                {details.cwd ?? <span className="text-[#6e7681]">Unavailable</span>}
              </div>
            </div>

            {/* Exe */}
            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[11px] font-medium uppercase text-[#8b949e]">
                  Executable
                </span>
                {details.exe_path && (
                  <button
                    type="button"
                    onClick={() => void handleOpenPath(details.exe_path!, true)}
                    className="flex items-center gap-1 text-[11px] text-[#58a6ff] hover:underline"
                  >
                    <FolderOpen className="h-3 w-3" />
                    Reveal Exe
                  </button>
                )}
              </div>
              <div className="break-all rounded border border-[#30363d] bg-[#0d1117] p-2 font-mono text-[11px] text-[#e6edf3]">
                {details.exe_path ?? <span className="text-[#6e7681]">Unavailable</span>}
              </div>
            </div>

            {/* Command Line (already redacted in Rust) */}
            <div>
              <div className="mb-1 text-[11px] font-medium uppercase text-[#8b949e]">
                Command Line (Redacted)
              </div>
              <div className="max-h-28 overflow-auto break-all rounded border border-[#30363d] bg-[#0d1117] p-2 font-mono text-[11px] text-[#e6edf3]">
                {details.cmdline ?? <span className="text-[#6e7681]">Unavailable</span>}
              </div>
            </div>

            {/* Bound Ports */}
            <div>
              <div className="mb-1 text-[11px] font-medium uppercase text-[#8b949e]">
                Bound Ports ({details.ports.length})
              </div>
              {details.ports.length === 0 ? (
                <div className="text-[#6e7681]">No active sockets</div>
              ) : (
                <div className="space-y-1">
                  {details.ports.map((p) => (
                    <div
                      key={`${p.protocol}:${p.local_addr}:${p.port}:${p.state}`}
                      className="flex items-center justify-between rounded border border-[#30363d] bg-[#0d1117] px-2 py-1 font-mono text-[11px]"
                    >
                      <span>
                        <span className="uppercase text-[#8b949e]">{p.protocol}</span>{" "}
                        {p.local_addr}:
                        <span className="font-semibold text-[#58a6ff]">{p.port}</span>{" "}
                        {p.state && (
                          <span className="text-[#3fb950]">({p.state})</span>
                        )}
                      </span>
                      {p.protocol === "tcp" && p.port > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            void api
                              .openLocalhostUrl(p.port)
                              .catch((e) => setErrorBanner(formatError(e)))
                          }
                          className="flex items-center gap-1 text-[#58a6ff] hover:underline"
                          title={`Open http://localhost:${p.port}`}
                        >
                          <ExternalLink className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* On-demand Env */}
            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[11px] font-medium uppercase text-[#8b949e]">
                  Environment Variables (Redacted)
                </span>
                <button
                  type="button"
                  onClick={() => void handleLoadEnv()}
                  disabled={envLoading}
                  className="flex items-center gap-1 rounded border border-[#30363d] bg-[#0d1117] px-2 py-0.5 text-[11px] text-[#e6edf3] hover:border-[#58a6ff] disabled:opacity-50"
                >
                  <KeyRound className="h-3 w-3" />
                  {envLoading ? "Loading..." : envResult ? "Reload Env" : "Load Env"}
                </button>
              </div>
              {envResult && (
                <div className="max-h-48 overflow-auto rounded border border-[#30363d] bg-[#0d1117] p-2 font-mono text-[11px]">
                  {envResult.access_denied ? (
                    <span className="text-[#d29922]">
                      Access denied reading environment block.
                    </span>
                  ) : envResult.entries.length === 0 ? (
                    <span className="text-[#6e7681]">No environment entries found.</span>
                  ) : (
                    <div className="space-y-1">
                      {envResult.entries.map(([k, v], idx) => (
                        <div key={`${k}-${idx}`} className="break-all">
                          <span className="text-[#58a6ff]">{k}</span>
                          <span className="text-[#8b949e]">=</span>
                          <span
                            className={
                              v === "[REDACTED]" ? "text-[#d29922]" : "text-[#e6edf3]"
                            }
                          >
                            {v}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Footer Actions */}
      {details && (
        <div className="flex items-center justify-between gap-2 border-t border-[#30363d] px-4 py-2.5">
          <button
            type="button"
            onClick={() => void handleCopyMarkdown()}
            className="flex items-center gap-1.5 rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1.5 text-xs text-[#e6edf3] hover:border-[#58a6ff]"
          >
            {copied ? (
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

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={details.is_protected || actionBusy}
              onClick={() => void handleKill(false)}
              className="flex items-center gap-1 rounded border border-[#f85149]/40 bg-[#f85149]/10 px-2.5 py-1.5 text-xs text-[#f85149] hover:bg-[#f85149]/20 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Skull className="h-3.5 w-3.5" />
              Kill
            </button>
            <button
              type="button"
              disabled={details.is_protected || actionBusy}
              onClick={() => void handleKill(true)}
              className="flex items-center gap-1 rounded border border-[#d29922]/40 bg-[#d29922]/10 px-2.5 py-1.5 text-xs text-[#d29922] hover:bg-[#d29922]/20 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <GitBranch className="h-3.5 w-3.5" />
              Kill Tree
            </button>
          </div>
        </div>
      )}
    </aside>
  );
}
