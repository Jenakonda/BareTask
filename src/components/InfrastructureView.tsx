import { useCallback, useEffect, useState } from "react";
import { formatBytes } from "@/lib/format";
import { api, formatError } from "@/lib/tauri";
import { useAppStore } from "@/store/useAppStore";
import type { DockerAction, ServiceAction, StopStackReport } from "@/types/ipc";

export function InfrastructureView() {
  const infra = useAppStore((s) => s.infra);
  const system = useAppStore((s) => s.system);
  const setInfra = useAppStore((s) => s.setInfra);
  const setErrorBanner = useAppStore((s) => s.setErrorBanner);
  const pushToast = useAppStore((s) => s.pushToast);

  const [refreshing, setRefreshing] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [stackModalOpen, setStackModalOpen] = useState(false);
  const [selectedContainers, setSelectedContainers] = useState<Set<string>>(
    () => new Set(),
  );
  const [selectedServices, setSelectedServices] = useState<Set<string>>(
    () => new Set(),
  );
  const [includeWslShutdown, setIncludeWslShutdown] = useState(false);
  const [stoppingStack, setStoppingStack] = useState(false);
  const [stackReport, setStackReport] = useState<StopStackReport | null>(null);

  const [wslConfirmOpen, setWslConfirmOpen] = useState(false);

  const refreshInfra = useCallback(
    async (notify = false) => {
      setRefreshing(true);
      try {
        const fresh = await api.getInfraNow();
        setInfra(fresh);
        if (notify) pushToast("Стан інфраструктури оновлено", "info");
      } catch (err) {
        setErrorBanner(formatError(err));
      } finally {
        setRefreshing(false);
      }
    },
    [pushToast, setErrorBanner, setInfra],
  );

  useEffect(() => {
    if (!infra) {
      void refreshInfra();
    }
  }, [infra, refreshInfra]);

  const containers = infra?.containers ?? [];
  const distros = infra?.wsl_distros ?? [];
  const services = infra?.services ?? [];

  const runningContainers = containers.filter((c) => c.state === "running");
  const runningServices = services.filter(
    (s) => s.status === "running" || s.status === "start_pending",
  );
  const wslRunning =
    distros.some((d) => d.state === "running") ||
    (infra?.wsl_vmmem_ram_bytes ?? 0) > 0;
  const dockerRunning =
    (infra?.docker_available ?? false) ||
    (system?.docker_running_count !== null &&
      system?.docker_running_count !== undefined);

  const handleDockerAction = async (
    id: string,
    name: string,
    action: DockerAction,
  ) => {
    setBusyKey(`docker:${id}:${action}`);
    try {
      await api.dockerAction(id, action);
      pushToast(
        action === "start"
          ? `Запущено контейнер ${name}`
          : action === "stop"
            ? `Зупинено контейнер ${name}`
            : `Перезапущено контейнер ${name}`,
        action === "start" ? "live" : action === "stop" ? "warn" : "info",
      );
      await refreshInfra();
    } catch (err) {
      setErrorBanner(formatError(err));
    } finally {
      setBusyKey(null);
    }
  };

  const executeWslShutdown = async () => {
    setWslConfirmOpen(false);
    setBusyKey("wsl:shutdown");
    try {
      await api.wslAction("shutdown", null);
      pushToast("Виконано wsl --shutdown", "warn");
      await refreshInfra();
    } catch (err) {
      setErrorBanner(formatError(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleWslTerminate = async (distro: string) => {
    setBusyKey(`wsl:terminate:${distro}`);
    try {
      await api.wslAction("terminate", distro);
      pushToast(`Зупинено дистрибутив ${distro}`, "warn");
      await refreshInfra();
    } catch (err) {
      setErrorBanner(formatError(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleServiceAction = async (name: string, action: ServiceAction) => {
    setBusyKey(`svc:${name}:${action}`);
    try {
      await api.serviceAction(name, action);
      pushToast(
        `Службу ${name} ${
          action === "stop"
            ? "зупинено"
            : action === "restart"
              ? "перезапущено"
              : "запущено"
        }`,
        action === "stop" ? "warn" : "live",
      );
      await refreshInfra();
    } catch (err) {
      setErrorBanner(formatError(err));
    } finally {
      setBusyKey(null);
    }
  };

  const openStopStackModal = () => {
    setSelectedContainers(new Set(runningContainers.map((c) => c.id)));
    setSelectedServices(new Set(runningServices.map((s) => s.name)));
    setIncludeWslShutdown(wslRunning);
    setStackModalOpen(true);
  };

  const handleConfirmStopStack = async () => {
    setStoppingStack(true);
    try {
      const report = await api.stopDevStack(
        Array.from(selectedContainers),
        Array.from(selectedServices),
        includeWslShutdown,
      );
      setStackReport(report);
      setStackModalOpen(false);
      pushToast("Операцію Stop Dev Stack завершено", "live");
      await refreshInfra();
    } catch (err) {
      setErrorBanner(formatError(err));
    } finally {
      setStoppingStack(false);
    }
  };

  const toggleSetItem = (
    setter: React.Dispatch<React.SetStateAction<Set<string>>>,
    value: string,
  ) => {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(value)) next.delete(value);
      else next.add(value);
      return next;
    });
  };

  const totalFailures = stackReport
    ? stackReport.docker_failed.length +
      stackReport.services_failed.length +
      (stackReport.wsl_error ? 1 : 0)
    : 0;

  return (
    <section className="view-panel" aria-label="Infrastructure view">
      {/* KPI Strip */}
      <div className="infra-kpi-strip">
        <div className="kpi-cell">
          <span className="kpi-label">Docker containers</span>
          <span className="kpi-val tabular">
            {runningContainers.length}{" "}
            <span style={{ color: "var(--ink-muted)", fontWeight: 400 }}>
              / {containers.length}
            </span>
          </span>
          <span className="kpi-sub">
            {infra && !infra.docker_available
              ? "Engine unavailable"
              : "Named Pipe · docker_engine"}
          </span>
        </div>

        <div className="kpi-cell">
          <span className="kpi-label">Shared WSL2 / Docker VM</span>
          <span
            className="kpi-val tabular"
            style={{ color: wslRunning ? "var(--accent)" : "var(--ink-muted)" }}
          >
            {wslRunning ? formatBytes(infra?.wsl_vmmem_ram_bytes ?? 0) : "Off"}
          </span>
          <span className="kpi-sub">vmmemWSL private working set</span>
        </div>

        <div className="kpi-cell">
          <span className="kpi-label">Dev Windows services</span>
          <span className="kpi-val tabular">
            {runningServices.length}{" "}
            <span style={{ color: "var(--ink-muted)", fontWeight: 400 }}>
              / {services.length}
            </span>
          </span>
          <span className="kpi-sub">Elevated SCM helper on demand</span>
        </div>

        <div className="kpi-actions">
          <button
            type="button"
            className="flush-btn"
            disabled={refreshing}
            onClick={() => void refreshInfra(true)}
          >
            {refreshing ? "Refreshing..." : "Refresh"}
          </button>
          <button
            type="button"
            className="flush-btn danger-trigger"
            disabled={!infra}
            onClick={openStopStackModal}
          >
            Stop Dev Stack
          </button>
        </div>
      </div>

      {/* Stop Dev Stack Report Banner */}
      {stackReport && (
        <div className="report-banner">
          <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
            <span>
              Stop Dev Stack завершено: Docker зупинено{" "}
              <strong className="mono">{stackReport.docker_stopped.length}</strong>,
              служби зупинено{" "}
              <strong className="mono">{stackReport.services_stopped.length}</strong>,
              WSL2 —{" "}
              <strong>
                {stackReport.wsl_error
                  ? `помилка (${stackReport.wsl_error.code})`
                  : stackReport.wsl_stopped
                    ? "вимкнено"
                    : "пропущено"}
              </strong>
              .
            </span>
            {totalFailures > 0 && (
              <div
                className="mono"
                style={{ fontSize: "11px", color: "var(--tone-danger)" }}
              >
                {[
                  ...stackReport.docker_failed,
                  ...stackReport.services_failed,
                  ...(stackReport.wsl_error ? [stackReport.wsl_error] : []),
                ]
                  .map((f) => `${f.target}: ${f.message} (${f.code})`)
                  .join(" · ")}
              </div>
            )}
          </div>
          <button
            type="button"
            className="btn-close"
            onClick={() => setStackReport(null)}
            aria-label="Dismiss"
          >
            ×
          </button>
        </div>
      )}

      {/* 2-Column Control Deck */}
      <div className="infra-deck">
        {/* Left Column: Docker Containers */}
        <div className="deck-col">
          <div className="section-bar">
            <span>Docker containers</span>
            <span className="section-meta">{runningContainers.length} running</span>
          </div>

          {!infra ? (
            <div className="empty-state">Завантаження Docker...</div>
          ) : !infra.docker_available ? (
            <div className="empty-state">
              Docker Engine недоступний через локальний Named Pipe.
            </div>
          ) : containers.length === 0 ? (
            <div className="empty-state">Контейнери Docker відсутні.</div>
          ) : (
            containers.map((c) => {
              const up = c.state === "running";
              const isBusy = busyKey?.startsWith(`docker:${c.id}:`) ?? false;
              return (
                <div key={c.id} className="deck-row">
                  <div className="deck-row-main">
                    <div className="deck-row-top">
                      <span className="deck-row-name">{c.name}</span>
                      <span className={`state-label ${up ? "is-up" : ""}`}>
                        <span className="state-sq" />
                        {c.state}
                      </span>
                    </div>
                    <div className="deck-row-meta">
                      <span>{c.image}</span>
                      <span>·</span>
                      <span>{c.status_text}</span>
                      {c.ports.map((p, idx) => (
                        <span
                          key={`${p.protocol}:${p.host_port}:${p.container_port}:${idx}`}
                          style={{ color: "var(--ink-primary)" }}
                        >
                          {p.host_port}→{p.container_port}/{p.protocol}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="deck-row-actions">
                    {up ? (
                      <button
                        type="button"
                        className="btn btn-xs btn-kill"
                        disabled={isBusy}
                        onClick={() => void handleDockerAction(c.id, c.name, "stop")}
                      >
                        Stop
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-xs btn-start"
                        disabled={isBusy}
                        onClick={() => void handleDockerAction(c.id, c.name, "start")}
                      >
                        Start
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-xs"
                      disabled={isBusy}
                      onClick={() => void handleDockerAction(c.id, c.name, "restart")}
                    >
                      Restart
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Right Column: WSL2 + Dev Windows Services */}
        <div className="deck-col">
          <div className="section-bar">
            <span>WSL2 distributions</span>
            <button
              type="button"
              className="btn btn-xs btn-tree"
              disabled={!wslRunning || busyKey === "wsl:shutdown"}
              onClick={() => {
                if (dockerRunning) setWslConfirmOpen(true);
                else void executeWslShutdown();
              }}
            >
              {busyKey === "wsl:shutdown" ? "Shutting down..." : "Shutdown WSL2"}
            </button>
          </div>

          {!infra ? (
            <div className="empty-state">Завантаження WSL2...</div>
          ) : !infra.wsl_available ? (
            <div className="empty-state">WSL2 недоступний або не встановлений.</div>
          ) : distros.length === 0 ? (
            <div className="empty-state">Дистрибутиви WSL2 не знайдено.</div>
          ) : (
            distros.map((d) => {
              const up = d.state === "running";
              const isBusy = busyKey === `wsl:terminate:${d.name}`;
              return (
                <div key={d.name} className="deck-row">
                  <div className="deck-row-main">
                    <div className="deck-row-top">
                      <span className="deck-row-name">{d.name}</span>
                      {d.is_default && <span className="meta-tag">Default</span>}
                      <span className={`state-label ${up ? "is-up" : ""}`}>
                        <span className="state-sq" />
                        {d.state}
                      </span>
                    </div>
                    <div className="deck-row-meta">WSL {d.version}</div>
                  </div>
                  <div className="deck-row-actions">
                    <button
                      type="button"
                      className="btn btn-xs btn-kill"
                      disabled={!up || isBusy}
                      onClick={() => void handleWslTerminate(d.name)}
                    >
                      Terminate
                    </button>
                  </div>
                </div>
              );
            })
          )}

          <div
            className="section-bar"
            style={{ borderTop: "1px solid var(--line-default)" }}
          >
            <span>Dev Windows services</span>
            <span className="section-meta">Requires UAC</span>
          </div>

          {!infra ? (
            <div className="empty-state">Завантаження служб...</div>
          ) : services.length === 0 ? (
            <div className="empty-state">
              Локальні служби БД або Docker не знайдено.
            </div>
          ) : (
            services.map((s) => {
              const up = s.status === "running";
              const isBusy = busyKey?.startsWith(`svc:${s.name}:`) ?? false;
              return (
                <div key={s.name} className="deck-row">
                  <div className="deck-row-main">
                    <div className="deck-row-top">
                      <span className="deck-row-name">{s.display_name}</span>
                      <span className={`state-label ${up ? "is-up" : ""}`}>
                        <span className="state-sq" />
                        {s.status}
                      </span>
                      <span className="meta-tag">UAC</span>
                    </div>
                    <div className="deck-row-meta">
                      {s.name} · start: {s.start_type}
                    </div>
                  </div>
                  <div className="deck-row-actions">
                    {up ? (
                      <button
                        type="button"
                        className="btn btn-xs btn-kill"
                        disabled={isBusy}
                        onClick={() => void handleServiceAction(s.name, "stop")}
                      >
                        Stop
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-xs btn-start"
                        disabled={isBusy}
                        onClick={() => void handleServiceAction(s.name, "start")}
                      >
                        Start
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-xs"
                      disabled={isBusy}
                      onClick={() => void handleServiceAction(s.name, "restart")}
                    >
                      Restart
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* WSL Shutdown Warning Modal */}
      {wslConfirmOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="WSL2 Shutdown Warning"
          onClick={() => setWslConfirmOpen(false)}
        >
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3 className="modal-title">
                Shutdown WSL2 while Docker Desktop is active?
              </h3>
              <button
                type="button"
                className="btn-close"
                onClick={() => setWslConfirmOpen(false)}
                aria-label="Close"
              >
                ×
              </button>
            </div>
            <div className="modal-body">
              <p
                style={{
                  margin: 0,
                  color: "var(--ink-secondary)",
                  lineHeight: 1.55,
                }}
              >
                BareTask коректно закриє Docker Desktop перед виконанням{" "}
                <code className="mono" style={{ color: "var(--ink-primary)" }}>
                  wsl --shutdown
                </code>
                , щоб уникнути зависання рушія. Усі активні контейнери та
                WSL2-дистрибутиви будуть зупинені.
              </p>
            </div>
            <div className="modal-foot">
              <button
                type="button"
                className="btn"
                onClick={() => setWslConfirmOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-accent"
                onClick={() => void executeWslShutdown()}
              >
                Shutdown WSL2
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Stop Dev Stack Modal */}
      {stackModalOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Stop Dev Stack"
          onClick={() => !stoppingStack && setStackModalOpen(false)}
        >
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3 className="modal-title">Stop Dev Stack</h3>
              <button
                type="button"
                className="btn-close"
                disabled={stoppingStack}
                onClick={() => setStackModalOpen(false)}
                aria-label="Close"
              >
                ×
              </button>
            </div>
            <div className="modal-body">
              <p style={{ margin: 0, color: "var(--ink-secondary)", fontSize: "12px" }}>
                Порядок зупинки: Docker контейнери → Windows-служби (один запит UAC) →{" "}
                <code className="mono">wsl --shutdown</code>.
              </p>

              <div className="field-stack">
                <span className="spec-k">
                  1. Docker containers ({runningContainers.length})
                </span>
                {runningContainers.length === 0 ? (
                  <span style={{ color: "var(--ink-faint)", fontSize: "12px" }}>
                    Немає запущених
                  </span>
                ) : (
                  runningContainers.map((c) => (
                    <label key={c.id} className="check-item">
                      <input
                        type="checkbox"
                        checked={selectedContainers.has(c.id)}
                        onChange={() => toggleSetItem(setSelectedContainers, c.id)}
                      />
                      <strong>{c.name}</strong>
                      <span className="mono" style={{ color: "var(--ink-muted)" }}>
                        {c.image}
                      </span>
                    </label>
                  ))
                )}
              </div>

              <div className="field-stack">
                <span className="spec-k">
                  2. Windows services ({runningServices.length})
                </span>
                {runningServices.length === 0 ? (
                  <span style={{ color: "var(--ink-faint)", fontSize: "12px" }}>
                    Немає запущених
                  </span>
                ) : (
                  runningServices.map((s) => (
                    <label key={s.name} className="check-item">
                      <input
                        type="checkbox"
                        checked={selectedServices.has(s.name)}
                        onChange={() => toggleSetItem(setSelectedServices, s.name)}
                      />
                      <strong>{s.display_name}</strong>
                      <span className="mono" style={{ color: "var(--ink-muted)" }}>
                        ({s.name})
                      </span>
                    </label>
                  ))
                )}
              </div>

              <div className="field-stack">
                <span className="spec-k">3. WSL2 VM</span>
                <label className="check-item">
                  <input
                    type="checkbox"
                    checked={includeWslShutdown}
                    disabled={!infra?.wsl_available}
                    onChange={(e) => setIncludeWslShutdown(e.target.checked)}
                  />
                  <span>
                    Виконати <code className="mono">wsl --shutdown</code>
                  </span>
                </label>
                {includeWslShutdown && dockerRunning && (
                  <div
                    style={{
                      fontSize: "11.5px",
                      color: "var(--tone-warn)",
                      padding: "6px 10px",
                      background: "var(--bg-void)",
                      borderLeft: "2px solid var(--tone-warn)",
                    }}
                  >
                    Docker Desktop активний — BareTask коректно закриє його перед{" "}
                    <code className="mono">wsl --shutdown</code>.
                  </div>
                )}
              </div>
            </div>
            <div className="modal-foot">
              <button
                type="button"
                className="btn"
                disabled={stoppingStack}
                onClick={() => setStackModalOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-accent"
                disabled={
                  stoppingStack ||
                  (selectedContainers.size === 0 &&
                    selectedServices.size === 0 &&
                    !includeWslShutdown)
                }
                onClick={() => void handleConfirmStopStack()}
              >
                {stoppingStack ? "Stopping..." : "Stop selected"}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
