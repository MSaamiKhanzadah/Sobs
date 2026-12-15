import { useEffect, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Edit3,
  LockKeyhole,
  MoreHorizontal,
  Play,
  Plus,
  Repeat2,
  Trash2,
} from "lucide-react";
import type { AppData, Occurrence, Repeat, ScheduleItem } from "../types";
import {
  conflictsFor,
  dateAt,
  durationFromTimes,
  editScheduleOccurrence,
  formatTime,
  localDate,
  getDailyPlan,
  firstOccurrenceForSeries,
  occurrencesForDate,
  resolveRecurringConflict,
  seriesConflicts,
  shiftDate,
  timeOf,
  updateOverride,
} from "../lib/schedule";
import Modal from "./Modal";
import ClockTimeInput from "./ClockTimeInput";
import {
  preferredConflictTarget,
  scheduleStamp,
} from "../lib/schedule-changes";

interface Props {
  data: AppData;
  now: number;
  onChange: (data: AppData) => void;
  onStart: (occurrence: Occurrence) => void;
  date: string;
  onDateChange: (date: string) => void;
  planningStart?: { time: string; token: number };
  onPlanningStartHandled?: () => void;
}
interface Editor {
  original?: Occurrence;
  scope: "occurrence" | "series";
  name: string;
  date: string;
  startTime: string;
  endTime: string;
  durationMin: number;
  repeat: Repeat;
  endDate: string;
  weekdays: number[];
  categoryId: string;
  fixed: boolean;
}
interface Pending {
  stamp: string;
  data: AppData;
  conflicts: Occurrence[];
  index: number;
  candidateKey: string;
}
const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const repeatLabel = {
  none: "One time",
  daily: "Every day",
  weekdays: "Weekdays",
  weekends: "Weekends",
  weekly: "Weekly",
  custom: "Selected days",
};
export default function Schedule({
  data,
  now,
  onChange,
  onStart,
  date,
  onDateChange,
  planningStart,
  onPlanningStartHandled,
}: Props) {
  const [editor, setEditor] = useState<Editor | null>(null);
  const [deleting, setDeleting] = useState<Occurrence | null>(null);
  const [confirmActivity, setConfirmActivity] = useState<{
    target: Occurrence;
    action: "skip" | "complete";
  } | null>(null);
  const [deleteSeries, setDeleteSeries] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [moveTime, setMoveTime] = useState("");
  const [error, setError] = useState("");
  const [menu, setMenu] = useState<string | null>(null);
  const plan = getDailyPlan(data, date);
  const occurrences = plan.occurrences;
  const entries = [
    ...occurrences.map((occurrence) => ({
      kind: "activity" as const,
      start: Math.max(plan.start, occurrence.start),
      occurrence,
    })),
    ...plan.gaps.map((gap) => ({ kind: "gap" as const, ...gap })),
  ].sort((a, b) => a.start - b.start);
  const durationLabel = (ms: number) => {
    const minutes = Math.round(ms / 60000);
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  };
  const gapLabel = (start: number, end: number) =>
    `${start === plan.start ? "00:00" : formatTime(start)}–${end === plan.end ? "24:00" : formatTime(end)}`;
  const today = localDate(now);
  const weekStart = shiftDate(
    date,
    -((new Date(dateAt(date, "12:00")).getDay() + 6) % 7),
  );
  const openNew = (startTime?: string) => {
    setError("");
    const suggestedStart = Math.ceil((now + 15 * 60000) / 900000) * 900000;
    const fallback =
      date === today
        ? timeOf(localDate(suggestedStart) === date ? suggestedStart : now)
        : "09:00";
    setEditor({
      scope: "series",
      name: "",
      date,
      startTime: startTime ?? fallback,
      endTime: timeOf(dateAt(date, startTime ?? fallback) + 30 * 60000),
      durationMin: 30,
      repeat: "none",
      endDate: "",
      weekdays: [1, 2, 3, 4, 5],
      categoryId: data.categories[0]?.id ?? "other",
      fixed: false,
    });
  };
  useEffect(() => {
    if (planningStart) {
      openNew(planningStart.time);
      onPlanningStartHandled?.();
    }
  }, [planningStart?.token]);
  const openEdit = (o: Occurrence, offset = 0) => {
    setMenu(null);
    setError("");
    setEditor({
      original: o,
      scope: o.repeat === "none" ? "series" : "occurrence",
      name: o.name,
      date: localDate(o.start + offset * 60000),
      startTime: timeOf(o.start + offset * 60000),
      endTime: timeOf(o.end + offset * 60000),
      durationMin: o.durationMin,
      repeat: o.repeat,
      endDate: o.endDate ?? "",
      weekdays: [...o.weekdays],
      categoryId: o.categoryId,
      fixed: o.fixed,
    });
  };
  const commit = (next: AppData) => {
    if (pending && pending.stamp !== scheduleStamp(data)) {
      setPending(null);
      setError(
        "The schedule changed while you were choosing. Review and save again.",
      );
      return;
    }
    // Preserve timer/history updates that happened while a conflict dialog was open.
    const reminders = data.reminders.filter((r) => {
      const day = r.key.slice(-10);
      const before = occurrencesForDate(data, day).find((o) => o.key === r.key);
      const after = occurrencesForDate(next, day).find((o) => o.key === r.key);
      return (
        before &&
        after &&
        before.start === after.start &&
        before.end === after.end
      );
    });
    onChange({
      ...data,
      schedules: next.schedules,
      overrides: next.overrides,
      reminders,
    });
    setEditor(null);
    setPending(null);
    setError("");
  };
  const save = () => {
    if (!editor) return;
    let durationMin: number;
    try {
      durationMin = durationFromTimes(
        editor.date,
        editor.startTime,
        editor.endTime,
      );
    } catch (e) {
      setError((e as Error).message);
      return;
    }
    if (!editor.name.trim()) {
      setError("Give this activity a name.");
      return;
    }
    if (
      !Number.isFinite(durationMin) ||
      durationMin < 1 ||
      durationMin > 1440
    ) {
      setError("Duration must be between 1 and 1,440 minutes.");
      return;
    }
    if (editor.repeat === "custom" && !editor.weekdays.length) {
      setError("Choose at least one day for this activity.");
      return;
    }
    if (editor.endDate && editor.endDate < editor.date) {
      setError("The recurrence end date must be on or after its start date.");
      return;
    }
    let next = data;
    let id = editor.original?.id ?? crypto.randomUUID();
    if (editor.original && editor.scope === "occurrence") {
      try {
        const edited = editScheduleOccurrence(data, editor.original, {
          name: editor.name.trim(),
          date: editor.date,
          startTime: editor.startTime,
          durationMin,
        });
        next = edited.data;
        id = edited.id;
      } catch (e) {
        setError(
          e instanceof Error ? e.message : "Could not edit this occurrence.",
        );
        return;
      }
    } else {
      const source: ScheduleItem = {
        id,
        name: editor.name.trim(),
        date: editor.date,
        startTime: editor.startTime,
        durationMin,
        repeat: editor.repeat,
        weekdays: editor.weekdays,
        categoryId: editor.categoryId,
        fixed: editor.fixed,
        endTime: editor.endTime,
        ...(editor.repeat !== "none" && editor.endDate
          ? { endDate: editor.endDate }
          : {}),
      };
      next = {
        ...data,
        schedules: [...data.schedules.filter((s) => s.id !== id), source],
      };
      // Editing the full series starts from the original series anchor and respects existing exceptions.
      if (editor.original && editor.scope === "series") {
        next = {
          ...next,
          overrides: next.overrides.map((o) =>
            o.key === editor.original!.key
              ? {
                  key: o.key,
                  ...(o.completed !== undefined
                    ? { completed: o.completed }
                    : {}),
                  ...(o.skipped !== undefined ? { skipped: o.skipped } : {}),
                }
              : o,
          ),
        };
      }
    }
    const candidateDate = editor.original?.date ?? editor.date;
    if (
      editor.scope === "series" &&
      !firstOccurrenceForSeries({ ...next, overrides: [] }, id)
    ) {
      setError(
        "Choose repeat days and an end date that include at least one occurrence.",
      );
      return;
    }
    const candidate =
      occurrencesForDate(next, candidateDate).find((o) => o.id === id) ??
      occurrencesForDate(next, editor.date).find((o) => o.id === id);
    const rawConflicts =
      editor.scope === "series" && editor.repeat !== "none"
        ? seriesConflicts(next, id, editor.date > today ? editor.date : today)
        : candidate
          ? conflictsFor(next, candidate)
          : [];
    const conflicts = rawConflicts.map((other) => {
      const own =
        conflictsFor(next, other).find((o) => o.id === id) ?? candidate;
      return own ? preferredConflictTarget(own, other) : other;
    });
    const uniqueConflicts = [
      ...new Map(conflicts.map((o) => [o.key, o])).values(),
    ];
    if (uniqueConflicts.length) {
      setPending({
        stamp: scheduleStamp(data),
        data: next,
        conflicts: uniqueConflicts,
        index: 0,
        candidateKey: candidate?.key ?? `${id}:${editor.date}`,
      });
      setMoveTime(candidate ? timeOf(candidate.end) : editor.startTime);
      setError("");
    } else commit(next);
  };
  const resolve = (action: "move" | "skip" | "keep") => {
    if (!pending) return;
    const conflict = pending.conflicts[pending.index];
    let next = pending.data;
    try {
      next = resolveRecurringConflict(next, conflict, action, moveTime);
      if (action === "move") {
        const moved = occurrencesForDate(next, conflict.date).find(
          (o) => o.key === conflict.key,
        );
        if (moved && conflictsFor(next, moved).length) {
          setError(
            "That time overlaps another activity. Choose an open time or keep both explicitly.",
          );
          return;
        }
      }
      if (pending.index + 1 < pending.conflicts.length) {
        setPending({ ...pending, data: next, index: pending.index + 1 });
        setError("");
      } else commit(next);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not update this occurrence.",
      );
    }
  };
  const deleteActivity = () => {
    if (!deleting) return;
    if (deleting.repeat !== "none" && !deleteSeries)
      onChange(updateOverride(data, deleting.key, { skipped: true }));
    else
      onChange({
        ...data,
        schedules: data.schedules.filter((s) => s.id !== deleting.id),
        overrides: data.overrides.filter(
          (o) => !o.key.startsWith(`${deleting.id}:`),
        ),
      });
    setDeleting(null);
    setDeleteSeries(false);
  };
  return (
    <div className="schedule-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">A LITTLE STRUCTURE, MORE POSSIBILITY</p>
          <h1>
            Your schedule<span className="heading-dot">.</span>
          </h1>
          <p>Make room for what matters, one day at a time.</p>
        </div>
        <button className="button primary" onClick={() => openNew()}>
          <Plus size={17} /> Add activity
        </button>
      </header>
      <div className="mt-[28px] px-[28px] py-[25px] schedule-mobile:px-[14px] schedule-mobile:py-[19px] surface">
        <div className="flex items-center justify-between gap-[15px] [&>div]:flex [&>div]:items-center [&>div]:gap-[10px] [&>div.date-controls]:gap-[5px] [&_h2]:m-0 [&_h2]:text-[17px] [&_h2]:tracking-[-0.4px] schedule-mobile:items-start schedule-mobile:flex-wrap schedule-mobile:[&>div]:gap-[5px] schedule-mobile:[&_h2]:text-[15px]">
          <div>
            <CalendarDays size={19} />
            <h2>
              {new Date(dateAt(date, "12:00")).toLocaleDateString([], {
                month: "long",
                year: "numeric",
              })}
            </h2>
          </div>
          <div className="date-controls flex items-center gap-[5px] schedule-mobile:flex-wrap">
            <button
              className="button ghost"
              onClick={() => onDateChange(today)}
            >
              Today
            </button>
            <button
              className="icon-button"
              aria-label="Previous day"
              onClick={() => onDateChange(shiftDate(date, -1))}
            >
              <ChevronLeft size={19} />
            </button>
            <button
              className="icon-button"
              aria-label="Next day"
              onClick={() => onDateChange(shiftDate(date, 1))}
            >
              <ChevronRight size={19} />
            </button>
            <label className="[&_input]:max-w-[144px] [&_input]:rounded-[8px] [&_input]:border [&_input]:border-[var(--border)] [&_input]:bg-[var(--bg)] [&_input]:p-[7px] [&_input]:text-[12px] [&_input]:text-[var(--text)]">
              <span className="sr-only">Choose date</span>
              <input
                aria-label="Schedule date"
                type="date"
                value={date}
                onChange={(e) => e.target.value && onDateChange(e.target.value)}
              />
            </label>
          </div>
        </div>
        <div className="mt-[24px] grid grid-cols-7 gap-[8px] schedule-mobile:mt-[19px] schedule-mobile:gap-[3px]">
          {Array.from({ length: 7 }, (_, i) => shiftDate(weekStart, i)).map(
            (d) => (
              <button
                key={d}
                className={`flex cursor-pointer flex-col items-center gap-[9px] rounded-[13px] border-0 bg-transparent px-[5px] pt-[13px] pb-[7px] text-[var(--muted)] transition-[background] duration-150 ease-[ease] [&:hover:not(.selected)]:bg-[var(--bg)] [&_strong]:text-[21px] [&_strong]:font-[550] [&_strong]:text-[var(--text)] [&>span]:text-[12px] [&.selected]:bg-[var(--accent)] [&.selected]:text-[var(--accent-contrast)] [&.selected_strong]:text-[var(--accent-contrast)] [&_i]:size-[4px] [&_i]:rounded-full [&_i]:bg-transparent [&_i.has-plans]:bg-[var(--muted)] [&.selected_i.has-plans]:bg-current [&.is-today:not(.selected)_strong]:text-[var(--accent)] schedule-mobile:pt-[12px] schedule-mobile:[&_strong]:text-[19px] ${d === date ? "selected" : ""} ${d === today ? "is-today" : ""}`}
                onClick={() => onDateChange(d)}
              >
                <span>{days[new Date(dateAt(d, "12:00")).getDay()]}</span>
                <strong>{new Date(dateAt(d, "12:00")).getDate()}</strong>
                <i
                  className={
                    occurrencesForDate(data, d).length ? "has-plans" : ""
                  }
                />
              </button>
            ),
          )}
        </div>
      </div>
      <div className="mt-[31px] mb-[23px] flex items-center justify-between gap-[15px] [&>div]:flex [&>div]:flex-col [&>div]:items-start [&>div]:gap-[6px] [&_h2]:m-0 [&_h2]:text-[20px] [&_h2]:tracking-[-0.5px] [&_span]:text-[12px] [&_span]:text-[var(--muted)] schedule-mobile:items-start schedule-mobile:[&>.button]:max-w-[150px] schedule-mobile:[&>.button]:pr-0 schedule-mobile:[&>.button]:text-left schedule-mobile:[&>.button]:text-[11px]">
        <div>
          <h2>
            {date === today
              ? "Today’s plan"
              : new Date(dateAt(date, "12:00")).toLocaleDateString([], {
                  weekday: "long",
                  month: "short",
                  day: "numeric",
                })}
          </h2>
          <span>
            {occurrences.length}{" "}
            {occurrences.length === 1 ? "activity" : "activities"}{" "}
            <span aria-hidden="true">·</span> {durationLabel(plan.scheduledMs)}{" "}
            scheduled · {durationLabel(plan.unscheduledMs)} unscheduled
          </span>
        </div>
        <button className="button ghost" onClick={() => openNew()}>
          <Plus size={15} /> Plan remaining time
        </button>
      </div>
      <div
        className="day-overview mb-[24px] px-[20px] py-[18px] [&_p]:text-[11px] [&_p]:text-[var(--muted)] surface"
        aria-label="Full day from midnight to midnight"
      >
        <div className="flex justify-between text-[10px] text-[var(--muted)]">
          <span>00:00</span>
          <span>06:00</span>
          <span>12:00</span>
          <span>18:00</span>
          <span>24:00</span>
        </div>
        <div className="relative my-[10px] h-[14px] overflow-hidden rounded-[5px] bg-[var(--soft)] [&_span]:absolute [&_span]:inset-y-0 [&_span]:border-r [&_span]:border-[var(--surface)] [&_span]:bg-[var(--accent)] [&_span]:opacity-[0.65]">
          {occurrences.map((o) => (
            <span
              key={o.key}
              title={o.name}
              style={{
                left: `${((Math.max(o.start, plan.start) - plan.start) / (plan.end - plan.start)) * 100}%`,
                width: `${((Math.min(o.end, plan.end) - Math.max(o.start, plan.start)) / (plan.end - plan.start)) * 100}%`,
              }}
            />
          ))}
        </div>
        <p>
          Unscheduled time is yours to use however you choose.{" "}
          {plan.end - plan.start !== 86400000
            ? "This date includes a daylight-saving clock change."
            : ""}
        </p>
      </div>
      {occurrences.length === 0 ? (
        <div className="px-[24px] py-[58px] text-center [&_.empty-icon]:mx-auto [&_.empty-icon]:mb-[18px] [&_h3]:text-[19px] [&_h3]:tracking-[-0.5px] [&_p]:mx-auto [&_p]:mt-[10px] [&_p]:mb-[24px] [&_p]:max-w-[370px] [&_p]:text-[13px] [&_p]:leading-[1.7] [&_p]:text-[var(--muted)] schedule-mobile:px-[19px] schedule-mobile:py-[40px] surface">
          <div className="empty-icon">
            <CalendarDays size={29} />
          </div>
          <h3>A little room to make a plan.</h3>
          <p>
            00:00–24:00 is unscheduled. Start with one thing you want to make
            time for.
          </p>
          <button className="button primary" onClick={() => openNew()}>
            <Plus size={17} /> Plan your first activity
          </button>
        </div>
      ) : (
        <div className="relative before:absolute before:top-[21px] before:bottom-[20px] before:left-[94px] before:w-px before:bg-[var(--border)] before:content-[''] schedule-mobile:before:left-[70px]">
          {entries.map((entry) => {
            if (entry.kind === "gap")
              return (
                <button
                  key={`gap:${entry.start}`}
                  className="ml-[130px] flex cursor-pointer items-center gap-[7px] border-0 bg-transparent pt-[4px] pb-[17px] text-left text-[11px] leading-[1.6] text-[var(--muted)] [&:hover]:text-[var(--accent)] schedule-mobile:ml-[90px]"
                  onClick={() => openNew(timeOf(entry.start))}
                >
                  <Plus size={13} />
                  {gapLabel(entry.start, entry.end)} ·{" "}
                  {durationLabel(entry.end - entry.start)} unscheduled
                </button>
              );
            const o = entry.occurrence;
            const session = data.activities
              .slice()
              .reverse()
              .find((a) => a.scheduleKey === o.key);
            const category = data.categories.find((c) => c.id === o.categoryId);
            const conflicts = conflictsFor(data, o);
            const isDue =
              date === today && o.start <= now && o.end > now && !o.completed;

            return (
              <div key={o.key}>
                <div className="relative mb-[14px] grid grid-cols-[80px_29px_minmax(0,1fr)] items-start schedule-mobile:grid-cols-[61px_19px_minmax(0,1fr)]">
                  <div className="flex flex-col gap-[6px] pt-[19px] [&_strong]:text-[12px] [&_strong]:font-semibold [&_span]:text-[11px] [&_span]:text-[var(--muted)] schedule-mobile:[&_strong]:text-[10px] schedule-mobile:[&_span]:text-[10px]">
                    <strong>
                      {o.start < plan.start ? "00:00" : formatTime(o.start)}
                    </strong>
                    <span>
                      {o.end >= plan.end ? "24:00" : formatTime(o.end)}
                    </span>
                  </div>
                  <div
                    className={`relative mt-[23px] ml-[10px] box-border size-[9px] rounded-full border-2 border-[var(--muted)] bg-[var(--bg)] [&.complete]:mt-[21px] [&.complete]:ml-[7px] [&.complete]:grid [&.complete]:size-[15px] [&.complete]:place-items-center [&.complete]:border-[var(--accent)] [&.complete]:bg-[var(--accent)] [&.complete]:text-white schedule-mobile:ml-[5px] schedule-mobile:[&.complete]:ml-[2px] ${o.completed ? "complete" : ""}`}
                  >
                    {o.completed ? <Check size={10} /> : null}
                  </div>
                  <article
                    className={`schedule-activity flex min-h-[90px] items-center justify-between gap-[15px] border-l-[3px] px-[22px] py-[21px] [&.completed_h3]:text-[var(--muted)] [&.completed_h3]:line-through [&.is-due]:shadow-[0_0_0_1px_var(--accent)] [&_h3]:mt-0 [&_h3]:mb-[9px] [&_h3]:text-[15px] [&_h3]:font-semibold [&_h3]:tracking-[-0.2px] schedule-mobile:gap-[5px] schedule-mobile:px-[12px] schedule-mobile:py-[17px] schedule-mobile:[&_h3]:text-[14px] surface ${o.completed ? "completed" : ""} ${isDue ? "is-due" : ""}`}
                    style={{
                      borderLeftColor: category?.color ?? "var(--accent)",
                    }}
                  >
                    <div className="schedule-activity-main">
                      <div className="flex flex-wrap items-center gap-[12px] [&_.badge]:mb-[9px] [&_.badge]:text-[10px] schedule-mobile:gap-[5px] schedule-mobile:[&_.badge]:text-[9px]">
                        <h3>{o.name}</h3>
                        {isDue && <span className="badge live-badge">Now</span>}
                        {session && !o.completed && (
                          <span className="badge">
                            {session.status === "running"
                              ? "Running"
                              : session.status === "paused"
                                ? "Paused"
                                : session.status === "expired"
                                  ? "Timer ended"
                                  : "Recorded"}
                          </span>
                        )}
                        {o.end <= now && !o.completed && (
                          <span className="badge">
                            {data.activities.some(
                              (a) => a.scheduleKey === o.key,
                            )
                              ? "Completion pending"
                              : "Not started"}
                          </span>
                        )}
                        {o.start < plan.start && (
                          <span className="badge">From previous day</span>
                        )}
                        {o.end > plan.end && (
                          <span className="badge">Continues next day</span>
                        )}
                        {o.completed && (
                          <span className="badge">Completed</span>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-[14px] text-[11px] text-[var(--muted)] [&>span]:inline-flex [&>span]:items-center [&>span]:gap-[5px] [&_i]:size-[6px] [&_i]:rounded-full schedule-mobile:gap-[7px] schedule-mobile:text-[10px]">
                        <span>
                          <Clock3 size={13} />
                          {o.durationMin} min
                        </span>
                        {category && (
                          <span>
                            <i style={{ background: category.color }} />
                            {category.name}
                          </span>
                        )}
                        {o.repeat !== "none" && (
                          <span>
                            <Repeat2 size={13} />
                            {repeatLabel[o.repeat]}
                          </span>
                        )}
                        {!o.fixed && <span>Flexible</span>}
                        {o.fixed && (
                          <span>
                            <LockKeyhole size={12} />
                            Fixed
                          </span>
                        )}
                        {conflicts.length > 0 && (
                          <span className="text-[#b47431]">Overlapping</span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-[5px] schedule-mobile:gap-0 schedule-mobile:[&_.icon-button]:w-[28px]">
                      {!o.completed && (
                        <button
                          className="icon-button start-scheduled"
                          title="Start activity"
                          aria-label={`Start ${o.name}`}
                          onClick={() => onStart(o)}
                        >
                          <Play size={16} />
                        </button>
                      )}
                      <div className="relative">
                        <button
                          className="icon-button"
                          aria-label={`Options for ${o.name}`}
                          aria-expanded={menu === o.key}
                          onClick={() => setMenu(menu === o.key ? null : o.key)}
                        >
                          <MoreHorizontal size={20} />
                        </button>
                        {menu === o.key && (
                          <div className="absolute top-[35px] right-0 z-[12] w-[210px] p-[6px] text-[var(--text)] shadow-[0_10px_35px_#0002] [&_button]:flex [&_button]:w-full [&_button]:cursor-pointer [&_button]:items-center [&_button]:gap-[9px] [&_button]:rounded-[6px] [&_button]:border-0 [&_button]:bg-transparent [&_button]:p-[10px] [&_button]:text-left [&_button]:text-[12px] [&_button:hover]:bg-[var(--bg)] surface">
                            <button onClick={() => openEdit(o)}>
                              <Edit3 size={15} /> Edit activity
                            </button>
                            <button onClick={() => openEdit(o, -15)}>
                              <ArrowUp size={15} /> Move 15 min earlier
                            </button>
                            <button onClick={() => openEdit(o, 15)}>
                              <ArrowDown size={15} /> Move 15 min later
                            </button>
                            <button
                              onClick={() => {
                                if (!o.completed) {
                                  setConfirmActivity({
                                    target: o,
                                    action: "complete",
                                  });
                                  setMenu(null);
                                  return;
                                }
                                onChange(
                                  updateOverride(data, o.key, {
                                    completed: !o.completed,
                                  }),
                                );
                                setMenu(null);
                              }}
                            >
                              <Check size={15} />
                              {o.completed
                                ? "Mark unfinished"
                                : "Mark complete"}
                            </button>
                            <button
                              onClick={() => {
                                setConfirmActivity({
                                  target: o,
                                  action: "skip",
                                });
                                setMenu(null);
                              }}
                            >
                              Skip this occurrence
                            </button>
                            {o.start <= now && !o.completed && (
                              <button onClick={() => openEdit(o)}>
                                <Edit3 size={15} /> Reschedule
                              </button>
                            )}
                            <button
                              className="text-[#b34343]"
                              onClick={() => {
                                setDeleting(o);
                                setDeleteSeries(false);
                                setMenu(null);
                              }}
                            >
                              <Trash2 size={15} /> Delete activity
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </article>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <div className="flex items-center gap-[12px] px-[12px] py-[20px] text-[11px] text-[var(--muted)] [&_svg]:shrink-0 [&_p]:m-0 [&_p]:leading-[1.7] schedule-mobile:pl-0">
        <Repeat2 size={17} />
        <p>
          Plans can change. Recurring activities stay in place unless you choose
          to move or skip an occurrence.
        </p>
      </div>
      {editor && !pending && (
        <Modal
          title={editor.original ? "Edit activity" : "Add an activity"}
          onClose={() => setEditor(null)}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            {editor.original && editor.original.repeat !== "none" && (
              <label className="field">
                Apply changes to
                <select
                  className="input"
                  value={editor.scope}
                  onChange={(e) => {
                    const scope = e.target.value as Editor["scope"];
                    const source = data.schedules.find(
                      (s) => s.id === editor.original!.id,
                    );
                    setEditor({
                      ...editor,
                      scope,
                      date:
                        scope === "series"
                          ? (source?.date ?? editor.date)
                          : editor.original!.date,
                    });
                  }}
                >
                  <option value="occurrence">Only this occurrence</option>
                  <option value="series">The entire recurring series</option>
                </select>
              </label>
            )}
            <label className="field">
              Activity name
              <input
                className="input"
                autoFocus
                required
                maxLength={160}
                placeholder="What would you like to do?"
                value={editor.name}
                onChange={(e) => setEditor({ ...editor, name: e.target.value })}
              />
            </label>
            <div className="form-grid">
              <label className="field">
                {editor.scope === "series" && editor.repeat !== "none"
                  ? "Series starts"
                  : "Date"}
                <input
                  className="input"
                  type="date"
                  required
                  value={editor.date}
                  onChange={(e) =>
                    setEditor({ ...editor, date: e.target.value })
                  }
                />
              </label>
              <ClockTimeInput
                label="Start time"
                value={editor.startTime}
                onChange={(startTime) => setEditor({ ...editor, startTime })}
              />
            </div>
            {editor.original &&
              editor.scope === "occurrence" &&
              editor.date !== editor.original.date && (
                <p className="field-help">
                  This moves only the selected occurrence. It becomes a one-time
                  activity on the new date; the recurring series stays in place.
                </p>
              )}
            <div className="form-grid">
              <ClockTimeInput
                label="End time"
                value={editor.endTime}
                onChange={(endTime) => setEditor({ ...editor, endTime })}
              />
              <label className="field">
                Category
                <select
                  className="input"
                  disabled={!!editor.original && editor.scope === "occurrence"}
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
            </div>
            <p className="field-help">
              An end time at or before the start means the next day. Equal times
              plan a full day, up to 24 elapsed hours.
            </p>
            <label className="field">
              Repeats
              <select
                className="input"
                disabled={!!editor.original && editor.scope === "occurrence"}
                value={editor.repeat}
                onChange={(e) =>
                  setEditor({ ...editor, repeat: e.target.value as Repeat })
                }
              >
                <option value="none">Does not repeat</option>
                <option value="daily">Every day</option>
                <option value="weekdays">Weekdays (Mon–Fri)</option>
                <option value="weekends">Weekends (Sat–Sun)</option>
                <option value="weekly">
                  Weekly on the start date’s weekday
                </option>
                <option value="custom">Selected weekdays</option>
              </select>
            </label>
            {editor.repeat === "custom" && (
              <div
                className="-mt-[3px] mb-[18px] flex gap-[5px] [&_button]:flex-1 [&_button]:cursor-pointer [&_button]:rounded-[7px] [&_button]:border [&_button]:border-[var(--border)] [&_button]:bg-[var(--bg)] [&_button]:px-[2px] [&_button]:py-[9px] [&_button]:text-[11px] [&_button]:text-[var(--text)] [&_button.chosen]:border-[var(--accent)] [&_button.chosen]:bg-[var(--accent)] [&_button.chosen]:text-white"
                role="group"
                aria-label="Recurring days"
              >
                {days.map((day, index) => (
                  <button
                    className={editor.weekdays.includes(index) ? "chosen" : ""}
                    type="button"
                    disabled={
                      !!editor.original && editor.scope === "occurrence"
                    }
                    aria-pressed={editor.weekdays.includes(index)}
                    key={day}
                    onClick={() =>
                      setEditor({
                        ...editor,
                        weekdays: editor.weekdays.includes(index)
                          ? editor.weekdays.filter((d) => d !== index)
                          : [...editor.weekdays, index],
                      })
                    }
                  >
                    {day}
                  </button>
                ))}
              </div>
            )}
            {editor.repeat !== "none" && (
              <label className="field">
                Repeat until (optional)
                <input
                  type="date"
                  min={editor.date}
                  value={editor.endDate}
                  disabled={!!editor.original && editor.scope === "occurrence"}
                  onChange={(e) =>
                    setEditor({ ...editor, endDate: e.target.value })
                  }
                />
              </label>
            )}
            <label className="my-[20px] flex items-start gap-[10px] text-[13px] [&_input]:mt-[3px] [&_input]:accent-[var(--accent)] [&_small]:mt-[5px] [&_small]:block [&_small]:text-[11px] [&_small]:leading-[1.5] [&_small]:text-[var(--muted)]">
              <input
                type="checkbox"
                disabled={!!editor.original && editor.scope === "occurrence"}
                checked={editor.fixed}
                onChange={(e) =>
                  setEditor({ ...editor, fixed: e.target.checked })
                }
              />
              <span>
                Fixed commitment
                <small>Keep this time in place when rearranging plans.</small>
              </span>
            </label>
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <div className="modal-actions">
              <button
                className="button secondary"
                type="button"
                onClick={() => setEditor(null)}
              >
                Cancel
              </button>
              <button className="button primary" type="submit">
                {editor.original ? "Save changes" : "Add to schedule"}
              </button>
            </div>
          </form>
        </Modal>
      )}
      {pending && (
        <Modal
          title="These activities overlap"
          onClose={() => {
            setPending(null);
            setError("");
          }}
        >
          <p>
            <strong>{pending.conflicts[pending.index].name}</strong> is already
            planned for {formatTime(pending.conflicts[pending.index].start)}–
            {formatTime(pending.conflicts[pending.index].end)} on{" "}
            {new Date(
              pending.conflicts[pending.index].start,
            ).toLocaleDateString([], { month: "short", day: "numeric" })}
            .
          </p>
          <p className="muted">
            Choose what happens to this{" "}
            {pending.conflicts[pending.index].repeat !== "none"
              ? "recurring occurrence"
              : "activity"}
            . The rest of your schedule stays in place.
          </p>
          {!pending.conflicts[pending.index].fixed && (
            <div className="my-[20px] flex items-end gap-[12px] [&_.field]:m-0 [&_.field]:flex-1 [&_button]:min-h-[42px] [&_button]:shrink-0 schedule-mobile:flex-col schedule-mobile:items-stretch schedule-mobile:[&_button]:self-start">
              <label className="field">
                Move it for this day
                <input
                  className="input"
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
          )}
          {pending.conflicts[pending.index].fixed && (
            <p className="flex items-start gap-[9px] rounded-[8px] bg-[var(--bg)] p-[12px] text-[12px] [&_svg]:shrink-0">
              <LockKeyhole size={16} />
              Both commitments are fixed. Keep both explicitly, skip the named
              occurrence, or go back and edit a time. No commitment will be
              moved automatically.
            </p>
          )}
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <div className="mt-[22px] flex flex-wrap justify-end gap-[10px]">
            <button
              className="button secondary"
              onClick={() => resolve("skip")}
            >
              Skip for this day
            </button>
            <button className="button primary" onClick={() => resolve("keep")}>
              Keep both activities
            </button>
          </div>
          {editor?.scope === "series" && editor.repeat !== "none" && (
            <p className="mt-[20px] mr-0 mb-0 ml-0 text-[11px] text-[var(--muted)]">
              This shows the first overlapping date for each activity. Recurring
              plans may overlap again on later dates. Move and skip apply only
              to the displayed date; go back to edit the series time if needed.
            </p>
          )}
          <p className="mt-[20px] mr-0 mb-0 ml-0 text-[11px] text-[var(--muted)]">
            Conflict {pending.index + 1} of {pending.conflicts.length} · Changes
            are saved after all conflicts are resolved.
          </p>
        </Modal>
      )}
      {deleting && (
        <Modal
          title={`Delete ${deleting.name}?`}
          onClose={() => setDeleting(null)}
        >
          {deleting.repeat !== "none" ? (
            <label className="field">
              Delete
              <select
                className="input"
                value={deleteSeries ? "series" : "occurrence"}
                onChange={(e) => setDeleteSeries(e.target.value === "series")}
              >
                <option value="occurrence">Only this occurrence</option>
                <option value="series">The entire recurring series</option>
              </select>
            </label>
          ) : (
            <p>
              This removes the planned activity. Your recorded activity history
              is preserved.
            </p>
          )}
          <div className="modal-actions">
            <button
              className="button secondary"
              onClick={() => setDeleting(null)}
            >
              Cancel
            </button>
            <button className="button danger" onClick={deleteActivity}>
              Delete activity
            </button>
          </div>
        </Modal>
      )}
      {confirmActivity && (
        <Modal
          title={
            confirmActivity.action === "complete"
              ? "Was this activity actually completed?"
              : "Skip this occurrence?"
          }
          onClose={() => setConfirmActivity(null)}
        >
          <p>
            {confirmActivity.target.name} on {confirmActivity.target.date}.{" "}
            {confirmActivity.action === "complete"
              ? "Confirm only if you actually did it. This does not create tracked time."
              : "Only this occurrence is skipped. Recorded time and the recurring series are preserved."}
          </p>
          <div className="modal-actions">
            <button
              className="button secondary"
              onClick={() => setConfirmActivity(null)}
            >
              Cancel
            </button>
            <button
              className="button primary"
              onClick={() => {
                onChange(
                  updateOverride(
                    data,
                    confirmActivity.target.key,
                    confirmActivity.action === "complete"
                      ? { completed: true }
                      : { skipped: true },
                  ),
                );
                setConfirmActivity(null);
              }}
            >
              {confirmActivity.action === "complete"
                ? "Yes, I completed it"
                : "Skip occurrence"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
