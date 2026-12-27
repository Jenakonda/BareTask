import {
  Activity,
  Container,
  HardDrive,
  Search,
  Settings,
  Terminal,
} from "lucide-react";
import { formatBytes, formatBytesPerSec, formatPercent } from "@/lib/format";
import { useAppStore } from "@/store/useAppStore";

interface SparklineProps {
  values: number[];
  stroke: string;
  fill: string;
  maxPoints?: number;
}

function Sparkline({ values, stroke, fill, maxPoints = 60 }: SparklineProps) {
  const width = 76;
  const height = 22;
  const clamped = values.slice(-maxPoints);

  if (clamped.length < 2) {
    return (
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        className="shrink-0 overflow-visible"
        aria-hidden="true"
      >
        <line
          x1={0}
          y1={height - 2}
          x2={width}
          y2={height - 2}
          stroke={stroke}
          strokeOpacity={0.35}
          strokeWidth={1.2}
        />
      </svg>
    );
  }

  const step = width / (maxPoints - 1);
  const startOffset = (maxPoints - clamped.length) * step;
  const points = clamped.map((val, idx) => {
    const x = startOffset + idx * step;
    const pct = Math.max(0, Math.min(100, Number.isFinite(val) ? val : 0));
    const y = height - 2 - (pct / 100) * (height - 4);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const polylinePoints = points.join(" ");
  const firstX = startOffset.toFixed(1);
  const lastX = (startOffset + (clamped.length - 1) * step).toFixed(1);
  const areaPoints = `${firstX},${height} ${polylinePoints} ${lastX},${height}`;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="shrink-0"
      aria-hidden="true"
    >
      <polygon points={areaPoints} fill={fill} />
      <polyline
        fill="none"
        stroke={stroke}
        strokeWidth={1.5}
        strokeLinejoin="round"
        strokeLinecap="round"
        points={polylinePoints}
      />
    </svg>
  );
}

export function HeaderStrip() {
  const system = useAppStore((s) => s.system);
  const setQuickBarOpen = useAppStore((s) => s.setQuickBarOpen);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);

  const cpuHistory = system?.history.map((pt) => pt.cpu_pct) ?? [];
  const ramHistory = system?.history.map((pt) => pt.ram_pct) ?? [];

  const cpuPct = system?.cpu_total_pct ?? 0;
  const ramUsed = system?.ram_used_bytes ?? 0;
  const ramTotal = system?.ram_total_bytes ?? 0;
  const ramPct = ramTotal > 0 ? (ramUsed / ramTotal) * 100 : 0;

  return (
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#30363d] bg-[#161b22] px-4 py-2">
      <div className="flex items-center gap-4">
        <div className="flex items-center gap-2 pr-1">
          <Activity className="h-4 w-4 text-[#58a6ff]" />
          <span className="text-sm font-semibold tracking-tight text-[#e6edf3]">
            BareTask
          </span>
        </div>

        <div className="flex items-center gap-2 rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1">
          <div className="flex flex-col">
            <span className="text-[10px] uppercase tracking-wider text-[#8b949e]">
              CPU
            </span>
            <span className="tabular-nums text-xs font-semibold text-[#58a6ff]">
              {formatPercent(cpuPct)}
            </span>
          </div>
          <Sparkline
            values={cpuHistory}
            stroke="#58a6ff"
            fill="rgba(88, 166, 255, 0.14)"
          />
        </div>

        <div className="flex items-center gap-2 rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1">
          <div className="flex flex-col">
            <span className="text-[10px] uppercase tracking-wider text-[#8b949e]">
              RAM ({formatPercent(ramPct)})
            </span>
            <span className="tabular-nums text-xs font-semibold text-[#3fb950]">
              {formatBytes(ramUsed)} / {formatBytes(ramTotal)}
            </span>
          </div>
          <Sparkline
            values={ramHistory}
            stroke="#3fb950"
            fill="rgba(63, 185, 80, 0.14)"
          />
        </div>

        <div className="hidden items-center gap-2 rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1 lg:flex">
          <HardDrive className="h-3.5 w-3.5 text-[#8b949e]" />
          <div className="flex flex-col">
            <span className="text-[10px] uppercase tracking-wider text-[#8b949e]">
              Disk R / W
            </span>
            <span className="tabular-nums text-xs text-[#e6edf3]">
              {formatBytesPerSec(system?.disk_read_bps ?? 0)} /{" "}
              {formatBytesPerSec(system?.disk_write_bps ?? 0)}
            </span>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <div
          className={`flex items-center gap-1.5 rounded border px-2 py-1 text-xs ${
            system?.docker_running_count !== null &&
            system?.docker_running_count !== undefined
              ? "border-[#58a6ff]/40 bg-[#58a6ff]/10 text-[#58a6ff]"
              : "border-[#30363d] bg-[#0d1117] text-[#8b949e]"
          }`}
          title="Docker Engine status"
        >
          <Container className="h-3.5 w-3.5" />
          <span className="tabular-nums">
            {system?.docker_running_count === null ||
            system?.docker_running_count === undefined
              ? "Docker: Off"
              : `Docker: ${system.docker_running_count}`}
          </span>
        </div>

        <div
          className={`flex items-center gap-1.5 rounded border px-2 py-1 text-xs ${
            system?.wsl_vm_running
              ? "border-[#d29922]/40 bg-[#d29922]/10 text-[#d29922]"
              : "border-[#30363d] bg-[#0d1117] text-[#8b949e]"
          }`}
          title="Shared WSL2 / Docker Desktop VM memory (vmmemWSL / Vmmem)"
        >
          <Terminal className="h-3.5 w-3.5" />
          <span className="tabular-nums">
            {system?.wsl_vm_running
              ? `WSL2/Docker VM: ${formatBytes(system.wsl_vmmem_ram_bytes)}`
              : "WSL2/Docker VM: Off"}
          </span>
        </div>

        <button
          type="button"
          onClick={() => setQuickBarOpen(true)}
          className="flex items-center gap-1.5 rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1 text-xs text-[#e6edf3] transition-colors hover:border-[#58a6ff] hover:bg-[#21262d]"
          title="Open Quick Command Palette (Ctrl+K)"
        >
          <Search className="h-3.5 w-3.5 text-[#8b949e]" />
          <span className="hidden sm:inline">Search</span>
          <kbd className="rounded bg-[#21262d] px-1 py-0.5 font-mono text-[10px] text-[#8b949e]">
            Ctrl+K
          </kbd>
        </button>

        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          className="flex items-center justify-center rounded border border-[#30363d] bg-[#0d1117] p-1.5 text-[#8b949e] transition-colors hover:border-[#58a6ff] hover:text-[#e6edf3]"
          title="Settings"
          aria-label="Open Settings"
        >
          <Settings className="h-3.5 w-3.5" />
        </button>
      </div>
    </header>
  );
}
