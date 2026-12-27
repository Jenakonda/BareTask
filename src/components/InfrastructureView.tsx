import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Container,
  Play,
  Power,
  RefreshCw,
  RotateCw,
  Server,
  Square,
  Terminal,
  X,
  XCircle,
} from "lucide-react";
import { formatBytes } from "@/lib/format";
import { api, formatError } from "@/lib/tauri";
import { useAppStore } from "@/store/useAppStore";
import type {
  DockerAction,
  ServiceAction,
  StopStackReport,
} from "@/types/ipc";

export function InfrastructureView() {
  const infra = useAppStore((s) => s.infra);
  const system = useAppStore((s) => s.system);
  const setInfra = useAppStore((s) => s.setInfra);
  const setErrorBanner = useAppStore((s) => s.setErrorBanner);

  const [refreshing, setRefreshing] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Stop Dev Stack modal state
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

  // WSL Shutdown confirmation modal when Docker Desktop is running
  const [wslConfirmOpen, setWslConfirmOpen] = useState(false);

  const refreshInfra = useCallback(async () => {
    setRefreshing(true);
    try {
      const fresh = await api.getInfraNow();
      setInfra(fresh);
    } catch (err) {
      setErrorBanner(formatError(err));
    } finally {
      setRefreshing(false);
    }
  }, [setErrorBanner, setInfra]);

  useEffect(() => {
    if (!infra) {
      void refreshInfra();
    }
  }, [infra, refreshInfra]);

  const dockerRunning =
    (infra?.docker_available ?? false) ||
    (system?.docker_running_count !== null &&
      system?.docker_running_count !== undefined);

  const runningContainers =
    infra?.containers.filter((c) => c.state === "running") ?? [];
  const runningServices =
    infra?.services.filter(
      (s) => s.status === "running" || s.status === "start_pending",
    ) ?? [];
  const wslActive =
    (infra?.wsl_distros.some((d) => d.state === "running") ?? false) ||
    (infra?.wsl_vmmem_ram_bytes ?? 0) > 0;

  const handleDockerAction = async (id: string, action: DockerAction) => {
    setBusyKey(`docker:${id}:${action}`);
    try {
      await api.dockerAction(id, action);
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
    setIncludeWslShutdown(wslActive);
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

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Top Toolbar */}
      <div className="flex items-center justify-between border-b border-[#30363d] bg-[#161b22]/60 px-4 py-2">
        <div className="flex items-center gap-2 text-xs text-[#8b949e]">
          <span>
            Docker, WSL2, and local Dev Windows Services (UAC elevation only for
            services)
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void refreshInfra()}
            disabled={refreshing}
            className="flex items-center gap-1.5 rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1 text-xs text-[#e6edf3] hover:border-[#58a6ff]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={openStopStackModal}
            disabled={!infra}
            className="flex items-center gap-1.5 rounded border border-[#f85149]/50 bg-[#f85149]/15 px-3 py-1 text-xs font-medium text-[#f85149] hover:bg-[#f85149]/25 disabled:opacity-40"
          >
            <Power className="h-3.5 w-3.5" />
            Stop Dev Stack
          </button>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 space-y-4 overflow-auto p-4">
        {/* Stop Dev Stack Report Banner */}
        {stackReport && (
          <div className="rounded-lg border border-[#30363d] bg-[#161b22] p-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-[#e6edf3]">Stop Dev Stack Report</h3>
              <button
                type="button"
                onClick={() => setStackReport(null)}
                className="rounded p-0.5 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
                aria-label="Dismiss report"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-2.5 grid gap-2 sm:grid-cols-3">
              <div className="rounded border border-[#30363d] bg-[#0d1117] p-2.5">
                <div className="font-medium text-[#58a6ff]">Docker Containers</div>
                <div className="mt-1 flex items-center gap-1 text-[#3fb950]">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Stopped: {stackReport.docker_stopped.length}
                </div>
                {stackReport.docker_failed.map((f) => (
                  <div
                    key={f.target}
                    className="mt-1 flex items-start gap-1 text-[#f85149]"
                  >
                    <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      {f.target}: {f.message} ({f.code})
                    </span>
                  </div>
                ))}
              </div>

              <div className="rounded border border-[#30363d] bg-[#0d1117] p-2.5">
                <div className="font-medium text-[#a371f7]">Windows Services</div>
                <div className="mt-1 flex items-center gap-1 text-[#3fb950]">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Stopped: {stackReport.services_stopped.length}
                </div>
                {stackReport.services_failed.map((f) => (
                  <div
                    key={f.target}
                    className="mt-1 flex items-start gap-1 text-[#f85149]"
                  >
                    <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      {f.target}: {f.message} ({f.code})
                    </span>
                  </div>
                ))}
              </div>

              <div className="rounded border border-[#30363d] bg-[#0d1117] p-2.5">
                <div className="font-medium text-[#d29922]">WSL2 Shutdown</div>
                {stackReport.wsl_error ? (
                  <div className="mt-1 flex items-start gap-1 text-[#f85149]">
                    <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      {stackReport.wsl_error.message} ({stackReport.wsl_error.code})
                    </span>
                  </div>
                ) : (
                  <div className="mt-1 flex items-center gap-1 text-[#3fb950]">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {stackReport.wsl_stopped ? "WSL2 shut down" : "Skipped"}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Section 1: Docker Containers */}
        <section className="overflow-hidden rounded-lg border border-[#30363d] bg-[#161b22]">
          <div className="flex items-center justify-between border-b border-[#30363d] px-4 py-2.5">
            <div className="flex items-center gap-2">
              <Container className="h-4 w-4 text-[#58a6ff]" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#e6edf3]">
                Docker Containers
              </h3>
              <span className="rounded bg-[#21262d] px-1.5 py-0.5 font-mono text-[10px] text-[#8b949e]">
                {infra?.containers.length ?? 0}
              </span>
            </div>
            {infra && !infra.docker_available && (
              <span className="rounded border border-[#d29922]/40 bg-[#d29922]/10 px-2 py-0.5 text-[11px] text-[#d29922]">
                Docker Engine unavailable
              </span>
            )}
          </div>

          {!infra ? (
            <div className="px-4 py-6 text-center text-xs text-[#8b949e]">
              Loading Docker containers...
            </div>
          ) : !infra.docker_available ? (
            <div className="px-4 py-6 text-center text-xs text-[#8b949e]">
              Docker Desktop / local Docker Engine is not running or unreachable via
              named pipe.
            </div>
          ) : infra.containers.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-[#8b949e]">
              No Docker containers found.
            </div>
          ) : (
            <div className="divide-y divide-[#30363d]/50">
              {infra.containers.map((c) => {
                const isRunning = c.state === "running";
                const isBusy = busyKey?.startsWith(`docker:${c.id}:`) ?? false;
                return (
                  <div
                    key={c.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs hover:bg-[#21262d]/40"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-[#e6edf3]">{c.name}</span>
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] ${
                            isRunning
                              ? "border-[#3fb950]/40 bg-[#3fb950]/10 text-[#3fb950]"
                              : "border-[#30363d] bg-[#21262d] text-[#8b949e]"
                          }`}
                        >
                          {c.state}
                        </span>
                        <span className="truncate font-mono text-[11px] text-[#8b949e]">
                          {c.image}
                        </span>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[#8b949e]">
                        <span>{c.status_text}</span>
                        {c.ports.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {c.ports.map((p, idx) => (
                              <span
                                key={`${p.protocol}:${p.host_port}:${p.container_port}:${idx}`}
                                className="rounded bg-[#21262d] px-1 py-0.5 font-mono text-[10px] text-[#58a6ff]"
                              >
                                {p.host_port}→{p.container_port}/{p.protocol}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {!isRunning && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDockerAction(c.id, "start")}
                          className="flex items-center gap-1 rounded border border-[#3fb950]/40 bg-[#3fb950]/10 px-2 py-1 text-[11px] text-[#3fb950] hover:bg-[#3fb950]/20 disabled:opacity-40"
                        >
                          <Play className="h-3 w-3" />
                          Start
                        </button>
                      )}
                      {isRunning && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDockerAction(c.id, "stop")}
                          className="flex items-center gap-1 rounded border border-[#f85149]/40 bg-[#f85149]/10 px-2 py-1 text-[11px] text-[#f85149] hover:bg-[#f85149]/20 disabled:opacity-40"
                        >
                          <Square className="h-3 w-3" />
                          Stop
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleDockerAction(c.id, "restart")}
                        className="flex items-center gap-1 rounded border border-[#30363d] bg-[#0d1117] px-2 py-1 text-[11px] text-[#e6edf3] hover:border-[#58a6ff] disabled:opacity-40"
                      >
                        <RotateCw className="h-3 w-3" />
                        Restart
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Section 2: WSL2 */}
        <section className="overflow-hidden rounded-lg border border-[#30363d] bg-[#161b22]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#30363d] px-4 py-2.5">
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-[#d29922]" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#e6edf3]">
                WSL2 Distributions
              </h3>
              <span className="rounded border border-[#30363d] bg-[#0d1117] px-2 py-0.5 font-mono text-[11px] text-[#8b949e]">
                Shared WSL2/Docker VM RAM:{" "}
                <strong className="text-[#e6edf3]">
                  {formatBytes(infra?.wsl_vmmem_ram_bytes ?? 0)}
                </strong>
              </span>
            </div>

            {infra?.wsl_available && (
              <button
                type="button"
                disabled={busyKey === "wsl:shutdown"}
                onClick={() => {
                  if (dockerRunning) {
                    setWslConfirmOpen(true);
                  } else {
                    void executeWslShutdown();
                  }
                }}
                className="flex items-center gap-1 rounded border border-[#d29922]/40 bg-[#d29922]/10 px-2.5 py-1 text-[11px] font-medium text-[#d29922] hover:bg-[#d29922]/20 disabled:opacity-40"
              >
                <Power className="h-3 w-3" />
                Shutdown WSL2
              </button>
            )}
          </div>

          {!infra ? (
            <div className="px-4 py-6 text-center text-xs text-[#8b949e]">
              Loading WSL2 status...
            </div>
          ) : !infra.wsl_available ? (
            <div className="px-4 py-6 text-center text-xs text-[#8b949e]">
              WSL2 is not installed or unavailable on this machine.
            </div>
          ) : infra.wsl_distros.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-[#8b949e]">
              No WSL2 distributions registered.
            </div>
          ) : (
            <div className="divide-y divide-[#30363d]/50">
              {infra.wsl_distros.map((d) => {
                const isRunning = d.state === "running";
                const isBusy = busyKey === `wsl:terminate:${d.name}`;
                return (
                  <div
                    key={d.name}
                    className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs hover:bg-[#21262d]/40"
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-[#e6edf3]">{d.name}</span>
                      {d.is_default && (
                        <span className="rounded bg-[#21262d] px-1.5 py-0.5 text-[10px] text-[#8b949e]">
                          default
                        </span>
                      )}
                      <span className="font-mono text-[11px] text-[#8b949e]">
                        WSL {d.version}
                      </span>
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[10px] ${
                          isRunning
                            ? "border-[#3fb950]/40 bg-[#3fb950]/10 text-[#3fb950]"
                            : "border-[#30363d] bg-[#21262d] text-[#8b949e]"
                        }`}
                      >
                        {d.state}
                      </span>
                    </div>

                    <button
                      type="button"
                      disabled={!isRunning || isBusy}
                      onClick={() => void handleWslTerminate(d.name)}
                      className="flex items-center gap-1 rounded border border-[#f85149]/40 bg-[#f85149]/10 px-2 py-1 text-[11px] text-[#f85149] hover:bg-[#f85149]/20 disabled:cursor-not-allowed disabled:opacity-35"
                    >
                      <Square className="h-3 w-3" />
                      Terminate
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Section 3: Dev Windows Services */}
        <section className="overflow-hidden rounded-lg border border-[#30363d] bg-[#161b22]">
          <div className="flex items-center justify-between border-b border-[#30363d] px-4 py-2.5">
            <div className="flex items-center gap-2">
              <Server className="h-4 w-4 text-[#a371f7]" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#e6edf3]">
                Dev Windows Services
              </h3>
              <span className="rounded bg-[#21262d] px-1.5 py-0.5 font-mono text-[10px] text-[#8b949e]">
                {infra?.services.length ?? 0}
              </span>
            </div>
            <span className="text-[11px] text-[#8b949e]">
              May prompt UAC via short-lived elevated helper
            </span>
          </div>

          {!infra ? (
            <div className="px-4 py-6 text-center text-xs text-[#8b949e]">
              Loading Windows services...
            </div>
          ) : infra.services.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-[#8b949e]">
              No matching local database/Docker Windows services installed.
            </div>
          ) : (
            <div className="divide-y divide-[#30363d]/50">
              {infra.services.map((svc) => {
                const isRunning = svc.status === "running";
                const isBusy = busyKey?.startsWith(`svc:${svc.name}:`) ?? false;
                return (
                  <div
                    key={svc.name}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs hover:bg-[#21262d]/40"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-[#e6edf3]">
                          {svc.display_name}
                        </span>
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] ${
                            isRunning
                              ? "border-[#3fb950]/40 bg-[#3fb950]/10 text-[#3fb950]"
                              : "border-[#30363d] bg-[#21262d] text-[#8b949e]"
                          }`}
                        >
                          {svc.status}
                        </span>
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-[#8b949e]">
                        {svc.name} · start: {svc.start_type}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {!isRunning && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleServiceAction(svc.name, "start")}
                          className="flex items-center gap-1 rounded border border-[#3fb950]/40 bg-[#3fb950]/10 px-2 py-1 text-[11px] text-[#3fb950] hover:bg-[#3fb950]/20 disabled:opacity-40"
                        >
                          <Play className="h-3 w-3" />
                          Start
                        </button>
                      )}
                      {isRunning && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleServiceAction(svc.name, "stop")}
                          className="flex items-center gap-1 rounded border border-[#f85149]/40 bg-[#f85149]/10 px-2 py-1 text-[11px] text-[#f85149] hover:bg-[#f85149]/20 disabled:opacity-40"
                        >
                          <Square className="h-3 w-3" />
                          Stop
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleServiceAction(svc.name, "restart")}
                        className="flex items-center gap-1 rounded border border-[#30363d] bg-[#0d1117] px-2 py-1 text-[11px] text-[#e6edf3] hover:border-[#58a6ff] disabled:opacity-40"
                      >
                        <RotateCw className="h-3 w-3" />
                        Restart
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* WSL Shutdown Warning Modal (when Docker Desktop is running) */}
      {wslConfirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setWslConfirmOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-lg border border-[#30363d] bg-[#161b22] p-5 text-xs shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-2.5 text-[#d29922]">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
              <div>
                <h3 className="text-sm font-semibold text-[#e6edf3]">
                  Shutdown WSL2 while Docker Desktop is running?
                </h3>
                <p className="mt-1.5 text-[#8b949e]">
                  BareTask will gracefully close Docker Desktop first (so it does not
                  hang) and then run <code className="text-[#e6edf3]">wsl --shutdown</code>,
                  stopping all running containers and WSL2 distros.
                </p>
              </div>
            </div>

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setWslConfirmOpen(false)}
                className="rounded border border-[#30363d] bg-[#0d1117] px-3 py-1.5 text-xs text-[#e6edf3] hover:bg-[#21262d]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void executeWslShutdown()}
                className="rounded bg-[#d29922] px-3 py-1.5 text-xs font-medium text-[#0d1117] hover:bg-[#e3b341]"
              >
                Shutdown WSL2 Anyway
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Stop Dev Stack Confirmation Modal */}
      {stackModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => !stoppingStack && setStackModalOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-lg border border-[#30363d] bg-[#161b22] p-5 text-xs shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#e6edf3]">
                Confirm Stop Dev Stack
              </h3>
              <button
                type="button"
                disabled={stoppingStack}
                onClick={() => setStackModalOpen(false)}
                className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="mt-1 text-[#8b949e]">
              Steps execute in order: (1) Docker containers → (2) Selected Windows
              services (single UAC prompt) → (3) WSL2 shutdown.
            </p>

            <div className="mt-4 max-h-72 space-y-3 overflow-auto">
              {/* Docker checkboxes */}
              <div>
                <div className="mb-1 font-medium text-[#58a6ff]">
                  1. Running Docker Containers ({runningContainers.length})
                </div>
                {runningContainers.length === 0 ? (
                  <div className="text-[#6e7681]">None running</div>
                ) : (
                  <div className="space-y-1">
                    {runningContainers.map((c) => (
                      <label
                        key={c.id}
                        className="flex cursor-pointer items-center gap-2 rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1.5"
                      >
                        <input
                          type="checkbox"
                          checked={selectedContainers.has(c.id)}
                          onChange={() => toggleSetItem(setSelectedContainers, c.id)}
                        />
                        <span className="font-medium text-[#e6edf3]">{c.name}</span>
                        <span className="truncate font-mono text-[11px] text-[#8b949e]">
                          {c.image}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              {/* Services checkboxes */}
              <div>
                <div className="mb-1 font-medium text-[#a371f7]">
                  2. Running Dev Windows Services ({runningServices.length})
                </div>
                {runningServices.length === 0 ? (
                  <div className="text-[#6e7681]">None running</div>
                ) : (
                  <div className="space-y-1">
                    {runningServices.map((s) => (
                      <label
                        key={s.name}
                        className="flex cursor-pointer items-center gap-2 rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1.5"
                      >
                        <input
                          type="checkbox"
                          checked={selectedServices.has(s.name)}
                          onChange={() => toggleSetItem(setSelectedServices, s.name)}
                        />
                        <span className="font-medium text-[#e6edf3]">
                          {s.display_name}
                        </span>
                        <span className="font-mono text-[11px] text-[#8b949e]">
                          ({s.name})
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              {/* WSL2 checkbox */}
              <div>
                <div className="mb-1 font-medium text-[#d29922]">3. WSL2 VM</div>
                <label className="flex cursor-pointer items-center gap-2 rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1.5">
                  <input
                    type="checkbox"
                    checked={includeWslShutdown}
                    disabled={!infra?.wsl_available}
                    onChange={(e) => setIncludeWslShutdown(e.target.checked)}
                  />
                  <span className="text-[#e6edf3]">
                    Run <code>wsl --shutdown</code>
                  </span>
                </label>
                {includeWslShutdown && dockerRunning && (
                  <div className="mt-1.5 flex items-start gap-1.5 rounded border border-[#d29922]/40 bg-[#d29922]/10 p-2 text-[11px] text-[#d29922]">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      Docker Desktop is active. BareTask will gracefully close Docker
                      Desktop before running <code>wsl --shutdown</code> so it does
                      not hang.
                    </span>
                  </div>
                )}
              </div>
            </div>

            <div className="mt-4 flex justify-end gap-2 border-t border-[#30363d] pt-3">
              <button
                type="button"
                disabled={stoppingStack}
                onClick={() => setStackModalOpen(false)}
                className="rounded border border-[#30363d] bg-[#0d1117] px-3 py-1.5 text-xs text-[#e6edf3] hover:bg-[#21262d]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  stoppingStack ||
                  (selectedContainers.size === 0 &&
                    selectedServices.size === 0 &&
                    !includeWslShutdown)
                }
                onClick={() => void handleConfirmStopStack()}
                className="flex items-center gap-1.5 rounded bg-[#da3633] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#f85149] disabled:opacity-40"
              >
                <Power className="h-3.5 w-3.5" />
                {stoppingStack ? "Stopping..." : "Stop Selected"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
