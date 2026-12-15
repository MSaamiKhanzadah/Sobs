import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import type { AppData, ConfirmedTimeRecord, Segment } from "../types";
import { classificationLabels, type TimeClassification } from "../types";
import { formatDuration } from "../lib/history";
import { dateAt, formatTime, getDailyPlan, localDate } from "../lib/schedule";
import {
  deleteTimeRecord,
  classifyTimeRecord,
  getConfirmedDay,
  saveTimeRecord,
} from "../lib/tracking";
import Modal from "./Modal";

const pad = (n: number) => String(n).padStart(2, "0");
function localInput(at: number) {
  const d = new Date(at);
  return `${localDate(at)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function parseInput(value: string) {
  const at = new Date(value).getTime();
  if (!Number.isFinite(at) || localInput(at).slice(0, value.length) !== value)
    throw new Error("Choose a valid date and time in your local timezone.");
  return at;
}

export default function ActualTimeRecords({
  data,
  date,
  now,
  onChange,
}: {
  data: AppData;
  date: string;
  now: number;
  onChange: (change: (data: AppData) => AppData) => void;
}) {
  const day = getConfirmedDay(data, date, now);
  const plan = getDailyPlan(data, date);
  const [editor, setEditor] = useState<{
    record?: ConfirmedTimeRecord;
    name: string;
    categoryId: string;
    start: string;
    end: string;
    scheduleKey: string;
  } | null>(null);
  const [deleting, setDeleting] = useState<ConfirmedTimeRecord | null>(null);
  const [error, setError] = useState("");
  const open = (record?: ConfirmedTimeRecord) => {
    const end = Math.min(now, dateAt(date, "09:30"));
    setError("");
    setEditor({
      record,
      name: record?.name ?? "",
      categoryId: record?.categoryId ?? "other",
      start: localInput(
        record?.start ?? Math.max(dateAt(date, "00:00"), end - 30 * 60000),
      ),
      end: localInput(record?.end ?? end),
      scheduleKey: record?.scheduleKey ?? "",
    });
  };
  const shadowed = (data.timeRecords ?? []).filter(
    (r) =>
      r.start < day.dayEnd &&
      r.end > day.dayStart &&
      !day.records.some((item) => item.record.id === r.id),
  );
  const range = (s: Segment) =>
    `${formatTime(s.start)} – ${s.end === day.dayEnd ? "24:00" : formatTime(s.end)}`;
  const actions = (r: ConfirmedTimeRecord) => (
    <div className="flex flex-wrap gap-3">
      <select
        className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs"
        aria-label={`Classification for ${r.name}`}
        value={r.classification ?? ""}
        onChange={(e) =>
          onChange((d) =>
            classifyTimeRecord(
              d,
              r.id,
              (e.target.value || undefined) as TimeClassification | undefined,
            ),
          )
        }
      >
        <option value="">Unclassified</option>
        {Object.entries(classificationLabels).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      <button
        className="text-button"
        aria-label={`Edit actual ${r.name}`}
        onClick={() => open(r)}
      >
        <Pencil size={13} /> Edit
      </button>
      <button
        className="text-button"
        aria-label={`Delete actual ${r.name}`}
        onClick={() => setDeleting(r)}
      >
        <Trash2 size={13} /> Delete
      </button>
    </div>
  );
  return (
    <>
      <section
        className="surface mb-5 p-5"
        aria-label="Confirmed actual timeline"
      >
        <div className="section-title flex-wrap gap-3">
          <h2>Confirmed actual activities</h2>
          <button
            className="button secondary"
            disabled={dateAt(date, "00:00") > now}
            onClick={() => open()}
          >
            <Plus size={15} /> Log actual activity
          </button>
        </div>
        <p className="mb-4 text-xs leading-relaxed text-[var(--muted)]">
          Only your confirmed reports count here. A new or edited report
          replaces overlapping time in the total; the original schedule and
          timer estimates stay intact.
        </p>
        {day.records.map((r) => (
          <article
            key={`${r.record.id}:${r.start}`}
            className="actual-record flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] py-3"
          >
            <div className="min-w-0">
              <strong className="break-words text-sm">{r.record.name}</strong>
              <p className="mt-1 text-xs text-[var(--muted)]">
                {range(r)} · {formatDuration(r.durationMs)} ·{" "}
                {r.record.kind === "unplanned"
                  ? "Unplanned"
                  : "Planned activity"}{" "}
                ·{" "}
                {
                  data.categories.find((c) => c.id === r.record.categoryId)
                    ?.name
                }
                {r.record.updatedAt > r.record.confirmedAt
                  ? " · Corrected"
                  : ""}
              </p>
            </div>
            {actions(r.record)}
          </article>
        ))}
        {!day.records.length && (
          <p className="py-3 text-sm text-[var(--muted)]">
            No actual time has been confirmed for this day.
          </p>
        )}
        {shadowed.length > 0 && (
          <details className="mt-3 text-xs">
            <summary className="cursor-pointer">
              Overridden reports ({shadowed.length})
            </summary>
            <p className="mt-2 text-[var(--muted)]">
              These reports contribute no time while a newer report covers their
              intervals. Editing or deleting a newer report may restore the
              earlier report.
            </p>
            {shadowed.map((r) => (
              <div
                className="mt-3 flex flex-wrap justify-between gap-2"
                key={r.id}
              >
                <span>
                  {r.name} · {range(r)}
                </span>
                {actions(r)}
              </div>
            ))}
          </details>
        )}
      </section>
      <section className="surface mb-5 p-5" aria-label="Daily time coverage">
        <h2 className="mb-3">The rest of the day</h2>
        <p className="mb-3 text-xs leading-relaxed text-[var(--muted)]">
          This local day spans {formatDuration(day.dayEnd - day.dayStart)}.
          Untracked time is not a judgment. Future time is not included in
          elapsed totals.
        </p>
        {(
          [
            ["Unconfirmed timer time", day.unconfirmed, day.unconfirmedMs],
            ["Untracked time", day.gaps, day.untrackedMs],
            ["Paused / interrupted periods", day.paused, day.pausedMs],
          ] as [string, Segment[], number][]
        ).map(([name, intervals, duration]) => (
          <details
            key={name}
            className="border-t border-[var(--border)] py-3 text-sm"
          >
            <summary className="cursor-pointer">
              {name}: {formatDuration(duration)}
            </summary>
            {name.startsWith("Paused") && (
              <p className="mt-2 text-xs text-[var(--muted)]">
                A pause may contain another activity. It is shown for context
                and is not added to the totals.
              </p>
            )}
            <ul className="mt-2 space-y-1 text-xs text-[var(--muted)]">
              {intervals.map((s) => (
                <li key={`${s.start}:${s.end}`}>
                  {range(s)} · {formatDuration(s.end - s.start)}
                </li>
              ))}
              {!intervals.length && <li>None</li>}
            </ul>
          </details>
        ))}
        <details className="border-t border-[var(--border)] py-3 text-sm">
          <summary className="cursor-pointer">
            Planned activities ({plan.occurrences.length})
          </summary>
          <p className="mt-2 text-xs text-[var(--muted)]">
            Plans and task-completion choices do not create confirmed time.
          </p>
          <ul className="mt-2 space-y-2 text-xs">
            {plan.occurrences.map((o) => (
              <li key={o.key}>
                {o.name} ·{" "}
                {range({
                  start: Math.max(o.start, plan.start),
                  end: Math.min(o.end, plan.end),
                })}{" "}
                · {o.completed ? "Task marked complete" : "Completion pending"}
              </li>
            ))}
            {!plan.occurrences.length && <li>No activities planned.</li>}
          </ul>
        </details>
      </section>
      {editor && (
        <Modal
          title={
            editor.record ? "Edit confirmed activity" : "Log actual activity"
          }
          onClose={() => setEditor(null)}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              setError("");
              try {
                const start =
                  editor.record &&
                  editor.start === localInput(editor.record.start)
                    ? editor.record.start
                    : parseInput(editor.start);
                const end =
                  editor.record && editor.end === localInput(editor.record.end)
                    ? editor.record.end
                    : parseInput(editor.end);
                onChange((current) =>
                  saveTimeRecord(
                    current,
                    {
                      ...(editor.record
                        ? {
                            id: editor.record.id,
                            activityId: editor.record.activityId,
                            ...(editor.record.classification
                              ? { classification: editor.record.classification }
                              : {}),
                          }
                        : {}),
                      name: editor.name,
                      categoryId: editor.categoryId,
                      start,
                      end,
                      kind: editor.scheduleKey ? "planned" : "unplanned",
                      ...(editor.scheduleKey
                        ? { scheduleKey: editor.scheduleKey }
                        : {}),
                    },
                    Date.now(),
                  ),
                );
                setEditor(null);
              } catch (failure) {
                setError((failure as Error).message);
              }
            }}
          >
            <p className="modal-intro">
              Record only time you actually spent. Overlap is assigned to this
              report once, reducing other activities' counted time.
            </p>
            <label className="field">
              Activity name
              <input
                className="input"
                aria-label="Actual activity name"
                required
                maxLength={200}
                value={editor.name}
                onChange={(e) => setEditor({ ...editor, name: e.target.value })}
              />
            </label>
            <label className="field">
              Category
              <select
                className="input"
                value={editor.categoryId}
                onChange={(e) =>
                  setEditor({ ...editor, categoryId: e.target.value })
                }
              >
                {data.categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Related plan
              <select
                className="input"
                value={editor.scheduleKey}
                onChange={(e) =>
                  setEditor({ ...editor, scheduleKey: e.target.value })
                }
              >
                <option value="">Unplanned activity</option>
                {editor.scheduleKey &&
                  !plan.occurrences.some(
                    (o) => o.key === editor.scheduleKey,
                  ) && (
                    <option value={editor.scheduleKey}>
                      Original scheduled activity
                    </option>
                  )}
                {plan.occurrences.map((o) => (
                  <option key={o.key} value={o.key}>
                    {o.name} · {formatTime(o.start)}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="field min-w-0">
                Started
                <input
                  className="input min-w-0"
                  aria-label="Actual start"
                  required
                  type="datetime-local"
                  step="1"
                  value={editor.start}
                  onChange={(e) =>
                    setEditor({ ...editor, start: e.target.value })
                  }
                />
              </label>
              <label className="field min-w-0">
                Ended
                <input
                  className="input min-w-0"
                  aria-label="Actual end"
                  required
                  type="datetime-local"
                  step="1"
                  value={editor.end}
                  onChange={(e) =>
                    setEditor({ ...editor, end: e.target.value })
                  }
                />
              </label>
            </div>
            <label className="field">
              Duration in minutes
              <input
                className="input"
                aria-label="Actual duration"
                type="number"
                min="0.01"
                step="any"
                value={
                  Number.isFinite(
                    new Date(editor.end).getTime() -
                      new Date(editor.start).getTime(),
                  )
                    ? (new Date(editor.end).getTime() -
                        new Date(editor.start).getTime()) /
                      60000
                    : ""
                }
                onChange={(e) => {
                  const end =
                    new Date(editor.start).getTime() +
                    Number(e.target.value) * 60000;
                  if (e.target.value && Number.isFinite(end))
                    setEditor({ ...editor, end: localInput(end) });
                }}
              />
            </label>
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <div className="modal-actions">
              <button
                type="button"
                className="button secondary"
                onClick={() => setEditor(null)}
              >
                Cancel
              </button>
              <button className="button primary">Confirm actual record</button>
            </div>
          </form>
        </Modal>
      )}
      {deleting && (
        <Modal
          title="Delete confirmed record?"
          onClose={() => setDeleting(null)}
        >
          <p className="modal-intro">
            Remove your report for {deleting.name}? Older overlapping reports
            can become counted again. Your timer estimates and plan remain
            available.
          </p>
          <div className="modal-actions">
            <button
              className="button secondary"
              onClick={() => setDeleting(null)}
            >
              Cancel
            </button>
            <button
              className="button primary"
              onClick={() => {
                onChange((current) => deleteTimeRecord(current, deleting.id));
                setDeleting(null);
              }}
            >
              Delete record
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
