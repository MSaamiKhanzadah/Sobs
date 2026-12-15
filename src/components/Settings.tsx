import { useRef, useState } from "react";
import {
  Download,
  Headphones,
  Plus,
  ShieldCheck,
  Trash2,
  Upload,
  Volume2,
} from "lucide-react";
import type { AppData, Preferences } from "../types";
import { exportPayload, validateImport } from "../lib/storage";
import Modal from "./Modal";

interface Props {
  data: AppData;
  now?: number;
  preferences: Preferences;
  onPreferences: (p: Preferences) => void;
  onChange: (d: AppData) => void;
  voices: SpeechSynthesisVoice[];
  speak: (t: string) => void;
  onClear: () => void;
  onImport: (data: AppData, preferences?: Preferences) => void;
}
export default function Settings(p: Props) {
  const [quietMinutes, setQuietMinutes] = useState("60");
  const now = p.now ?? Date.now();
  const [newCategory, setNewCategory] = useState("");
  const [color, setColor] = useState("#9a83bc");
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState<"clear" | "import" | null>(null);
  const [imported, setImported] = useState<ReturnType<
    typeof validateImport
  > | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const pref = <K extends keyof Preferences>(key: K, value: Preferences[K]) =>
    p.onPreferences({ ...p.preferences, [key]: value });
  const exportData = () => {
    const blob = new Blob(
      [JSON.stringify(exportPayload(p.data, p.preferences), null, 2)],
      { type: "application/json" },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sobs-backup-${new Date().toLocaleDateString("en-CA")}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const importFile = async (f: File) => {
    setError("");
    try {
      if (f.size > 10 * 1024 * 1024)
        throw new Error("Please choose a JSON backup under 10 MB.");
      const value = validateImport(JSON.parse(await f.text()));
      setImported(value);
      setConfirm("import");
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "That backup could not be read.",
      );
    }
  };
  const removeCategory = (id: string) =>
    p.onChange({
      ...p.data,
      categories: p.data.categories.filter((c) => c.id !== id),
      activities: p.data.activities.map((a) =>
        a.categoryId === id ? { ...a, categoryId: "other" } : a,
      ),
      ...(p.data.timeRecords
        ? {
            timeRecords: p.data.timeRecords.map((r) =>
              r.categoryId === id ? { ...r, categoryId: "other" } : r,
            ),
          }
        : {}),
      schedules: p.data.schedules.map((s) =>
        s.categoryId === id ? { ...s, categoryId: "other" } : s,
      ),
      categoryMemory: Object.fromEntries(
        Object.entries(p.data.categoryMemory).map(([k, v]) => [
          k,
          v === id ? "other" : v,
        ]),
      ),
    });
  return (
    <div className="page-enter">
      <div className="page-header">
        <div>
          <div className="eyebrow">MAKE YOURSELF AT HOME</div>
          <h1>
            A little more you<span className="green">.</span>
          </h1>
          <p>Your assistant. Your preferences. Your data.</p>
        </div>
        <span className="local-badge">
          <ShieldCheck size={15} /> Stored on your device
        </span>
      </div>
      <div className="settings-grid">
        <div className="settings-main">
          <section className="surface settings-section">
            <div className="section-title">
              <h2>Your assistant</h2>
              <Headphones size={20} className="muted" />
            </div>
            <label className="field">
              Assistant name
              <input
                maxLength={30}
                value={p.preferences.assistantName}
                onChange={(e) => pref("assistantName", e.target.value)}
                onBlur={() => {
                  if (!p.preferences.assistantName.trim())
                    pref("assistantName", "Sobs");
                }}
              />
            </label>
            <div className="field">
              <span>Appearance</span>
              <div className="segmented-control">
                {(["light", "dark", "system"] as const).map((theme) => (
                  <button
                    className={p.preferences.theme === theme ? "selected" : ""}
                    onClick={() => pref("theme", theme)}
                    key={theme}
                  >
                    {theme.charAt(0).toUpperCase() + theme.slice(1)}
                  </button>
                ))}
              </div>
            </div>
          </section>
          <section className="surface settings-section">
            <div className="section-title">
              <h2>Voice & announcements</h2>
              <Volume2 size={19} className="muted" />
            </div>
            <label className="switch-row">
              <span>
                <strong>Spoken responses</strong>
                <small>Let your assistant talk you through the day.</small>
              </span>
              <input
                type="checkbox"
                role="switch"
                checked={p.preferences.speechEnabled}
                onChange={(e) => pref("speechEnabled", e.target.checked)}
              />
            </label>
            <label className="field">
              Browser voice
              <select
                value={p.preferences.voiceURI}
                onChange={(e) => pref("voiceURI", e.target.value)}
              >
                <option value="">Browser default</option>
                {p.voices.map((v) => (
                  <option value={v.voiceURI} key={v.voiceURI}>
                    {v.name} · {v.lang}
                    {v.localService ? " · On device" : ""}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Speech rate{" "}
              <span className="range-value">
                {p.preferences.speechRate.toFixed(1)}×
              </span>
              <input
                type="range"
                min="0.6"
                max="1.5"
                step="0.1"
                value={p.preferences.speechRate}
                onChange={(e) => pref("speechRate", Number(e.target.value))}
              />
            </label>
            <button
              className="button secondary"
              onClick={() =>
                p.speak(
                  `Hi Boss, I’m ${p.preferences.assistantName}. Ready when you are.`,
                )
              }
              disabled={!p.preferences.speechEnabled}
            >
              <Volume2 size={16} /> Preview voice
            </button>
            <p className="field-help">
              Voice recognition depends on browser support and may use your
              browser’s online speech service. Typing always works. Choose an
              on-device voice for offline speech.
            </p>
          </section>
          <section className="surface settings-section">
            <div className="section-title">
              <h2>Proactive accountability</h2>
            </div>
            {(
              [
                ["proactiveEnabled", "Enable proactive check-ins"],
                ["proactiveVoice", "Speak check-ins aloud"],
                ["proactiveUnlimited", "Unlimited reminders"],
              ] as const
            ).map(([key, label]) => (
              <label className="switch-row" key={key}>
                <strong>{label}</strong>
                <input
                  type="checkbox"
                  role="switch"
                  checked={p.preferences[key]}
                  onChange={(e) => pref(key, e.target.checked)}
                />
              </label>
            ))}
            {(
              [
                ["proactiveIntervalMinutes", "Minutes between check-ins", 1440],
                ["proactiveLimit", "Maximum reminders per idle period", 100],
              ] as const
            ).map(([key, label, max]) => (
              <label className="field" key={key}>
                {label}
                <input
                  type="number"
                  min={1}
                  max={max}
                  step={1}
                  required
                  key={p.preferences[key]}
                  defaultValue={p.preferences[key]}
                  disabled={
                    key === "proactiveLimit" && p.preferences.proactiveUnlimited
                  }
                  onBlur={(e) => {
                    if (e.currentTarget.validity.valid)
                      pref(key, e.currentTarget.valueAsNumber);
                    else e.currentTarget.value = String(p.preferences[key]);
                  }}
                />
              </label>
            ))}
            <label className="field">
              Do Not Disturb duration (minutes)
              <input
                type="number"
                min={1}
                max={1440}
                step={1}
                value={quietMinutes}
                onChange={(e) => setQuietMinutes(e.target.value)}
              />
            </label>
            {p.preferences.dndUntil > now ? (
              <button
                className="button secondary"
                onClick={() => pref("dndUntil", 0)}
              >
                End Do Not Disturb
              </button>
            ) : (
              <button
                className="button secondary"
                disabled={
                  !Number.isInteger(Number(quietMinutes)) ||
                  Number(quietMinutes) < 1 ||
                  Number(quietMinutes) > 1440
                }
                onClick={() =>
                  pref("dndUntil", Date.now() + Number(quietMinutes) * 60_000)
                }
              >
                Pause proactive reminders
              </button>
            )}
            <p className="field-help">
              Check-ins run while this page is visible. Tap the microphone or
              type to answer.
            </p>
          </section>
          <section className="surface settings-section">
            <div className="section-title">
              <h2>Reminders & daily review</h2>
            </div>
            <label className="switch-row">
              <span>
                <strong>Schedule reminders</strong>
                <small>Ask before starting a scheduled activity.</small>
              </span>
              <input
                type="checkbox"
                role="switch"
                checked={p.preferences.remindersEnabled}
                onChange={(e) => pref("remindersEnabled", e.target.checked)}
              />
            </label>
            <label className="field">
              Upcoming activity notice
              <select
                value={p.preferences.upcomingMinutes}
                onChange={(e) =>
                  pref("upcomingMinutes", Number(e.target.value))
                }
              >
                <option value="0">When it’s due</option>
                <option value="5">5 minutes before</option>
                <option value="10">10 minutes before</option>
              </select>
            </label>
            <label className="switch-row">
              <span>
                <strong>Adaptive planning</strong>
                <small>Try “Plan the rest of my day” or “Suggest a routine”.</small>
              </span>
              <input type="checkbox" role="switch"
                checked={p.preferences.adaptiveEnabled}
                onChange={(e) => pref("adaptiveEnabled", e.target.checked)}
              />
            </label>
            {p.preferences.adaptiveEnabled && (
              <details>
                <summary>Preferred planning hours</summary>
                {(["planningStart", "planningEnd"] as const).map((key) => (
                  <label className="field" key={key}>
                    {key === "planningStart" ? "Start" : "End"}
                    <input type="time" value={p.preferences[key]}
                      onChange={(e) => e.target.value && pref(key, e.target.value)} />
                  </label>
                ))}
                {p.preferences.planningEnd <= p.preferences.planningStart &&
                  <small>Choose an end after the start on the same day.</small>}
              </details>
            )}
            <label className="switch-row">
              <span>
                <strong>Scheduled daily review</strong>
                <small>A factual look at how you spent your time.</small>
              </span>
              <input
                type="checkbox"
                role="switch"
                checked={p.preferences.reviewEnabled}
                onChange={(e) => pref("reviewEnabled", e.target.checked)}
              />
            </label>
            <label className="field">
              Review time
              <input
                type="time"
                value={p.preferences.reviewTime}
                disabled={!p.preferences.reviewEnabled}
                onChange={(e) =>
                  e.target.value && pref("reviewTime", e.target.value)
                }
              />
            </label>
            <button
              className="button secondary"
              onClick={async () => {
                if (!("Notification" in window)) {
                  setError(
                    "System notifications are unavailable in this browser. In-app reminders still work.",
                  );
                  return;
                }
                try {
                  const status = await Notification.requestPermission();
                  setError(
                    status === "granted"
                      ? "System notifications enabled."
                      : `System notifications ${status}. In-app reminders still work.`,
                  );
                } catch {
                  setError(
                    "Notifications could not be enabled. In-app reminders still work.",
                  );
                }
              }}
            >
              Enable system notifications
            </button>
            <p className="field-help">
              Keep this website open for reminders. Browsers can delay speech
              and notifications in background tabs, on locked devices, or when
              the website is closed. Unanswered reminders repeat every 5
              minutes.
            </p>
          </section>
        </div>
        <aside className="settings-aside">
          <section className="surface settings-section">
            <div className="section-title">
              <h2>Activity categories</h2>
            </div>
            <p className="field-help">
              Sobs suggests a category and remembers your changes for each
              activity.
            </p>
            <div className="category-management">
              {p.data.categories.map((c) => (
                <div className="category-editor" key={c.id}>
                  <input
                    type="color"
                    aria-label={`Color for ${c.name}`}
                    value={c.color}
                    onChange={(e) =>
                      p.onChange({
                        ...p.data,
                        categories: p.data.categories.map((x) =>
                          x.id === c.id ? { ...x, color: e.target.value } : x,
                        ),
                      })
                    }
                  />
                  <input
                    aria-label={`Rename ${c.name}`}
                    value={c.name}
                    maxLength={40}
                    disabled={c.id === "other"}
                    onChange={(e) => {
                      if (e.target.value.trim())
                        p.onChange({
                          ...p.data,
                          categories: p.data.categories.map((x) =>
                            x.id === c.id ? { ...x, name: e.target.value } : x,
                          ),
                        });
                    }}
                  />
                  {c.id !== "other" && (
                    <button
                      className="icon-button"
                      aria-label={`Delete category ${c.name}`}
                      onClick={() => removeCategory(c.id)}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              ))}
            </div>
            <form
              className="add-category"
              onSubmit={(e) => {
                e.preventDefault();
                if (
                  !newCategory.trim() ||
                  p.data.categories.some(
                    (c) =>
                      c.name.toLowerCase() === newCategory.trim().toLowerCase(),
                  )
                )
                  return;
                p.onChange({
                  ...p.data,
                  categories: [
                    ...p.data.categories,
                    {
                      id: crypto.randomUUID(),
                      name: newCategory.trim(),
                      color,
                    },
                  ],
                });
                setNewCategory("");
              }}
            >
              <input
                type="color"
                aria-label="New category color"
                value={color}
                onChange={(e) => setColor(e.target.value)}
              />
              <input
                placeholder="New category"
                aria-label="New category name"
                value={newCategory}
                maxLength={40}
                onChange={(e) => setNewCategory(e.target.value)}
              />
              <button
                className="icon-button"
                disabled={!newCategory.trim()}
                aria-label="Add category"
              >
                <Plus size={17} />
              </button>
            </form>
          </section>
          <section className="surface settings-section">
            <div className="section-title">
              <h2>Your data stays yours</h2>
              <ShieldCheck size={19} className="muted" />
            </div>
            <p className="field-help">
              No account. No cloud database. Back up your data before clearing
              browser storage or moving devices.
            </p>
            <button
              className="button secondary full-width"
              onClick={exportData}
            >
              <Download size={16} /> Export JSON backup
            </button>
            <button
              className="button secondary full-width"
              onClick={() => file.current?.click()}
            >
              <Upload size={16} /> Import JSON backup
            </button>
            <input
              ref={file}
              type="file"
              accept=".json,application/json"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void importFile(f);
                e.target.value = "";
              }}
            />
            <div className="danger-zone">
              <p>
                Clear all activities, schedules, and preferences from this
                device.
              </p>
              <button
                className="button danger"
                onClick={() => setConfirm("clear")}
              >
                <Trash2 size={15} /> Clear all data
              </button>
            </div>
          </section>
        </aside>
      </div>
      {error && (
        <div className="inline-message" role="status">
          {error}
          <button className="text-button" onClick={() => setError("")}>
            Dismiss
          </button>
        </div>
      )}
      {confirm && (
        <Modal
          title={
            confirm === "clear"
              ? "Clear all local data?"
              : "Replace with this backup?"
          }
          onClose={() => {
            setConfirm(null);
            setImported(null);
          }}
        >
          <p className="modal-intro">
            {confirm === "clear"
              ? "This permanently removes your recorded activities, schedules, categories, and preferences from this browser. Export a backup first if you want to keep them."
              : `This validated backup contains ${imported?.data.activities.length} activities and ${imported?.data.schedules.length} schedule series. Importing replaces your current data, including timers. Export first if you need a copy.`}
          </p>
          <div className="modal-actions">
            <button
              className="button secondary"
              onClick={() => {
                setConfirm(null);
                setImported(null);
              }}
            >
              Cancel
            </button>
            <button
              className={`button ${confirm === "clear" ? "danger" : "primary"}`}
              onClick={() => {
                if (confirm === "clear") p.onClear();
                else if (imported)
                  p.onImport(imported.data, imported.preferences);
                setConfirm(null);
                setImported(null);
              }}
            >
              {confirm === "clear"
                ? "Yes, clear everything"
                : "Replace and import"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
