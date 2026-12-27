import { useEffect, useState } from "react";
import { formatPercent } from "@/lib/format";
import { useAppStore } from "@/store/useAppStore";
import type { ActiveView } from "@/types/ipc";

const VIEW_TITLES: Record<ActiveView, string> = {
  processes: "Processes",
  ports: "Ports & Locks",
  infrastructure: "Infrastructure",
};

interface HeaderStripProps {
  onSelectView: (view: ActiveView) => void;
}

function SteppedCpuMeter({ values }: { values: number[] }) {
  const bars = values.slice(-26);
  const h = 22;
  const barW = 2;
  const gap = 1;
  const padded =
    bars.length < 26
      ? [...Array<number>(26 - bars.length).fill(0), ...bars]
      : bars;

  return (
    <svg width={76} height={22} viewBox="0 0 76 22" aria-hidden="true">
      {padded.map((v, i) => {
        const pct = Math.max(0, Math.min(100, v));
        const bh = pct <= 0 ? 2 : Math.max(2, Math.round((pct / 100) * (h - 2)));
        const x = i * (barW + gap);
        const y = h - bh;
        const isLast = i === padded.length - 1 && bars.length > 0;
        const fill =
          pct <= 0
            ? "#25272E"
            : isLast
              ? "#EB622B"
              : v >= 35
                ? "#B84B20"
                : "#3E424D";
        return <rect key={i} x={x} y={y} width={barW} height={bh} fill={fill} />;
      })}
    </svg>
  );
}

export function HeaderStrip({ onSelectView }: HeaderStripProps) {
  const system = useAppStore((s) => s.system);
  const config = useAppStore((s) => s.config);
  const activeView = useAppStore((s) => s.activeView);
  const setQuickBarOpen = useAppStore((s) => s.setQuickBarOpen);

  const [tickPulse, setTickPulse] = useState(false);

  const timestampMs = system?.timestamp_ms ?? 0;
  useEffect(() => {
    if (!timestampMs) return;
    setTickPulse(true);
    const id = window.setTimeout(() => setTickPulse(false), 240);
    return () => window.clearTimeout(id);
  }, [timestampMs]);

  const cpuPct = system?.cpu_total_pct ?? 0;
  const cpuHistory = system?.history.map((h) => h.cpu_pct) ?? [];

  const ramUsedGb = (system?.ram_used_bytes ?? 0) / 1024 ** 3;
  const ramTotalGb = (system?.ram_total_bytes ?? 0) / 1024 ** 3;
  const ramRatio =
    system && system.ram_total_bytes > 0
      ? Math.min(100, (system.ram_used_bytes / system.ram_total_bytes) * 100)
      : 0;

  const diskReadMb = (system?.disk_read_bps ?? 0) / 1024 ** 2;
  const diskWriteMb = (system?.disk_write_bps ?? 0) / 1024 ** 2;

  const pollMs = config?.poll_interval_ms ?? 1500;
  const pollLabel = `${(pollMs / 1000).toFixed(pollMs % 1000 === 0 ? 0 : 1)}s`;

  const dockerCount = system?.docker_running_count;
  const dockerActive = dockerCount !== null && dockerCount !== undefined && dockerCount > 0;

  const wslRunning = system?.wsl_vm_running ?? false;
  const wslGb = (system?.wsl_vmmem_ram_bytes ?? 0) / 1024 ** 3;

  return (
    <header className="topbar">
      <div className="topbar-left">
        <div className="topbar-cell brand-cell">
          <span className="brand-name">BareTask</span>
          <span className="brand-sep">·</span>
          <h1 className="view-title">{VIEW_TITLES[activeView]}</h1>
        </div>

        <div className="topbar-cell cadence-cell" title={`Poll interval: ${pollMs} ms`}>
          <span className={`cadence-bars ${tickPulse ? "tick" : ""}`} aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <span className="tabular">{pollLabel}</span>
        </div>

        <div className="topbar-cell tele-hide-sm">
          <div className="tele-stack">
            <span className="tele-k">CPU</span>
            <span className="tele-v accent tabular">{formatPercent(cpuPct)}</span>
          </div>
          <SteppedCpuMeter values={cpuHistory} />
        </div>

        <div className="topbar-cell tele-hide-sm">
          <div className="tele-stack">
            <span className="tele-k">Memory</span>
            <span className="tele-v tabular">
              {ramUsedGb.toFixed(1)}{" "}
              <span className="tele-sub">/ {ramTotalGb > 0 ? ramTotalGb.toFixed(0) : "—"} GB</span>
            </span>
          </div>
          <div className="razor-scale" aria-hidden="true">
            <div className="razor-track">
              <div className="razor-fill" style={{ width: `${ramRatio.toFixed(0)}%` }} />
            </div>
            <div className="razor-ticks">
              <i />
              <i />
              <i />
              <i />
              <i />
            </div>
          </div>
        </div>

        <div className="topbar-cell disk-cell tele-hide-sm">
          <div className="tele-stack">
            <span className="tele-k">Disk I/O</span>
            <span className="tele-v tabular">
              {diskReadMb.toFixed(1)} <span className="tele-sub">/</span>{" "}
              {diskWriteMb.toFixed(1)} <span className="tele-sub">MB/s</span>
            </span>
          </div>
        </div>
      </div>

      <div className="topbar-right">
        <button
          type="button"
          className={`topbar-action ${dockerActive ? "is-active" : ""}`}
          onClick={() => onSelectView("infrastructure")}
          title="Open Infrastructure"
        >
          <span className="act-k">Docker</span>
          <span className="act-v tabular">
            {dockerCount === null || dockerCount === undefined ? "Off" : String(dockerCount)}
          </span>
        </button>

        <button
          type="button"
          className={`topbar-action ${wslRunning ? "is-warn" : ""}`}
          onClick={() => onSelectView("infrastructure")}
          title="Open Infrastructure"
        >
          <span className="act-k">WSL2</span>
          <span className="act-v tabular">
            {wslRunning ? `${wslGb.toFixed(1)} GB` : "Off"}
          </span>
        </button>

        <button
          type="button"
          className="topbar-action topbar-cmd"
          onClick={() => setQuickBarOpen(true)}
        >
          <span>Search</span>
          <kbd>Ctrl+K</kbd>
        </button>
      </div>
    </header>
  );
}
