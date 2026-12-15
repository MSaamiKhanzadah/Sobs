import { useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock3,
  Pencil,
  Sparkles,
} from "lucide-react";
import type { Activity, AppData } from "../types";
import { formatDuration, getDailySummary } from "../lib/history";
import {
  dailyPlannedMs,
  formatTime,
  localDate,
  shiftDate,
} from "../lib/schedule";
import Modal from "./Modal";
import ActualTimeRecords from "./ActualTimeRecords";
import { getConfirmedDay, getPendingReports } from "../lib/tracking";

export default function History({
  data,
  onChange,
  date,
  onDateChange,
  now,
  onReview,
  onReport,
}: {
  data: AppData;
  onChange: (change: AppData | ((d: AppData) => AppData)) => void;
  date: string;
  onDateChange: (d: string) => void;
  now: number;
  onReview: () => void;
  onReport: (activityId: string, through: number) => void;
}) {
  const [editing, setEditing] = useState<Activity | null>(null);
  const [correction, setCorrection] = useState("");
  const summary = getDailySummary(data, date, now);
  const confirmed = getConfirmedDay(data, date, now);
  const pending = getPendingReports(data);
  const planned = dailyPlannedMs(data, date);
  const correct = () => {
    const minutes = Number(correction);
    if (!editing || !Number.isFinite(minutes) || minutes < 0 || minutes > 10080)
      return;
    onChange({
      ...data,
      activities: data.activities.map((a) =>
        a.id === editing.id
          ? { ...a, correctedMs: Math.round(minutes * 60000) }
          : a,
      ),
    });
    setEditing(null);
  };
  const categorize = (a: Activity, categoryId: string) =>
    onChange({
      ...data,
      activities: data.activities.map((x) =>
        x.id === a.id ? { ...x, categoryId } : x,
      ),
      categoryMemory: {
        ...data.categoryMemory,
        [a.name.toLocaleLowerCase().trim()]: categoryId,
      },
    });
  return (
    <div className="page-enter">
      <div className="page-header">
        <div>
          <div className="eyebrow">A MOMENT TO LOOK BACK</div>
          <h1>
            Your time, in perspective<span className="green">.</span>
          </h1>
          <p>Your plans, timer estimates, and confirmed actual time.</p>
        </div>
        <button className="button secondary" onClick={onReview}>
          <Sparkles size={17} /> Daily review
        </button>
      </div>
      <div className="date-toolbar">
        <div className="date-navigation">
          <button
            className="icon-button"
            onClick={() => onDateChange(shiftDate(date, -1))}
            aria-label="Previous day"
          >
            <ArrowLeft size={18} />
          </button>
          <input
            aria-label="History date"
            type="date"
            value={date}
            onChange={(e) => e.target.value && onDateChange(e.target.value)}
          />
          <button
            className="icon-button"
            onClick={() => onDateChange(shiftDate(date, 1))}
            aria-label="Next day"
          >
            <ArrowRight size={18} />
          </button>
        </div>
        <button
          className="button ghost"
          onClick={() => onDateChange(localDate())}
        >
          Today
        </button>
      </div>
      <div className="summary-grid">
        <div className="surface summary-card">
          <span>Confirmed tracked time</span>
          <strong data-testid="confirmed-total">
            {formatDuration(confirmed.totalMs)}
          </strong>
          <small>
            {formatDuration(confirmed.unplannedMs)} unplanned · No overlapping
            minutes
          </small>
        </div>
        <div className="surface summary-card">
          <span>Planned time</span>
          <strong>{formatDuration(planned)}</strong>
          <small>
            {planned
              ? `${formatDuration(confirmed.totalMs - confirmed.unplannedMs)} confirmed on planned activities`
              : "No activities scheduled"}
          </small>
        </div>
        <div className="surface summary-card">
          <span>Untracked so far</span>
          <strong>{formatDuration(confirmed.untrackedMs)}</strong>
          <small>
            {formatDuration(confirmed.unconfirmedMs)} additionally awaiting
            confirmation
          </small>
        </div>
      </div>
      <ActualTimeRecords
        data={data}
        date={date}
        now={now}
        onChange={onChange}
      />
      <div className="history-grid">
        <section className="surface history-timeline">
          <div className="section-title">
            <h2>Timer estimates</h2>
            <span className="badge">
              {new Date(date + "T12:00").toLocaleDateString(undefined, {
                month: "short",
                day: "numeric",
              })}
            </span>
          </div>
          <p className="mb-4 text-xs leading-relaxed text-[var(--muted)]">
            Timer intervals and legacy corrections are preserved here. They are
            not proof of work and do not count as confirmed time until you
            report them.
          </p>
          {summary.records.length ? (
            summary.records.map((r) => (
              <article className="history-row" key={r.activity.id}>
                <div className="history-time">
                  {formatTime(r.start)}
                  <span>{formatTime(r.end)}</span>
                </div>
                <span
                  className="timeline-dot"
                  style={{
                    background: data.categories.find(
                      (c) => c.id === r.activity.categoryId,
                    )?.color,
                  }}
                />
                <div className="history-content">
                  <div className="history-record-heading">
                    <h3>{r.activity.name}</h3>
                    <span
                      className={`badge ${r.activity.status === "finished" ? "success" : ""}`}
                    >
                      {r.activity.status === "finished"
                        ? "Finished"
                        : r.activity.status === "expired"
                          ? "Time ended"
                          : r.activity.status}
                    </span>
                  </div>
                  <div className="record-meta">
                    <select
                      aria-label={`Category for ${r.activity.name}`}
                      value={r.activity.categoryId}
                      onChange={(e) => categorize(r.activity, e.target.value)}
                    >
                      {data.categories.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                    <span>{formatDuration(r.durationMs)}</span>
                    {pending.find((p) => p.activity.id === r.activity.id) && (
                      <button
                        className="text-button"
                        onClick={() =>
                          onReport(
                            r.activity.id,
                            pending.find(
                              (p) => p.activity.id === r.activity.id,
                            )!.through,
                          )
                        }
                      >
                        Report actual time
                      </button>
                    )}
                    {r.manuallyCorrected && (
                      <span className="corrected-mark">
                        <Pencil size={11} /> Corrected
                      </span>
                    )}
                    <button
                      className="text-button"
                      disabled={r.activity.status === "running"}
                      title={
                        r.activity.status === "running"
                          ? "Pause the activity before correcting it"
                          : undefined
                      }
                      onClick={() => {
                        setEditing(r.activity);
                        setCorrection(
                          String(
                            Math.round(
                              ((r.activity.correctedMs ??
                                r.activity.elapsedMs) /
                                60000) *
                                100,
                            ) / 100,
                          ),
                        );
                      }}
                    >
                      <Pencil size={13} /> Correct
                    </button>
                  </div>
                </div>
              </article>
            ))
          ) : (
            <div className="empty-state">
              <Clock3 size={34} />
              <h3>Your story starts with a session.</h3>
              <p>
                Timers you start will appear here as estimates awaiting your
                report.
              </p>
            </div>
          )}
        </section>
        <aside className="surface category-summary">
          <div className="section-title">
            <h2>Confirmed time by category</h2>
          </div>
          {confirmed.categories.filter((c) => c.durationMs > 0).length ? (
            confirmed.categories
              .filter((c) => c.durationMs > 0)
              .map((c) => (
                <div className="category-total" key={c.id}>
                  <span
                    className="category-dot"
                    style={{ background: c.color }}
                  />
                  <span>{c.name}</span>
                  <strong>{formatDuration(c.durationMs)}</strong>
                </div>
              ))
          ) : (
            <p className="muted">
              Your categories will appear when you confirm actual time.
            </p>
          )}
          <div className="privacy-note">
            <CheckCircle2 size={17} />
            <p>
              Based on your confirmed reports. Sobs doesn’t monitor apps or
              screen time.
            </p>
          </div>
        </aside>
      </div>
      {editing && (
        <Modal title="Correct timer estimate" onClose={() => setEditing(null)}>
          <p className="modal-intro">
            Update the timer estimate for <strong>{editing.name}</strong>.
            Corrections are marked in your history. For sessions crossing
            midnight, time is distributed across the original dates. This does
            not change confirmed actual records; use Edit above for those.
          </p>
          <label className="field">
            Recorded minutes
            <input
              type="number"
              min="0"
              max="10080"
              step="0.01"
              value={correction}
              onChange={(e) => setCorrection(e.target.value)}
            />
          </label>
          <div className="modal-actions">
            <button
              className="button secondary"
              onClick={() => setEditing(null)}
            >
              Cancel
            </button>
            <button
              className="button primary"
              onClick={correct}
              disabled={
                correction === "" ||
                !Number.isFinite(Number(correction)) ||
                Number(correction) < 0 ||
                Number(correction) > 10080
              }
            >
              Save correction
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
