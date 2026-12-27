import { useEffect, useState } from "react";
import { api, formatError } from "@/lib/tauri";
import { useAppStore } from "@/store/useAppStore";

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
];

export function SettingsModal() {
  const settingsOpen = useAppStore((s) => s.settingsOpen);
  const config = useAppStore((s) => s.config);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const setConfig = useAppStore((s) => s.setConfig);
  const pushToast = useAppStore((s) => s.pushToast);

  const [pollIntervalMs, setPollIntervalMs] = useState(1500);
  const [globalShortcut, setGlobalShortcut] = useState("Ctrl+Alt+P");
  const [hideSystemByDefault, setHideSystemByDefault] = useState(true);
  const [extraHidden, setExtraHidden] = useState<string[]>([]);
  const [extraInput, setExtraInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (settingsOpen && config) {
      setPollIntervalMs(config.poll_interval_ms);
      setGlobalShortcut(config.global_shortcut);
      setHideSystemByDefault(config.hide_system_by_default);
      setExtraHidden(config.extra_hidden_names);
      setExtraInput("");
      setErrorMsg(null);
    }
  }, [settingsOpen, config]);

  if (!settingsOpen) return null;

  const handleAddHidden = () => {
    const val = extraInput.trim().toLowerCase();
    if (val && !extraHidden.includes(val)) {
      setExtraHidden((prev) => [...prev, val]);
    }
    setExtraInput("");
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErrorMsg(null);
    try {
      const saved = await api.saveConfig({
        schema_version: config?.schema_version ?? 1,
        poll_interval_ms: pollIntervalMs,
        hide_system_by_default: hideSystemByDefault,
        global_shortcut: globalShortcut.trim() || "Ctrl+Alt+P",
        extra_hidden_names: extraHidden,
      });
      setConfig(saved);
      setSettingsOpen(false);
      pushToast(`Налаштування збережено (${saved.poll_interval_ms} ms)`, "live");
    } catch (err) {
      setErrorMsg(formatError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
      onClick={() => !saving && setSettingsOpen(false)}
    >
      <div className="modal-box" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3 className="modal-title">Settings</h3>
          <button
            type="button"
            className="btn-close"
            disabled={saving}
            onClick={() => setSettingsOpen(false)}
            aria-label="Close"
          >
            ×
          </button>
        </div>

        <form onSubmit={(e) => void handleSave(e)}>
          <div className="modal-body">
            {errorMsg && (
              <div
                style={{
                  padding: "8px 10px",
                  background: "var(--bg-void)",
                  borderLeft: "2px solid var(--tone-danger)",
                  fontSize: "12px",
                  color: "var(--tone-danger)",
                }}
              >
                {errorMsg}
              </div>
            )}

            <div className="field-stack">
              <div className="spec-band-head">
                <label className="spec-k" htmlFor="set-poll">
                  Process poll interval
                </label>
                <span
                  className="mono tabular"
                  style={{ color: "var(--accent)", fontSize: "12px" }}
                >
                  {pollIntervalMs} ms
                </span>
              </div>
              <input
                type="range"
                id="set-poll"
                min={1000}
                max={5000}
                step={250}
                value={pollIntervalMs}
                onChange={(e) => setPollIntervalMs(Number(e.target.value))}
              />
            </div>

            <div className="field-stack">
              <label className="spec-k" htmlFor="set-hotkey">
                Global shortcut
              </label>
              <input
                type="text"
                id="set-hotkey"
                className="text-field"
                value={globalShortcut}
                onChange={(e) => setGlobalShortcut(e.target.value)}
                placeholder="Ctrl+Alt+P"
              />
            </div>

            <label className="check-item">
              <input
                type="checkbox"
                checked={hideSystemByDefault}
                onChange={(e) => setHideSystemByDefault(e.target.checked)}
              />
              <span>Приховувати системні процеси Windows при старті</span>
            </label>

            <div className="field-stack">
              <label className="spec-k" htmlFor="set-extra-input">
                Extra hidden process names
              </label>
              <div style={{ display: "flex", gap: "6px" }}>
                <input
                  type="text"
                  id="set-extra-input"
                  className="text-field"
                  style={{ flex: 1 }}
                  value={extraInput}
                  onChange={(e) => setExtraInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleAddHidden();
                    }
                  }}
                  placeholder="msedge.exe"
                />
                <button type="button" className="btn" onClick={handleAddHidden}>
                  Add
                </button>
              </div>
              <div className="chip-list">
                {extraHidden.map((name) => (
                  <span key={name} className="meta-tag mono">
                    {name}
                    <button
                      type="button"
                      className="chip-rm"
                      onClick={() =>
                        setExtraHidden((prev) => prev.filter((x) => x !== name))
                      }
                      aria-label={`Remove ${name}`}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            </div>

            <div className="field-stack">
              <span className="spec-k">Built-in Dev Service allowlist (read-only)</span>
              <div className="chip-list">
                {BUILTIN_DEV_SERVICE_PREFIXES.map((prefix) => (
                  <span key={prefix} className="meta-tag mono">
                    {prefix}
                  </span>
                ))}
              </div>
            </div>
          </div>

          <div className="modal-foot">
            <button
              type="button"
              className="btn"
              disabled={saving}
              onClick={() => setSettingsOpen(false)}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-accent" disabled={saving}>
              {saving ? "Saving..." : "Save changes"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
