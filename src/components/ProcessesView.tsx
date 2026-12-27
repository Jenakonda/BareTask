import { useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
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

const CATEGORIES: { id: CategoryFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "dev_runtimes", label: "Dev" },
  { id: "databases", label: "Databases" },
  { id: "docker_wsl", label: "Infra" },
  { id: "browsers", label: "Browsers" },
  { id: "apps", label: "Apps" },
  { id: "system", label: "System" },
];

const CLASS_META: Record<ProcessCategory, { label: string; cls: string }> = {
  dev_runtimes: { label: "Dev", cls: "t-dev" },
  databases: { label: "Database", cls: "t-db" },
  docker_wsl: { label: "Infra", cls: "t-infra" },
  browsers: { label: "Browser", cls: "t-browser" },
  apps: { label: "App", cls: "t-app" },
  system: { label: "System", cls: "t-system" },
};

const ROW_HEIGHT = 40;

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

function LockFlag() {
  return (
    <svg
      className="flag-svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="square"
    >
      <title>Elevated process (limited access)</title>
      <rect x="5" y="11" width="14" height="9" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </svg>
  );
}

function renderProcessLabel(displayLabel: string) {
  const idx = displayLabel.indexOf(" · ");
  if (idx === -1) {
    return <span className="proc-text">{displayLabel}</span>;
  }
  const head = displayLabel.slice(0, idx + 3);
  const rest = displayLabel.slice(idx + 3);
  return (
    <span className="proc-text">
      <span className="proc-prefix">{head}</span>
      {rest}
    </span>
  );
}

