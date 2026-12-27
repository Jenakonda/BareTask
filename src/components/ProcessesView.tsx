import { useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  GitBranch,
  Lock,
  Search,
  Shield,
  Skull,
  X,
} from "lucide-react";
import { formatBytes, formatBytesPerSec, formatPercent } from "@/lib/format";
import {
  flattenGroupedRows,
  groupAndSortProcesses,
  type ProcessSortKey,
  type SortDirection,
} from "@/lib/processGrouping";
import { api, formatError } from "@/lib/tauri";
import { useAppStore } from "@/store/useAppStore";
import type { ProcessCategory, ProcessSummary } from "@/types/ipc";

type CategoryFilter = "all" | ProcessCategory;

const CATEGORY_OPTIONS: { id: CategoryFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "dev_runtimes", label: "Dev Runtimes" },
  { id: "databases", label: "Databases" },
  { id: "docker_wsl", label: "Docker & WSL" },
  { id: "browsers", label: "Browsers" },
  { id: "apps", label: "Apps" },
  { id: "system", label: "System" },
];

const CATEGORY_BADGE: Record<ProcessCategory, { label: string; className: string }> = {
  dev_runtimes: {
    label: "dev",
    className: "border-[#58a6ff]/40 bg-[#58a6ff]/10 text-[#58a6ff]",
  },
  databases: {
    label: "db",
    className: "border-[#a371f7]/40 bg-[#a371f7]/10 text-[#a371f7]",
  },
  docker_wsl: {
    label: "infra",
    className: "border-[#d29922]/40 bg-[#d29922]/10 text-[#d29922]",
  },
  browsers: {
    label: "browser",
    className: "border-[#3fb950]/40 bg-[#3fb950]/10 text-[#3fb950]",
  },
  apps: {
    label: "app",
    className: "border-[#30363d] bg-[#21262d] text-[#8b949e]",
  },
  system: {
    label: "system",
    className: "border-[#30363d] bg-[#161b22] text-[#6e7681]",
  },
};

