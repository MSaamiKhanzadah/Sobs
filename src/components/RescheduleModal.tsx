import { useState } from "react";
import { CalendarDays, Check, LockKeyhole } from "lucide-react";
import type { Activity, AppData, Occurrence } from "../types";
import {
  conflictsFor,
  dateAt,
  editScheduleOccurrence,
  formatTime,
  localDate,
  makeSchedule,
  occurrencesForDate,
  resolveRecurringConflict,
  timeOf,
  updateOverride,
} from "../lib/schedule";
import { finishActivity, remainingMs } from "../lib/timer";
import Modal from "./Modal";

interface Pending {
  working: AppData;
  conflicts: Occurrence[];
  index: number;
}
export default function RescheduleModal({
  activity,
  data,
  onChange,
  onClose,
}: {
  activity: Activity;
  data: AppData;
  onChange: (d: AppData) => void;
  onClose: () => void;
}) {
  const original = activity.scheduleKey
    ? occurrencesForDate(data, activity.scheduleKey.slice(-10)).find(
        (o) => o.key === activity.scheduleKey,
      )
    : undefined;
  const [date, setDate] = useState(localDate(Date.now() + 30 * 60000));
  const [time, setTime] = useState(timeOf(Date.now() + 30 * 60000));
  const [duration, setDuration] = useState(
    String(Math.max(5, Math.ceil(remainingMs(activity) / 60000))),
  );
  const [error, setError] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [moveTime, setMoveTime] = useState("");
  const commit = (working: AppData) => {
    onChange({
      ...data,
      schedules: working.schedules,
      overrides: working.overrides,
      activities: finishActivity(data, activity.id).activities,
    });
    onClose();
  };
  const prepare = () => {
    if (
      !date ||
      !time ||
      !Number.isFinite(Number(duration)) ||
      Number(duration) < 1 ||
      Number(duration) > 1440
    ) {
      setError(
        "Choose a date, start time, and duration from 1 to 1,440 minutes.",
      );
      return;
    }
    let working = data;
    let id: string;
    if (original) {
      const edited = editScheduleOccurrence(data, original, {
        name: activity.name,
        date,
        startTime: time,
        durationMin: Number(duration),
      });
      id = edited.id;
      working = updateOverride(edited.data, `${id}:${date}`, {
        completed: false,
      });
    } else {
      const item = makeSchedule(
        {
          name: activity.name,
          date,
          startTime: time,
          durationMin: Number(duration),
        },
        activity.categoryId,
      );
      working = { ...working, schedules: [...working.schedules, item] };
      id = item.id;
    }
    const candidate = occurrencesForDate(working, date).find(
      (o) => o.id === id,
    )!;
    const conflicts = conflictsFor(working, candidate);
    setError("");
    if (conflicts.length) {
      setPending({ working, conflicts, index: 0 });
      setMoveTime(timeOf(candidate.end));
    } else commit(working);
  };
  const resolve = (action: "move" | "skip" | "keep") => {
    if (!pending) return;
    try {
      const o = pending.conflicts[pending.index];
      const working = resolveRecurringConflict(
        pending.working,
        o,
        action,
        moveTime,
      );
      if (action === "move") {
        const moved = occurrencesForDate(working, o.date).find(
          (x) => x.key === o.key,
        );
        if (moved && conflictsFor(working, moved).length)
          throw new Error(
            "That time overlaps another activity. Choose an open time.",
          );
      }
      setError("");
      if (pending.index + 1 < pending.conflicts.length)
        setPending({ ...pending, working, index: pending.index + 1 });
      else commit(working);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const conflict = pending?.conflicts[pending.index];
  return (
    <Modal
      title={pending ? "Resolve this overlap" : "Make time for it later"}
      onClose={onClose}
    >
      {conflict ? (
        <>
          <p className="modal-intro">
            <strong>{conflict.name}</strong> is planned at{" "}
            {formatTime(conflict.start)} on {conflict.date}. Choose what happens
            to that occurrence. Other dates stay in place.
          </p>
          {!conflict.fixed ? (
            <div className="my-[20px] flex items-end gap-[12px] [&_.field]:m-0 [&_.field]:flex-1 [&_button]:min-h-[42px] [&_button]:shrink-0 schedule-mobile:flex-col schedule-mobile:items-stretch schedule-mobile:[&_button]:self-start">
              <label className="field">
                Move it to
                <input
                  type="time"
                  value={moveTime}
                  onChange={(e) => setMoveTime(e.target.value)}
                />
              </label>
              <button
                className="button secondary"
                onClick={() => resolve("move")}
              >
                Move for this day
              </button>
            </div>
          ) : (
            <p className="field-help">
              <LockKeyhole size={14} /> This is a fixed commitment. Edit it
              explicitly in your schedule to move it.
            </p>
          )}
          <div className="modal-actions">
            <button
              className="button secondary"
              onClick={() => resolve("skip")}
            >
              Skip for this day
            </button>
            <button className="button primary" onClick={() => resolve("keep")}>
              Keep both
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="modal-intro">
            Choose a new time for <strong>{activity.name}</strong>. Your current
            session is recorded when you confirm.{" "}
            {original?.repeat !== "none" && original
              ? "Only this occurrence changes. The recurring series stays in place."
              : ""}
          </p>
          {original?.fixed && (
            <p className="field-help">
              This is a fixed commitment. You’re explicitly choosing a new time
              for this occurrence.
            </p>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              prepare();
            }}
          >
            <div className="form-grid">
              <label className="field">
                Date
                <input
                  type="date"
                  required
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
              </label>
              <label className="field">
                Start time
                <input
                  type="time"
                  required
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                />
              </label>
            </div>
            <label className="field">
              Duration in minutes
              <input
                type="number"
                min="1"
                max="1440"
                required
                value={duration}
                onChange={(e) => setDuration(e.target.value)}
              />
            </label>
            <div className="modal-actions">
              <button
                className="button secondary"
                type="button"
                onClick={onClose}
              >
                Cancel
              </button>
              <button
                className="button primary"
                disabled={dateAt(date, time) <= Date.now()}
              >
                <CalendarDays size={16} /> Confirm new time <Check size={15} />
              </button>
            </div>
            {dateAt(date, time) <= Date.now() && (
              <p className="field-help">Choose a time in the future.</p>
            )}
          </form>
        </>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}