export function ProcessesView() {
  const system = useAppStore((s) => s.system);
  const activeView = useAppStore((s) => s.activeView);
  const hideSystem = useAppStore((s) => s.hideSystem);
  const listeningOnly = useAppStore((s) => s.listeningOnly);
  const selectedProcess = useAppStore((s) => s.selectedProcess);
  const applyInitialState = useAppStore((s) => s.applyInitialState);
  const setHideSystem = useAppStore((s) => s.setHideSystem);
  const setSelectedProcess = useAppStore((s) => s.setSelectedProcess);
  const setErrorBanner = useAppStore((s) => s.setErrorBanner);
  const pushToast = useAppStore((s) => s.pushToast);

  const [category, setCategory] = useState<CategoryFilter>("all");
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<ProcessSortKey>("ram");
  const [sortDir, setSortDir] = useState<SortDirection>("desc");
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());
  const [busyPid, setBusyPid] = useState<number | null>(null);

  const scrollParentRef = useRef<HTMLDivElement>(null);

  const processes = system?.processes ?? [];
  const hiddenCount = system?.hidden_system_count ?? 0;

  const categoryCounts = useMemo(() => {
    const counts: Record<CategoryFilter, number> = {
      all: processes.length,
      dev_runtimes: 0,
      databases: 0,
      docker_wsl: 0,
      browsers: 0,
      apps: 0,
      system: 0,
    };
    for (const p of processes) {
      counts[p.category] += 1;
    }
    return counts;
  }, [processes]);

  const filteredProcesses = useMemo(() => {
    const q = search.trim().toLowerCase();
    return processes.filter((p) => {
      if (category !== "all" && p.category !== category) return false;
      if (!q) return true;
      return (
        p.display_label.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
        String(p.pid).includes(q) ||
        p.ports.some((pt) => String(pt).includes(q))
      );
    });
  }, [processes, category, search]);

  const flatRows = useMemo(() => {
    const grouped = groupAndSortProcesses(filteredProcesses, sortKey, sortDir);
    return flattenGroupedRows(grouped, expandedGroups);
  }, [filteredProcesses, sortKey, sortDir, expandedGroups]);

  const virtualizer = useVirtualizer({
    count: flatRows.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
  });

  const handleSort = (key: ProcessSortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === "desc" ? "asc" : "desc"));
    } else {
      setSortKey(key);
      setSortDir(key === "name" || key === "pid" ? "asc" : "desc");
    }
  };

  const toggleGroup = (groupKey: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  };

  const handleToggleHideSystem = async () => {
    const next = !hideSystem;
    setHideSystem(next);
    try {
      const updated = await api.setUiFilters(activeView, next, listeningOnly);
      applyInitialState(updated);
    } catch (err) {
      setErrorBanner(formatError(err));
    }
  };

  const handleKill = async (proc: ProcessSummary, tree: boolean) => {
    setBusyPid(proc.pid);
    try {
      if (tree) {
        const report = await api.killProcessTree(proc.pid, proc.start_time);
        if (report.failed.length > 0) {
          setErrorBanner(
            `Kill Tree partial failure (${report.killed_pids.length} killed, ${report.failed.length} failed): ${report.failed[0].message}`,
          );
        } else {
          pushToast(
            `Terminated tree for ${proc.display_label} (${report.killed_pids.length} processes)`,
            "live",
          );
        }
      } else {
        await api.killProcess(proc.pid, proc.start_time);
        pushToast(`Terminated ${proc.display_label} (PID ${proc.pid})`, "live");
      }
      if (selectedProcess?.pid === proc.pid) {
        setSelectedProcess(null);
      }
    } catch (err) {
      setErrorBanner(formatError(err));
    } finally {
      setBusyPid(null);
    }
  };

  const sortLabel = (key: ProcessSortKey, label: string) =>
    sortKey === key ? `${label} ${sortDir === "asc" ? "↑" : "↓"}` : label;

  return (
    <section className="view-panel" aria-label="Processes view">
      {/* Flush Sub-Bar */}
      <div className="subbar">
        <div className="tab-strip">
          {CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              className={`tab-item ${category === cat.id ? "active" : ""}`}
              onClick={() => setCategory(cat.id)}
            >
              {cat.label} <span className="tab-num">{categoryCounts[cat.id]}</span>
            </button>
          ))}
        </div>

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
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter processes, PID, port..."
              autoComplete="off"
            />
            {search && (
              <button
                type="button"
                className="flush-clear"
                onClick={() => setSearch("")}
                aria-label="Clear filter"
              >
                ×
              </button>
            )}
          </div>

          <button
            type="button"
            className={`rocker-btn ${hideSystem ? "active" : ""}`}
            onClick={() => void handleToggleHideSystem()}
            title="Toggle Windows system processes"
          >
            <span className="rocker-switch" aria-hidden="true">
              <i />
            </span>
            <span className="tabular">
              {hideSystem ? `Hide system (${hiddenCount})` : "System visible"}
            </span>
          </button>
        </div>
      </div>

      {/* Table Container */}
      <div ref={scrollParentRef} className="table-scroll">
        <div className="table-head proc-grid">
          <button
            type="button"
            className={`sort-btn ${sortKey === "name" ? "sorted" : ""}`}
            onClick={() => handleSort("name")}
          >
            {sortLabel("name", "Process")}
          </button>
          <button
            type="button"
            className={`sort-btn right ${sortKey === "pid" ? "sorted" : ""}`}
            onClick={() => handleSort("pid")}
          >
            {sortLabel("pid", "PID")}
          </button>
          <span>Category</span>
          <button
            type="button"
            className={`sort-btn right ${sortKey === "cpu" ? "sorted" : ""}`}
            onClick={() => handleSort("cpu")}
          >
            {sortLabel("cpu", "CPU")}
          </button>
          <button
            type="button"
            className={`sort-btn right ${sortKey === "ram" ? "sorted" : ""}`}
            onClick={() => handleSort("ram")}
          >
            {sortLabel("ram", "Memory")}
          </button>
          <button
            type="button"
            className={`sort-btn right ${sortKey === "disk" ? "sorted" : ""}`}
            onClick={() => handleSort("disk")}
          >
            {sortLabel("disk", "Disk I/O")}
          </button>
          <span>Ports</span>
          <span className="right">Actions</span>
        </div>

        {flatRows.length === 0 ? (
          <div className="empty-state">
            {system ? "No processes match the current filter." : "Loading processes..."}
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
                const g = row.group;
                const expanded = expandedGroups.has(g.groupKey);
                const meta = CLASS_META[g.category];
                const cpuW = Math.min(100, (g.cpu_pct / 40) * 100);
                const ramW = Math.min(100, (g.ram_bytes / (4 * 1024 ** 3)) * 100);

                return (
                  <div
                    key={`g:${g.groupKey}`}
                    className="proc-row proc-grid group-row"
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      height: `${vRow.size}px`,
                      transform: `translateY(${vRow.start}px)`,
                    }}
                    onClick={() => toggleGroup(g.groupKey)}
                  >
                    <div className="name-cell">
                      <span className={`caret-mark ${expanded ? "open" : ""}`}>
                        {expanded ? "−" : "+"}
                      </span>
                      <span className="proc-text">{g.name}</span>
                      <span className="group-count">({g.count})</span>
                    </div>
                    <span className="mono right" style={{ color: "var(--ink-faint)" }}>
                      —
                    </span>
                    <div>
                      <span className={`cat-tag ${meta.cls}`}>{meta.label}</span>
                    </div>
                    <div className="metric-cell">
                      <span className={`tabular ${g.cpu_pct >= 20 ? "metric-hot" : ""}`}>
                        {formatPercent(g.cpu_pct)}
                      </span>
                      <div className="vernier-bar">
                        <div
                          className={`vernier-fill ${g.cpu_pct >= 20 ? "hot" : ""}`}
                          style={{ width: `${cpuW}%` }}
                        />
                      </div>
                    </div>
                    <div className="metric-cell">
                      <span className="tabular">{formatBytes(g.ram_bytes)}</span>
                      <div className="vernier-bar">
                        <div className="vernier-fill mem" style={{ width: `${ramW}%` }} />
                      </div>
                    </div>
                    <span
                      className="mono right tabular"
                      style={{ color: "var(--ink-muted)", fontSize: "11px" }}
                    >
                      {formatBytesPerSec(g.disk_read_bps + g.disk_write_bps)}
                    </span>
                    <div className="port-list">
                      {g.ports.length > 0 ? (
                        g.ports.slice(0, 2).map((pt) => (
                          <span key={pt} className="port-num">
                            {pt}
                          </span>
                        ))
                      ) : (
                        <span style={{ color: "var(--ink-faint)" }}>—</span>
                      )}
                    </div>
                    <div className="row-actions">
                      <span style={{ fontSize: "11px", color: "var(--ink-muted)" }}>
                        {expanded ? "Collapse" : "Expand"}
                      </span>
                    </div>
                  </div>
                );
              }

              const p = row.process;
              const meta = CLASS_META[p.category];
              const isSelected =
                selectedProcess?.pid === p.pid &&
                selectedProcess?.start_time === p.start_time;
              const cpuW = Math.min(100, (p.cpu_pct / 30) * 100);
              const ramW = Math.min(100, (p.ram_bytes / (3 * 1024 ** 3)) * 100);
              const disabled = p.is_protected || busyPid === p.pid;

              return (
                <div
                  key={`p:${p.pid}:${p.start_time}`}
                  className={`proc-row proc-grid ${row.isChild ? "child-row" : ""} ${
                    isSelected ? "selected" : ""
                  }`}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: `${vRow.size}px`,
                    transform: `translateY(${vRow.start}px)`,
                  }}
                  onClick={() =>
                    setSelectedProcess({ pid: p.pid, start_time: p.start_time })
                  }
                >
                  <div className={`name-cell ${row.isChild ? "child-indent" : ""}`}>
                    {p.is_protected ? (
                      <ShieldFlag />
                    ) : p.access_limited ? (
                      <LockFlag />
                    ) : null}
                    {renderProcessLabel(p.display_label)}
                  </div>
                  <span
                    className="mono right tabular"
                    style={{ color: "var(--ink-muted)", fontSize: "11.5px" }}
                  >
                    {p.pid}
                  </span>
                  <div>
                    <span className={`cat-tag ${meta.cls}`}>{meta.label}</span>
                  </div>
                  <div className="metric-cell">
                    <span className={`tabular ${p.cpu_pct >= 10 ? "metric-hot" : ""}`}>
                      {formatPercent(p.cpu_pct)}
                    </span>
                    <div className="vernier-bar">
                      <div
                        className={`vernier-fill ${p.cpu_pct >= 10 ? "hot" : ""}`}
                        style={{ width: `${cpuW}%` }}
                      />
                    </div>
                  </div>
                  <div className="metric-cell">
                    <span className="tabular">{formatBytes(p.ram_bytes)}</span>
                    <div className="vernier-bar">
                      <div className="vernier-fill mem" style={{ width: `${ramW}%` }} />
                    </div>
                  </div>
                  <span
                    className="mono right tabular"
                    style={{ color: "var(--ink-muted)", fontSize: "11px" }}
                  >
                    {formatBytesPerSec(p.disk_read_bps + p.disk_write_bps)}
                  </span>
                  <div className="port-list">
                    {p.ports.length > 0 ? (
                      <>
                        {p.ports.slice(0, 2).map((pt) => (
                          <span key={pt} className="port-num">
                            {pt}
                          </span>
                        ))}
                        {p.ports.length > 2 && (
                          <span style={{ color: "var(--ink-muted)" }}>
                            +{p.ports.length - 2}
                          </span>
                        )}
                      </>
                    ) : (
                      <span style={{ color: "var(--ink-faint)" }}>—</span>
                    )}
                  </div>
                  <div className="row-actions">
                    <button
                      type="button"
                      className="btn btn-xs btn-kill"
                      disabled={disabled}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleKill(p, false);
                      }}
                    >
                      Kill
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs btn-tree"
                      disabled={disabled}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleKill(p, true);
                      }}
                    >
                      Tree
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