export function ProcessesView() {
  const system = useAppStore((s) => s.system);
  const activeView = useAppStore((s) => s.activeView);
  const hideSystem = useAppStore((s) => s.hideSystem);
  const listeningOnly = useAppStore((s) => s.listeningOnly);
  const selectedProcess = useAppStore((s) => s.selectedProcess);
  const applyInitialState = useAppStore((s) => s.applyInitialState);
  const setSelectedProcess = useAppStore((s) => s.setSelectedProcess);
  const setErrorBanner = useAppStore((s) => s.setErrorBanner);

  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
  const [searchText, setSearchText] = useState("");
  const [sortKey, setSortKey] = useState<ProcessSortKey>("ram");
  const [sortDir, setSortDir] = useState<SortDirection>("desc");
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());
  const [busyPids, setBusyPids] = useState<Set<number>>(() => new Set());

  const scrollParentRef = useRef<HTMLDivElement>(null);

  const processes = system?.processes ?? [];
  const hiddenCount = system?.hidden_system_count ?? 0;

  const filteredProcesses = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return processes.filter((p) => {
      if (categoryFilter !== "all" && p.category !== categoryFilter) {
        return false;
      }
      if (!q) return true;
      return (
        p.display_label.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
        String(p.pid).includes(q) ||
        p.ports.some((port) => String(port).includes(q))
      );
    });
  }, [processes, categoryFilter, searchText]);

  const flatRows = useMemo(() => {
    const grouped = groupAndSortProcesses(filteredProcesses, sortKey, sortDir);
    return flattenGroupedRows(grouped, expandedGroups);
  }, [filteredProcesses, sortKey, sortDir, expandedGroups]);

  const virtualizer = useVirtualizer({
    count: flatRows.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => 36,
    overscan: 12,
  });

  const handleSort = (key: ProcessSortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === "desc" ? "asc" : "desc"));
    } else {
      setSortKey(key);
      setSortDir(key === "name" || key === "pid" ? "asc" : "desc");
    }
  };

  const handleToggleHideSystem = async () => {
    const nextHide = !hideSystem;
    try {
      const updated = await api.setUiFilters(activeView, nextHide, listeningOnly);
      applyInitialState(updated);
    } catch (err) {
      setErrorBanner(formatError(err));
    }
  };

  const toggleGroup = (groupKey: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) {
        next.delete(groupKey);
      } else {
        next.add(groupKey);
      }
      return next;
    });
  };

  const runKillAction = async (proc: ProcessSummary, tree: boolean) => {
    if (proc.is_protected) return;
    setBusyPids((prev) => new Set(prev).add(proc.pid));
    try {
      if (tree) {
        const report = await api.killProcessTree(proc.pid, proc.start_time);
        if (report.failed.length > 0) {
          const summary = report.failed
            .map((f) => `PID ${f.pid}: ${f.message} (${f.code})`)
            .join("; ");
          setErrorBanner(
            `Kill Tree partial failure (${report.killed_pids.length} killed, ${report.failed.length} failed): ${summary}`,
          );
        }
      } else {
        await api.killProcess(proc.pid, proc.start_time);
      }
    } catch (err) {
      setErrorBanner(formatError(err));
    } finally {
      setBusyPids((prev) => {
        const next = new Set(prev);
        next.delete(proc.pid);
        return next;
      });
    }
  };

  const renderSortIcon = (key: ProcessSortKey) => {
    if (sortKey !== key) return null;
    return sortDir === "asc" ? (
      <ArrowUp className="h-3 w-3" />
    ) : (
      <ArrowDown className="h-3 w-3" />
    );
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#30363d] bg-[#161b22]/60 px-4 py-2">
        <div className="flex flex-wrap items-center gap-1">
          {CATEGORY_OPTIONS.map((opt) => {
            const active = categoryFilter === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setCategoryFilter(opt.id)}
                className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                  active
                    ? "bg-[#58a6ff]/20 text-[#58a6ff]"
                    : "text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8b949e]" />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Filter name, PID, port..."
              className="w-48 rounded border border-[#30363d] bg-[#0d1117] py-1 pl-7 pr-6 text-xs text-[#e6edf3] placeholder-[#6e7681] focus:border-[#58a6ff] focus:outline-none"
            />
            {searchText && (
              <button
                type="button"
                onClick={() => setSearchText("")}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[#8b949e] hover:text-[#e6edf3]"
                aria-label="Clear filter"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => void handleToggleHideSystem()}
            className={`flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs font-medium transition-colors ${
              hideSystem
                ? "border-[#58a6ff]/40 bg-[#58a6ff]/10 text-[#58a6ff]"
                : "border-[#30363d] bg-[#0d1117] text-[#8b949e] hover:text-[#e6edf3]"
            }`}
            title="Toggle hiding Windows system processes"
          >
            {hideSystem ? (
              <EyeOff className="h-3.5 w-3.5" />
            ) : (
              <Eye className="h-3.5 w-3.5" />
            )}
            <span className="tabular-nums">Hide System ({hiddenCount})</span>
          </button>
        </div>
      </div>

      {/* Table Header */}
      <div className="grid grid-cols-[minmax(220px,1fr)_72px_78px_72px_88px_104px_110px_138px] items-center gap-2 border-b border-[#30363d] bg-[#161b22] px-4 py-1.5 text-[11px] font-medium uppercase tracking-wider text-[#8b949e]">
        <button
          type="button"
          onClick={() => handleSort("name")}
          className="flex items-center gap-1 text-left hover:text-[#e6edf3]"
        >
          Process / SmartLabel {renderSortIcon("name")}
        </button>
        <button
          type="button"
          onClick={() => handleSort("pid")}
          className="flex items-center justify-end gap-1 hover:text-[#e6edf3]"
        >
          PID {renderSortIcon("pid")}
        </button>
        <span>Category</span>
        <button
          type="button"
          onClick={() => handleSort("cpu")}
          className="flex items-center justify-end gap-1 hover:text-[#e6edf3]"
        >
          CPU {renderSortIcon("cpu")}
        </button>
        <button
          type="button"
          onClick={() => handleSort("ram")}
          className="flex items-center justify-end gap-1 hover:text-[#e6edf3]"
        >
          RAM {renderSortIcon("ram")}
        </button>
        <button
          type="button"
          onClick={() => handleSort("disk")}
          className="flex items-center justify-end gap-1 hover:text-[#e6edf3]"
        >
          Disk I/O {renderSortIcon("disk")}
        </button>
        <span>Ports</span>
        <span className="text-right">Actions</span>
      </div>

      {/* Virtualized Body */}
      <div ref={scrollParentRef} className="flex-1 overflow-auto">
        {flatRows.length === 0 ? (
          <div className="flex h-40 items-center justify-center text-xs text-[#8b949e]">
            {system ? "No matching processes." : "Waiting for system snapshot..."}
          </div>
        ) : (
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {virtualizer.getVirtualItems().map((vRow) => {
              const row = flatRows[vRow.index];
              if (row.kind === "group") {
                const { group } = row;
                const isExpanded = expandedGroups.has(group.groupKey);
                const badge = CATEGORY_BADGE[group.category];
                return (
                  <div
                    key={`group:${group.groupKey}`}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      height: `${vRow.size}px`,
                      transform: `translateY(${vRow.start}px)`,
                    }}
                    onClick={() => toggleGroup(group.groupKey)}
                    className="grid cursor-pointer grid-cols-[minmax(220px,1fr)_72px_78px_72px_88px_104px_110px_138px] items-center gap-2 border-b border-[#30363d]/60 bg-[#161b22]/40 px-4 text-xs hover:bg-[#21262d]/70"
                  >
                    <div className="flex min-w-0 items-center gap-1.5 font-medium text-[#e6edf3]">
                      {isExpanded ? (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#8b949e]" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#8b949e]" />
                      )}
                      <span className="truncate">{group.name}</span>
                      <span className="shrink-0 rounded bg-[#21262d] px-1.5 py-0.5 font-mono text-[10px] text-[#8b949e]">
                        {group.count}
                      </span>
                    </div>
                    <span className="tabular-nums text-right font-mono text-[#6e7681]">
                      —
                    </span>
                    <div>
                      <span
                        className={`inline-block rounded border px-1.5 py-0.5 text-[10px] ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                    </div>
                    <span className="tabular-nums text-right text-[#e6edf3]">
                      {formatPercent(group.cpu_pct)}
                    </span>
                    <span className="tabular-nums text-right text-[#e6edf3]">
                      {formatBytes(group.ram_bytes)}
                    </span>
                    <span className="tabular-nums text-right text-[#8b949e]">
                      {formatBytesPerSec(group.disk_read_bps + group.disk_write_bps)}
                    </span>
                    <div className="flex items-center gap-1 overflow-hidden">
                      {group.ports.slice(0, 3).map((port) => (
                        <span
                          key={port}
                          className="rounded bg-[#21262d] px-1 py-0.5 font-mono text-[10px] text-[#58a6ff]"
                        >
                          :{port}
                        </span>
                      ))}
                      {group.ports.length > 3 && (
                        <span className="text-[10px] text-[#8b949e]">
                          +{group.ports.length - 3}
                        </span>
                      )}
                    </div>
                    <div className="flex justify-end gap-1">
                      <button
                        type="button"
                        disabled
                        className="rounded border border-[#30363d]/50 px-1.5 py-0.5 text-[11px] text-[#484f58]"
                        title="Expand group to kill individual processes"
                      >
                        Kill
                      </button>
                      <button
                        type="button"
                        disabled
                        className="rounded border border-[#30363d]/50 px-1.5 py-0.5 text-[11px] text-[#484f58]"
                        title="Expand group to kill individual process trees"
                      >
                        Tree
                      </button>
                    </div>
                  </div>
                );
              }

              const { process: proc, isChild } = row;
              const isSelected =
                selectedProcess?.pid === proc.pid &&
                selectedProcess?.start_time === proc.start_time;
              const isBusy = busyPids.has(proc.pid);
              const badge = CATEGORY_BADGE[proc.category];

              return (
                <div
                  key={`proc:${proc.pid}:${proc.start_time}`}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: `${vRow.size}px`,
                    transform: `translateY(${vRow.start}px)`,
                  }}
                  onClick={() =>
                    setSelectedProcess({ pid: proc.pid, start_time: proc.start_time })
                  }
                  className={`grid cursor-pointer grid-cols-[minmax(220px,1fr)_72px_78px_72px_88px_104px_110px_138px] items-center gap-2 border-b border-[#30363d]/40 px-4 text-xs transition-colors ${
                    isSelected
                      ? "bg-[#58a6ff]/15"
                      : "hover:bg-[#21262d]/50"
                  }`}
                >
                  <div
                    className={`flex min-w-0 items-center gap-1.5 ${
                      isChild ? "pl-5" : ""
                    }`}
                  >
                    {proc.is_protected && (
                      <span title="Protected process">
                        <Shield className="h-3.5 w-3.5 shrink-0 text-[#d29922]" />
                      </span>
                    )}
                    {proc.access_limited && !proc.is_protected && (
                      <span title="Limited access (elevated process)">
                        <Lock className="h-3 w-3 shrink-0 text-[#8b949e]" />
                      </span>
                    )}
                    <span
                      className="truncate font-medium text-[#e6edf3]"
                      title={proc.display_label}
                    >
                      {proc.display_label}
                    </span>
                  </div>

                  <span className="tabular-nums text-right font-mono text-[#8b949e]">
                    {proc.pid}
                  </span>

                  <div>
                    <span
                      className={`inline-block rounded border px-1.5 py-0.5 text-[10px] ${badge.className}`}
                    >
                      {badge.label}
                    </span>
                  </div>

                  <span
                    className={`tabular-nums text-right ${
                      proc.cpu_pct >= 25 ? "font-semibold text-[#f85149]" : "text-[#e6edf3]"
                    }`}
                  >
                    {formatPercent(proc.cpu_pct)}
                  </span>

                  <span className="tabular-nums text-right text-[#e6edf3]">
                    {formatBytes(proc.ram_bytes)}
                  </span>

                  <span className="tabular-nums text-right text-[#8b949e]">
                    {formatBytesPerSec(proc.disk_read_bps + proc.disk_write_bps)}
                  </span>

                  <div className="flex items-center gap-1 overflow-hidden">
                    {proc.ports.slice(0, 3).map((port) => (
                      <span
                        key={port}
                        className="rounded bg-[#21262d] px-1 py-0.5 font-mono text-[10px] text-[#58a6ff]"
                      >
                        :{port}
                      </span>
                    ))}
                    {proc.ports.length > 3 && (
                      <span className="text-[10px] text-[#8b949e]">
                        +{proc.ports.length - 3}
                      </span>
                    )}
                  </div>

                  <div
                    className="flex justify-end gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      disabled={proc.is_protected || isBusy}
                      onClick={() => void runKillAction(proc, false)}
                      className="flex items-center gap-1 rounded border border-[#f85149]/40 bg-[#f85149]/10 px-1.5 py-0.5 text-[11px] text-[#f85149] transition-colors hover:bg-[#f85149]/20 disabled:cursor-not-allowed disabled:border-[#30363d]/50 disabled:bg-transparent disabled:text-[#484f58]"
                      title={
                        proc.is_protected
                          ? "Protected process cannot be killed"
                          : "Kill process"
                      }
                    >
                      <Skull className="h-3 w-3" />
                      Kill
                    </button>
                    <button
                      type="button"
                      disabled={proc.is_protected || isBusy}
                      onClick={() => void runKillAction(proc, true)}
                      className="flex items-center gap-1 rounded border border-[#d29922]/40 bg-[#d29922]/10 px-1.5 py-0.5 text-[11px] text-[#d29922] transition-colors hover:bg-[#d29922]/20 disabled:cursor-not-allowed disabled:border-[#30363d]/50 disabled:bg-transparent disabled:text-[#484f58]"
                      title={
                        proc.is_protected
                          ? "Protected process cannot be killed"
                          : "Kill process tree (top-down)"
                      }
                    >
                      <GitBranch className="h-3 w-3" />
                      Tree
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
