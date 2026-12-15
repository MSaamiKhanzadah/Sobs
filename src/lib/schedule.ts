import type {
  AppData,
  Occurrence,
  OccurrenceOverride,
  ScheduleDraft,
  ScheduleItem,
} from "../types";

const pad = (n: number) => String(n).padStart(2, "0");
export function localDate(value: number | Date = new Date()): string {
  const d = new Date(value instanceof Date ? value.getTime() : value);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export function dateAt(date: string, time: string): number {
  const [year, month, day] = date.split("-").map(Number);
  const [hours, minutes] = time.split(":").map(Number);
  return new Date(year, month - 1, day, hours, minutes).getTime();
}
export function shiftDate(date: string, days: number): string {
  const d = new Date(dateAt(date, "12:00"));
  d.setDate(d.getDate() + days);
  return localDate(d);
}
export function formatTime(value: number | string): string {
  return new Date(
    typeof value === "string" ? dateAt(localDate(), value) : value,
  ).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
export function timeOf(value: number): string {
  const d = new Date(value);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** End times at or before the start belong to the following local date. */
export function durationFromTimes(
  date: string,
  startTime: string,
  endTime: string,
): number {
  const validTime = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !validTime.test(startTime) ||
    !validTime.test(endTime)
  )
    throw new Error("Choose a valid date, start time, and end time.");
  const start = dateAt(date, startTime);
  const endDate = endTime <= startTime ? shiftDate(date, 1) : date;
  const end = dateAt(endDate, endTime);
  if (
    !Number.isFinite(start) ||
    localDate(start) !== date ||
    timeOf(start) !== startTime ||
    timeOf(end) !== endTime
  )
    throw new Error(
      "That time does not exist on this local date. Choose another time.",
    );
  const minutes = (end - start) / 60000;
  if (minutes < 1 || minutes > 1440)
    throw new Error("An activity must last between one minute and 24 hours.");
  return minutes;
}

/** Occupied time is a union of intervals so overlapping plans never hide or double-count gaps. */
export function getDailyPlan(data: AppData, date: string) {
  const start = dateAt(date, "00:00");
  const end = dateAt(shiftDate(date, 1), "00:00");
  const occurrences = [-2, -1, 0]
    .flatMap((offset) => occurrencesForDate(data, shiftDate(date, offset)))
    .filter(
      (o) =>
        o.start < end &&
        (o.end > start || (o.durationMin === 0 && o.start === start)),
    )
    .sort((a, b) => a.start - b.start || a.name.localeCompare(b.name));
  const gaps: { start: number; end: number }[] = [];
  let cursor = start;
  for (const o of occurrences) {
    if (!o.durationMin) continue;
    const clippedStart = Math.max(start, o.start);
    if (clippedStart > cursor) gaps.push({ start: cursor, end: clippedStart });
    cursor = Math.max(cursor, Math.min(end, o.end));
  }
  if (cursor < end) gaps.push({ start: cursor, end });
  const unscheduledMs = gaps.reduce(
    (total, gap) => total + gap.end - gap.start,
    0,
  );
  return {
    start,
    end,
    occurrences,
    gaps,
    unscheduledMs,
    scheduledMs: end - start - unscheduledMs,
  };
}
/** A started/recorded occurrence belongs to the timer views, not the upcoming list. */
export function nextScheduledOccurrence(
  data: AppData,
  now = Date.now(),
): Occurrence | undefined {
  return getDailyPlan(data, localDate(now)).occurrences.find(
    (o) =>
      !o.completed &&
      o.end > now &&
      !data.activities.some((a) => a.scheduleKey === o.key),
  );
}

export function occurrencesForDate(data: AppData, date: string): Occurrence[] {
  const weekday = new Date(dateAt(date, "12:00")).getDay();
  return data.schedules
    .flatMap((item) => {
      if (
        date < item.date ||
        (item.endDate && date > item.endDate) ||
        (item.repeat === "none" && item.date !== date)
      )
        return [];
      if (item.repeat === "weekdays" && (weekday === 0 || weekday === 6))
        return [];
      if (item.repeat === "weekends" && weekday !== 0 && weekday !== 6)
        return [];
      if (
        item.repeat === "weekly" &&
        weekday !== new Date(dateAt(item.date, "12:00")).getDay()
      )
        return [];
      if (item.repeat === "custom" && !item.weekdays.includes(weekday))
        return [];
      const key = `${item.id}:${date}`;
      const override = data.overrides.find((o) => o.key === key);
      if (override?.skipped) return [];
      const startTime = override?.startTime ?? item.startTime;
      // New explicit clock ranges retain their local end time across DST; old elapsed-duration records remain unchanged.
      const baseEnd = item.endTime
        ? dateAt(
            item.endTime <= item.startTime ? shiftDate(date, 1) : date,
            item.endTime,
          )
        : undefined;
      const baseDuration =
        baseEnd === undefined
          ? item.durationMin
          : (baseEnd - dateAt(date, item.startTime)) / 60000;
      const durationMin = override?.durationMin ?? baseDuration;
      const start = dateAt(date, startTime);
      return [
        {
          ...item,
          date,
          ...(override?.remindBeforeMin !== undefined
            ? { remindBeforeMin: override.remindBeforeMin }
            : {}),
          name: override?.name ?? item.name,
          startTime,
          durationMin,
          key,
          start,
          end: start + durationMin * 60000,
          completed: override?.completed ?? false,
        },
      ];
    })
    .sort((a, b) => a.start - b.start || a.name.localeCompare(b.name));
}
export function firstOccurrenceForSeries(
  data: AppData,
  id: string,
): Occurrence | undefined {
  const item = data.schedules.find((s) => s.id === id);
  return item
    ? Array.from({ length: 7 }, (_, i) => shiftDate(item.date, i))
        .flatMap((date) => occurrencesForDate(data, date))
        .find((o) => o.id === id)
    : undefined;
}
/** Planned elapsed time inside this local calendar day, including overnight carry-over. */
export function dailyPlannedMs(data: AppData, date: string): number {
  const start = dateAt(date, "00:00");
  const end = dateAt(shiftDate(date, 1), "00:00");
  return [
    // A 24-hour activity can cross two midnight boundaries across a 23-hour DST day.
    ...occurrencesForDate(data, shiftDate(date, -2)),
    ...occurrencesForDate(data, shiftDate(date, -1)),
    ...occurrencesForDate(data, date),
  ].reduce(
    (sum, occurrence) =>
      sum +
      Math.max(
        0,
        Math.min(end, occurrence.end) - Math.max(start, occurrence.start),
      ),
    0,
  );
}
export function overlaps(
  a: Pick<Occurrence, "start" | "end">,
  b: Pick<Occurrence, "start" | "end">,
): boolean {
  return (
    a.end > a.start && b.end > b.start && a.start < b.end && b.start < a.end
  );
}
export function conflictsFor(
  data: AppData,
  candidate: Occurrence,
): Occurrence[] {
  // Durations are capped at 24 hours. Across a short DST day they may span two dates.
  const dates = [-2, -1, 0, 1, 2].map((offset) =>
    shiftDate(candidate.date, offset),
  );
  return dates
    .flatMap((d) => occurrencesForDate(data, d))
    .filter((o) => o.key !== candidate.key && overlaps(o, candidate));
}
export function updateOverride(
  data: AppData,
  key: string,
  patch: Partial<OccurrenceOverride>,
): AppData {
  const current = data.overrides.find((o) => o.key === key);
  return {
    ...data,
    overrides: [
      ...data.overrides.filter((o) => o.key !== key),
      { ...current, ...patch, key },
    ],
  };
}
export function makeSchedule(
  draft: ScheduleDraft,
  categoryId = "other",
): ScheduleItem {
  return {
    ...draft,
    id: crypto.randomUUID(),
    repeat: "none",
    weekdays: [],
    categoryId,
    fixed: false,
  };
}
export function addScheduleDrafts(
  data: AppData,
  drafts: ScheduleDraft[],
): AppData {
  return {
    ...data,
    schedules: [...data.schedules, ...drafts.map((d) => makeSchedule(d))],
  };
}
export function findDraftConflicts(
  data: AppData,
  drafts: ScheduleDraft[],
): { draft: ScheduleDraft; occurrence: Occurrence }[] {
  return drafts.flatMap((draft, index) => {
    const start = dateAt(draft.date, draft.startTime);
    const candidate: Occurrence = {
      ...draft,
      id: `draft-${index}`,
      key: `draft-${index}`,
      repeat: "none",
      weekdays: [],
      categoryId: "other",
      fixed: false,
      start,
      end: start + draft.durationMin * 60000,
      completed: false,
    };
    return conflictsFor(data, candidate).map((occurrence) => ({
      draft,
      occurrence,
    }));
  });
}
export function validateScheduleDrafts(drafts: ScheduleDraft[]): string | null {
  if (!drafts.length)
    return "Add at least one activity before saving your schedule.";
  const intervals: { name: string; start: number; end: number }[] = [];
  for (const draft of drafts) {
    if (!draft.name.trim()) return "Give each activity a name.";
    if (draft.name.trim().length > 200)
      return "Activity names must be 200 characters or fewer.";
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(draft.date) ||
      !Number.isFinite(dateAt(draft.date, "12:00")) ||
      localDate(dateAt(draft.date, "12:00")) !== draft.date
    ) {
      return `Choose a valid date for “${draft.name}”.`;
    }
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.startTime))
      return `Choose a valid start time for “${draft.name}”.`;
    if (
      !Number.isFinite(draft.durationMin) ||
      draft.durationMin < 1 ||
      draft.durationMin > 1440
    ) {
      return `Choose a duration from 1 to 1,440 minutes for “${draft.name}”.`;
    }
    const start = dateAt(draft.date, draft.startTime);
    const candidate = {
      name: draft.name,
      start,
      end: start + draft.durationMin * 60000,
    };
    const conflict = intervals.find((other) => overlaps(candidate, other));
    if (conflict)
      return `“${draft.name}” overlaps “${conflict.name}” in this preview. Adjust their start times or durations before saving.`;
    intervals.push(candidate);
  }
  return null;
}
/** Edit a single occurrence while preserving the series and its completion choice. */
export function editScheduleOccurrence(
  data: AppData,
  occurrence: Occurrence,
  draft: ScheduleDraft,
): { data: AppData; id: string } {
  const validation = validateScheduleDrafts([draft]);
  if (validation) throw new Error(validation);
  if (draft.date === occurrence.date) {
    return {
      data: updateOverride(data, occurrence.key, {
        name: draft.name.trim(),
        startTime: draft.startTime,
        durationMin: draft.durationMin,
      }),
      id: occurrence.id,
    };
  }
  const replacement = {
    ...makeSchedule(
      { ...draft, name: draft.name.trim() },
      occurrence.categoryId,
    ),
    fixed: occurrence.fixed,
    ...(occurrence.remindBeforeMin !== undefined
      ? { remindBeforeMin: occurrence.remindBeforeMin }
      : {}),
  };
  let next = updateOverride(data, occurrence.key, { skipped: true });
  next = { ...next, schedules: [...next.schedules, replacement] };
  if (occurrence.completed) {
    next = updateOverride(next, `${replacement.id}:${draft.date}`, {
      completed: true,
    });
  }
  return { data: next, id: replacement.id };
}
export function resolveRecurringConflict(
  data: AppData,
  occurrence: Occurrence,
  action: "move" | "skip" | "keep",
  time?: string,
): AppData {
  if (action === "keep") return data;
  if (action === "skip")
    return updateOverride(data, occurrence.key, { skipped: true });
  if (occurrence.fixed)
    throw new Error(
      "This is a fixed commitment. Edit it explicitly from the schedule to move it.",
    );
  if (!time || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))
    throw new Error("Choose a valid time for this occurrence.");
  return updateOverride(data, occurrence.key, { startTime: time });
}

