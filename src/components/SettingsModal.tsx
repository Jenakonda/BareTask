import { useEffect, useState } from "react";
import { AlertTriangle, Plus, Save, X } from "lucide-react";
import { api, formatError } from "@/lib/tauri";
import { useAppStore } from "@/store/useAppStore";
import type { AppConfig } from "@/types/ipc";

const BUILTIN_DEV_SERVICE_PREFIXES = [
  "postgresql",
  "mysql",
  "mariadb",
  "mongodb",
  "redis",
  "memurai",
  "mssql",
  "clickhouse",
  "minio",
  "com.docker.service",
] as const;

export function SettingsModal() {
  const settingsOpen = useAppStore((s) => s.settingsOpen);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const config = useAppStore((s) => s.config);
  const setConfig = useAppStore((s) => s.setConfig);

  const [pollIntervalMs, setPollIntervalMs] = useState(1500);
  const [globalShortcut, setGlobalShortcut] = useState("Ctrl+Alt+P");
  const [hideSystemByDefault, setHideSystemByDefault] = useState(true);
  const [extraHiddenNames, setExtraHiddenNames] = useState<string[]>([]);
  const [newHiddenName, setNewHiddenName] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (settingsOpen && config) {
      setPollIntervalMs(config.poll_interval_ms);
      setGlobalShortcut(config.global_shortcut);
      setHideSystemByDefault(config.hide_system_by_default);
      setExtraHiddenNames(config.extra_hidden_names);
      setNewHiddenName("");
      setSaveError(null);
    }
  }, [settingsOpen, config]);

  if (!settingsOpen) return null;

  const handleAddHiddenName = () => {
    const cleaned = newHiddenName.trim().toLowerCase();
    if (!cleaned) return;
    if (!extraHiddenNames.some((n) => n.toLowerCase() === cleaned)) {
      setExtraHiddenNames((prev) => [...prev, cleaned]);
    }
    setNewHiddenName("");
  };

  const handleRemoveHiddenName = (name: string) => {
    setExtraHiddenNames((prev) => prev.filter((n) => n !== name));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveError(null);
    const clampedPoll = Math.max(1000, Math.min(5000, Math.round(pollIntervalMs)));
    const draft: AppConfig = {
      schema_version: config?.schema_version ?? 1,
      poll_interval_ms: clampedPoll,
      hide_system_by_default: hideSystemByDefault,
      global_shortcut: globalShortcut.trim() || "Ctrl+Alt+P",
      extra_hidden_names: extraHiddenNames,
    };
    try {
      const saved = await api.saveConfig(draft);
      setConfig(saved);
      setSettingsOpen(false);
    } catch (err) {
      setSaveError(formatError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[1px]"
      onClick={() => !saving && setSettingsOpen(false)}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-lg border border-[#30363d] bg-[#161b22] text-xs shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[#30363d] px-5 py-3">
          <h2 className="text-sm font-semibold text-[#e6edf3]">BareTask Settings</h2>
          <button
            type="button"
            disabled={saving}
            onClick={() => setSettingsOpen(false)}
            className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
            aria-label="Close settings"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSave(e)} className="space-y-4 p-5">
          {saveError && (
            <div className="flex items-start gap-2 rounded border border-[#f85149]/40 bg-[#f85149]/10 p-2.5 text-[#f85149]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{saveError}</span>
            </div>
          )}

          {/* Poll Interval */}
          <div>
            <div className="mb-1 flex items-center justify-between">
              <label
                htmlFor="poll-interval"
                className="font-medium text-[#e6edf3]"
              >
                Process Poll Interval (ms)
              </label>
              <span className="tabular-nums font-mono text-[#58a6ff]">
                {pollIntervalMs} ms
              </span>
            </div>
            <input
              id="poll-interval"
              type="range"
              min={1000}
              max={5000}
              step={250}
              value={pollIntervalMs}
              onChange={(e) => setPollIntervalMs(Number(e.target.value))}
              className="w-full accent-[#58a6ff]"
            />
            <div className="mt-0.5 flex justify-between text-[10px] text-[#8b949e]">
              <span>1000 ms (faster)</span>
              <span>5000 ms (lower CPU)</span>
            </div>
          </div>

          {/* Global Shortcut */}
          <div>
            <label
              htmlFor="global-shortcut"
              className="mb-1 block font-medium text-[#e6edf3]"
            >
              Global Summon Shortcut
            </label>
            <input
              id="global-shortcut"
              type="text"
              value={globalShortcut}
              onChange={(e) => setGlobalShortcut(e.target.value)}
              placeholder="Ctrl+Alt+P"
              className="w-full rounded border border-[#30363d] bg-[#0d1117] px-3 py-1.5 font-mono text-xs text-[#e6edf3] focus:border-[#58a6ff] focus:outline-none"
            />
            <p className="mt-1 text-[11px] text-[#8b949e]">
              Example: <code className="text-[#e6edf3]">Ctrl+Alt+P</code> or{" "}
              <code className="text-[#e6edf3]">Ctrl+Shift+M</code>. Tested before
              replacing the current hotkey.
            </p>
          </div>

          {/* Hide System Default */}
          <label className="flex cursor-pointer items-center gap-2 rounded border border-[#30363d] bg-[#0d1117] px-3 py-2">
            <input
              type="checkbox"
              checked={hideSystemByDefault}
              onChange={(e) => setHideSystemByDefault(e.target.checked)}
            />
            <span className="text-[#e6edf3]">
              Hide Windows system processes by default on cold start
            </span>
          </label>

          {/* Extra Hidden Names */}
          <div>
            <label className="mb-1 block font-medium text-[#e6edf3]">
              Extra Hidden Process Names
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={newHiddenName}
                onChange={(e) => setNewHiddenName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddHiddenName();
                  }
                }}
                placeholder="e.g. msedge.exe"
                className="flex-1 rounded border border-[#30363d] bg-[#0d1117] px-3 py-1.5 font-mono text-xs text-[#e6edf3] placeholder-[#6e7681] focus:border-[#58a6ff] focus:outline-none"
              />
              <button
                type="button"
                onClick={handleAddHiddenName}
                className="flex items-center gap-1 rounded border border-[#30363d] bg-[#21262d] px-2.5 py-1.5 text-xs text-[#e6edf3] hover:border-[#58a6ff]"
              >
                <Plus className="h-3.5 w-3.5" />
                Add
              </button>
            </div>
            {extraHiddenNames.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {extraHiddenNames.map((name) => (
                  <span
                    key={name}
                    className="flex items-center gap-1 rounded border border-[#30363d] bg-[#0d1117] px-2 py-0.5 font-mono text-[11px] text-[#e6edf3]"
                  >
                    {name}
                    <button
                      type="button"
                      onClick={() => handleRemoveHiddenName(name)}
                      className="text-[#8b949e] hover:text-[#f85149]"
                      aria-label={`Remove ${name}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Built-in Dev Service Prefixes (read-only) */}
          <div>
            <div className="mb-1 font-medium text-[#e6edf3]">
              Built-in Dev Windows Service Prefixes (Read-Only)
            </div>
            <div className="flex flex-wrap gap-1 rounded border border-[#30363d] bg-[#0d1117] p-2">
              {BUILTIN_DEV_SERVICE_PREFIXES.map((prefix) => (
                <span
                  key={prefix}
                  className="rounded bg-[#21262d] px-1.5 py-0.5 font-mono text-[11px] text-[#8b949e]"
                >
                  {prefix}
                </span>
              ))}
            </div>
            <p className="mt-1 text-[11px] text-[#8b949e]">
              Fixed allowlist shared with the elevated SCM helper for security.
            </p>
          </div>

          <div className="flex justify-end gap-2 border-t border-[#30363d] pt-3">
            <button
              type="button"
              disabled={saving}
              onClick={() => setSettingsOpen(false)}
              className="rounded border border-[#30363d] bg-[#0d1117] px-3 py-1.5 text-xs text-[#e6edf3] hover:bg-[#21262d]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="flex items-center gap-1.5 rounded bg-[#238636] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#2ea043] disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? "Saving..." : "Save Settings"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
