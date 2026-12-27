import { Fragment, useEffect, useState } from "react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { formatBytes, formatPercent, formatProcessMarkdown } from "@/lib/format";
import { api, formatError } from "@/lib/tauri";
import { useAppStore } from "@/store/useAppStore";
import type { ProcessCategory, ProcessDetails, ProcessEnvResult } from "@/types/ipc";

const CATEGORY_LABELS: Record<ProcessCategory, string> = {
  dev_runtimes: "Dev",
  databases: "Database",
  docker_wsl: "Infra",
  browsers: "Browser",
  apps: "App",
  system: "System",
};

function RedactedText({ text }: { text: string }) {
  const parts = text.split("[REDACTED]");
  if (parts.length === 1) return <>{text}</>;
  return (
    <>
      {parts.map((part, idx) => (
        <Fragment key={idx}>
          {part}
          {idx < parts.length - 1 && (
            <span className="redact-stamp">[REDACTED]</span>
          )}
        </Fragment>
      ))}
    </>
  );
}

export function ProcessDetailsPanel() {
  const selectedProcess = useAppStore((s) => s.selectedProcess);
  const system = useAppStore((s) => s.system);
  const setSelectedProcess = useAppStore((s) => s.setSelectedProcess);
  const setErrorBanner = useAppStore((s) => s.setErrorBanner);
  const pushToast = useAppStore((s) => s.pushToast);

  const [details, setDetails] = useState<ProcessDetails | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [envResult, setEnvResult] = useState<ProcessEnvResult | null>(null);
  const [envLoading, setEnvLoading] = useState(false);
  const [killing, setKilling] = useState(false);

  const pid = selectedProcess?.pid;
  const startTime = selectedProcess?.start_time;

  useEffect(() => {
    if (pid === undefined || startTime === undefined) return;
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setEnvResult(null);

    api
      .getProcessDetails(pid, startTime)
      .then((res) => {
        if (!cancelled) setDetails(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setDetails(null);
          setLoadError(formatError(err));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [pid, startTime]);

  if (!selectedProcess) return null;

  const liveSummary = system?.processes.find(
    (p) => p.pid === selectedProcess.pid && p.start_time === selectedProcess.start_time,
  );

  const jumpToPid = (targetPid: number) => {
    const target = system?.processes.find((p) => p.pid === targetPid);
    if (target) {
      setSelectedProcess({ pid: target.pid, start_time: target.start_time });
    } else {
      pushToast(`Process PID ${targetPid} is hidden or exited`, "warn");
    }
  };

  const handleLoadEnv = async () => {
    setEnvLoading(true);
    try {
      const res = await api.getProcessEnv(
        selectedProcess.pid,
        selectedProcess.start_time,
      );
      setEnvResult(res);
      pushToast("Environment variables loaded (secrets redacted)", "live");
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
      pushToast("Process details copied as Markdown", "live");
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

  const handleOpenPort = async (port: number) => {
    try {
      await api.openLocalhostUrl(port);
    } catch (err) {
      setErrorBanner(formatError(err));
    }
  };

  const handleKill = async (tree: boolean) => {
    if (!details) return;
    setKilling(true);
    try {
      if (tree) {
        const report = await api.killProcessTree(details.pid, details.start_time);
        if (report.failed.length > 0) {
          setErrorBanner(
            `Kill Tree partial failure (${report.killed_pids.length} killed, ${report.failed.length} failed): ${report.failed[0].message}`,
          );
        } else {
          pushToast(
            `Terminated tree for ${details.display_label} (${report.killed_pids.length} processes)`,
            "live",
          );
        }
      } else {
        await api.killProcess(details.pid, details.start_time);
        pushToast(`Terminated ${details.display_label} (PID ${details.pid})`, "live");
      }
      setSelectedProcess(null);
    } catch (err) {
      setErrorBanner(formatError(err));
    } finally {
      setKilling(false);
    }
  };

  const parentSummary =
    details?.parent_pid !== null && details?.parent_pid !== undefined
      ? system?.processes.find((p) => p.pid === details.parent_pid)
      : undefined;

  return (
    <aside className="inspector-drawer" aria-label="Process details">
      <div className="insp-head">
        <div style={{ minWidth: 0 }}>
          <h2 className="insp-title">
            {details?.display_label ?? liveSummary?.display_label ?? `PID ${selectedProcess.pid}`}
          </h2>
          <p className="insp-sub">
            {details
              ? `${details.name} · ${CATEGORY_LABELS[details.category]}`
              : loading
                ? "Loading details..."
                : "Process Inspector"}
          </p>
        </div>
        <button
          type="button"
          className="btn-close"
          onClick={() => setSelectedProcess(null)}
          title="Close (Esc)"
          aria-label="Close"
        >
          ×
        </button>
      </div>

      <div className="insp-body">
        {loading && !details && (
          <div className="empty-state">Loading process details...</div>
        )}

        {loadError && (
          <div className="spec-band" style={{ background: "var(--bg-void)" }}>
            <span style={{ fontSize: "12px", color: "var(--tone-danger)" }}>
              {loadError}
            </span>
          </div>
        )}

        {details && (
          <>
            <div className="spec-grid-3">
              <div className="spec-cell">
                <div className="spec-k">PID</div>
                <div className="spec-v tabular">{details.pid}</div>
              </div>
              <div className="spec-cell">
                <div className="spec-k">Parent PID</div>
                <div className="spec-v tabular">
                  {details.parent_pid !== null ? (
                    parentSummary ? (
                      <button
                        type="button"
                        className="spec-link"
                        style={{ fontFamily: "var(--font-mono)", fontSize: "13px" }}
                        onClick={() => jumpToPid(details.parent_pid!)}
                      >
                        {details.parent_pid}
                      </button>
                    ) : (
                      details.parent_pid
                    )
                  ) : (
                    "—"
                  )}
                </div>
              </div>
              <div className="spec-cell">
                <div className="spec-k">CPU · Memory</div>
                <div
                  className="spec-v tabular"
                  style={{ fontSize: "11.5px", lineHeight: 1.5 }}
                >
                  {liveSummary
                    ? `${formatPercent(liveSummary.cpu_pct)} · ${formatBytes(liveSummary.ram_bytes)}`
                    : "—"}
                </div>
              </div>
            </div>

            {details.access_denied && (
              <div className="spec-band" style={{ background: "var(--bg-void)" }}>
                <span style={{ fontSize: "11.5px", color: "var(--tone-warn)" }}>
                  Limited access: process is running with elevated privileges.
                </span>
              </div>
            )}

            <div className="spec-band">
              <span className="spec-k">
                Child processes ({details.child_pids.length})
              </span>
              {details.child_pids.length === 0 ? (
                <span style={{ fontSize: "12px", color: "var(--ink-faint)" }}>None</span>
              ) : (
                <div style={{ display: "flex", flexWrap: "wrap", gap: "5px" }}>
                  {details.child_pids.map((cpid) => (
                    <button
                      key={cpid}
                      type="button"
                      className="pid-link"
                      onClick={() => jumpToPid(cpid)}
                    >
                      {cpid}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="spec-band">
              <div className="spec-band-head">
                <span className="spec-k">Working directory</span>
                {details.cwd && (
                  <button
                    type="button"
                    className="spec-link"
                    onClick={() => void handleOpenPath(details.cwd!, false)}
                  >
                    Open folder ↗
                  </button>
                )}
              </div>
              <div className="mono-block">
                {details.cwd ?? (
                  <span style={{ color: "var(--ink-faint)" }}>Unavailable</span>
                )}
              </div>
            </div>

            <div className="spec-band">
              <div className="spec-band-head">
                <span className="spec-k">Executable</span>
                {details.exe_path && (
                  <button
                    type="button"
                    className="spec-link"
                    onClick={() => void handleOpenPath(details.exe_path!, true)}
                  >
                    Reveal file ↗
                  </button>
                )}
              </div>
              <div className="mono-block">
                {details.exe_path ?? (
                  <span style={{ color: "var(--ink-faint)" }}>Unavailable</span>
                )}
              </div>
            </div>

            <div className="spec-band">
              <span className="spec-k">Command line (redacted)</span>
              <div className="mono-block">
                {details.cmdline ? (
                  <RedactedText text={details.cmdline} />
                ) : (
                  <span style={{ color: "var(--ink-faint)" }}>Unavailable</span>
                )}
              </div>
            </div>

            <div className="spec-band">
              <span className="spec-k">Bound ports ({details.ports.length})</span>
              {details.ports.length === 0 ? (
                <span style={{ fontSize: "12px", color: "var(--ink-faint)" }}>
                  No active sockets
                </span>
              ) : (
                details.ports.map((pt, idx) => (
                  <div
                    key={`${pt.protocol}:${pt.local_addr}:${pt.port}:${idx}`}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      padding: "6px 10px",
                      background: "var(--bg-void)",
                      borderLeft: "2px solid var(--accent)",
                      fontFamily: "var(--font-mono)",
                      fontSize: "11px",
                    }}
                  >
                    <span>
                      {pt.protocol.toUpperCase()} {pt.local_addr}:
                      <strong style={{ color: "var(--ink-primary)" }}>{pt.port}</strong>{" "}
                      {pt.state && (
                        <span style={{ color: "var(--tone-live)" }}>{pt.state}</span>
                      )}
                    </span>
                    {pt.protocol === "tcp" && (
                      <button
                        type="button"
                        className="spec-link"
                        onClick={() => void handleOpenPort(pt.port)}
                      >
                        Open ↗
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>

            <div className="spec-band">
              <div className="spec-band-head">
                <span className="spec-k">Environment variables</span>
                <button
                  type="button"
                  className="btn btn-xs"
                  disabled={envLoading}
                  onClick={() => void handleLoadEnv()}
                >
                  {envLoading ? "Loading..." : envResult ? "Reload Env" : "Load Env"}
                </button>
              </div>
              {!envResult ? (
                <div className="mono-block" style={{ color: "var(--ink-muted)" }}>
                  Click Load Env to inspect variables on demand. Secrets are redacted in
                  Rust before reaching the UI.
                </div>
              ) : envResult.access_denied ? (
                <div className="mono-block" style={{ color: "var(--tone-warn)" }}>
                  Access denied: process is running with elevated privileges.
                </div>
              ) : envResult.entries.length === 0 ? (
                <div className="mono-block" style={{ color: "var(--ink-muted)" }}>
                  No environment variables found
                </div>
              ) : (
                <div className="mono-block">
                  {envResult.entries.map(([k, v], i) => (
                    <div key={`${k}-${i}`}>
                      <span style={{ color: "var(--ink-primary)" }}>{k}</span>=
                      <RedactedText text={v} />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      <div className="insp-footer">
        <button
          type="button"
          className="insp-foot-btn"
          disabled={!details}
          onClick={() => void handleCopyMarkdown()}
        >
          Copy Markdown
        </button>
        <button
          type="button"
          className="insp-foot-btn kill"
          disabled={!details || details.is_protected || killing}
          onClick={() => void handleKill(false)}
        >
          Kill
        </button>
        <button
          type="button"
          className="insp-foot-btn tree"
          disabled={!details || details.is_protected || killing}
          onClick={() => void handleKill(true)}
        >
          Kill Tree
        </button>
      </div>
    </aside>
  );
}