/** Representative conflicts for a series, including later one-time plans and weekly patterns.
 * Exceptions are also sampled so a skipped first occurrence cannot hide a repeating overlap.
 */
export function seriesConflicts(
  data: AppData,
  id: string,
  referenceDate = localDate(),
): Occurrence[] {
  const item = data.schedules.find((s) => s.id === id);
  if (!item) return [];
  if (item.repeat === "none") {
    const occurrence = occurrencesForDate(data, item.date).find(
      (o) => o.id === id,
    );
    return occurrence ? conflictsFor(data, occurrence) : [];
  }
  const anchor = item.date > referenceDate ? item.date : referenceDate;
  const dates = new Set<string>();
  const sampleWeek = (start: string) => {
    for (let i = -1; i < 8; i++) {
      const date = shiftDate(start, i);
      if (date >= anchor) dates.add(date);
    }
  };
  sampleWeek(anchor);
  for (const other of data.schedules)
    if (other.id !== id && other.date >= anchor) sampleWeek(other.date);
  let lastException = anchor;
  for (const exception of data.overrides) {
    const exceptionDate = exception.key.slice(-10);
    if (exceptionDate >= anchor) {
      sampleWeek(exceptionDate);
      if (exceptionDate > lastException) lastException = exceptionDate;
    }
  }
  sampleWeek(shiftDate(lastException, 1));
  const conflicts = new Map<string, Occurrence>();
  for (const date of [...dates].sort()) {
    const candidate = occurrencesForDate(data, date).find((o) => o.id === id);
    if (candidate)
      for (const conflict of conflictsFor(data, candidate)) {
        if (!conflicts.has(conflict.id)) conflicts.set(conflict.id, conflict);
      }
  }
  return [...conflicts.values()].sort((a, b) => a.start - b.start);
}
