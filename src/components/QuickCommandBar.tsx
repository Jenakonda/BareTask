import { useEffect, useMemo, useRef, useState } from "react";
import { formatBytes, formatPercent } from "@/lib/format";
import { filterQuickCommandItems, type QuickFilterItem } from "@/lib/quickFilter";
import { api, formatError } from "@/lib/tauri";
import { useAppStore } from "@/store/useAppStore";
import type { ActiveView, ProcessCategory } from "@/types/ipc";

const CLASS_META: Record<ProcessCategory, { label: string; cls: string }> = {
  dev_runtimes: { label: "Dev", cls: "t-dev" },
  databases: { label: "Database", cls: "t-db" },
  docker_wsl: { label: "Infra", cls: "t-infra" },
  browsers: { label: "Browser", cls: "t-browser" },
  apps: { label: "App", cls: "t-app" },
  system: { label: "System", cls: "t-system" },
};

interface QuickCommandBarProps {
  onNavigateView: (view: ActiveView) => void;
}

export function QuickCommandBar({ onNavigateView }: QuickCommandBarProps) {
  const quickBarOpen = useAppStore((s) => s.quickBarOpen);
  const system = useAppStore((s) => s.system);
  const ports = useAppStore((s) => s.ports);
  const setQuickBarOpen = useAppStore((s) => s.setQuickBarOpen);
  const setSelectedProcess = useAppStore((s) => s.setSelectedProcess);
  const setPortSearchQuery = useAppStore((s) => s.setPortSearchQuery);
  const setPorts = useAppStore((s) => s.setPorts);
  const setErrorBanner = useAppStore((s) => s.setErrorBanner);
  const pushToast = useAppStore((s) => s.pushToast);

  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (quickBarOpen) {
      setQuery("");
      setSelectedIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [quickBarOpen]);

  const result = useMemo(
    () => filterQuickCommandItems(query, system?.processes ?? [], ports, 30),
    [query, system?.processes, ports],
  );

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  if (!quickBarOpen) return null;

  const items = result.items;
  const clampedIndex = items.length === 0 ? 0 : Math.min(selectedIndex, items.length - 1);

  const handleOpenItem = (item: QuickFilterItem) => {
    setQuickBarOpen(false);
    if (item.kind === "port") {
      setPortSearchQuery(`:${item.port.port}`);
      onNavigateView("ports");
    } else {
      onNavigateView("processes");
      setSelectedProcess({
        pid: item.process.pid,
        start_time: item.process.start_time,
      });
    }
  };

  const handleActionItem = async (item: QuickFilterItem) => {
    setBusyId(item.id);
    try {
      if (item.kind === "port") {
        const pt = item.port;
        if (pt.owner_kind === "docker_container" && pt.docker_container) {
          await api.dockerAction(pt.docker_container.id, "stop");
          pushToast(`Зупинено контейнер ${pt.docker_container.name}`, "warn");
          const fresh = await api.listPortsNow();
          setPorts(fresh);
        } else if (
          !pt.is_protected &&
          pt.owner_kind !== "wsl_relay" &&
          pt.owner_kind !== "system" &&
          pt.pid !== null &&
          pt.start_time !== null
        ) {
          await api.killProcessTree(pt.pid, pt.start_time);
          pushToast(`Завершено дерево процесу на :${pt.port}`, "live");
          const fresh = await api.listPortsNow();
          setPorts(fresh);
        }
      } else {
        if (item.process.is_protected) return;
        await api.killProcessTree(item.process.pid, item.process.start_time);
        pushToast(`Завершено дерево ${item.process.display_label}`, "live");
      }
    } catch (err) {
      setErrorBanner(formatError(err));
    } finally {
      setBusyId(null);
    }
  };

  const onInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (items.length > 0) {
        setSelectedIndex((i) => (i + 1) % items.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (items.length > 0) {
        setSelectedIndex((i) => (i - 1 + items.length) % items.length);
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = items[clampedIndex];
      if (target) handleOpenItem(target);
    } else if (e.key === "Backspace" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      const target = items[clampedIndex];
      if (target) void handleActionItem(target);
    }
  };

  return (
    <div
      className="modal-backdrop top-align"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onClick={() => setQuickBarOpen(false)}
    >
      <div className="modal-box wide" onClick={(e) => e.stopPropagation()}>
        <div className="pal-prompt">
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
            ref={inputRef}
            type="text"
            className="pal-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onInputKeyDown}
            placeholder="Пошук процесів, PID або :5432 для портів..."
            autoComplete="off"
          />
          {result.mode === "port" && (
            <span className="meta-tag accent">Port mode</span>
          )}
          <button
            type="button"
            className="btn-close"
            onClick={() => setQuickBarOpen(false)}
            aria-label="Close"
          >
            ×
          </button>
        </div>

        <div className="pal-list">
          {items.length === 0 ? (
            <div className="empty-state" style={{ padding: "32px" }}>
              Нічого не знайдено.
            </div>
          ) : (
            items.map((item, idx) => {
              const isSelected = idx === clampedIndex;
              if (item.kind === "port") {
                const pt = item.port;
                const isDocker =
                  pt.owner_kind === "docker_container" && pt.docker_container !== null;
                const disabled =
                  busyId === item.id ||
                  (!isDocker &&
                    (pt.is_protected ||
                      pt.owner_kind === "wsl_relay" ||
                      pt.owner_kind === "system" ||
                      pt.pid === null ||
                      pt.start_time === null));

                return (
                  <div
                    key={item.id}
                    className={`pal-item ${isSelected ? "selected" : ""}`}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => handleOpenItem(item)}
                  >
                    <div className="pal-item-left">
                      <span className="mono port-num" style={{ fontWeight: 600 }}>
                        {pt.port}
                      </span>
                      <span style={{ fontWeight: 500 }}>
                        {isDocker
                          ? pt.docker_container!.name
                          : pt.display_label ?? pt.process_name ?? "System"}
                      </span>
                      {isDocker && <span className="meta-tag accent">Docker</span>}
                      <span
                        className="mono"
                        style={{ fontSize: "10.5px", color: "var(--ink-muted)" }}
                      >
                        {pt.protocol.toUpperCase()} {pt.state}
                      </span>
                    </div>
                    <button
                      type="button"
                      className={`btn btn-xs ${isDocker ? "btn-kill" : "btn-tree"}`}
                      disabled={disabled}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleActionItem(item);
                      }}
                    >
                      {isDocker ? "Stop Container" : "Kill Tree"}
                    </button>
                  </div>
                );
              }

              const p = item.process;
              const meta = CLASS_META[p.category];
              return (
                <div
                  key={item.id}
                  className={`pal-item ${isSelected ? "selected" : ""}`}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={() => handleOpenItem(item)}
                >
                  <div className="pal-item-left">
                    <span className={`cat-tag ${meta.cls}`}>{meta.label}</span>
                    <span
                      style={{
                        fontWeight: 500,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {p.display_label}
                    </span>
                    <span
                      className="mono"
                      style={{ fontSize: "11px", color: "var(--ink-muted)" }}
                    >
                      PID {p.pid}
                    </span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                    <span
                      className="mono tabular"
                      style={{ fontSize: "11px", color: "var(--ink-muted)" }}
                    >
                      {formatPercent(p.cpu_pct)} · {formatBytes(p.ram_bytes)}
                    </span>
                    <button
                      type="button"
                      className="btn btn-xs btn-tree"
                      disabled={p.is_protected || busyId === item.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleActionItem(item);
                      }}
                    >
                      Kill Tree
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="pal-foot">
          <div style={{ display: "flex", gap: "14px" }}>
            <span>
              <kbd>↑↓</kbd> Навігація
            </span>
            <span>
              <kbd>Enter</kbd> Відкрити
            </span>
            <span>
              <kbd>Ctrl+Backspace</kbd> Kill Tree / Stop
            </span>
          </div>
          <span>
            <kbd>Esc</kbd> Закрити
          </span>
        </div>
      </div>
    </div>
  );
}
