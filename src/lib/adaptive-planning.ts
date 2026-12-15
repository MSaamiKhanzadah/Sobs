import type { AppData, Occurrence, Preferences, ScheduleItem } from "../types";
import { accountabilityGaps } from "./accountability.ts";
import {
  dateAt,
  getDailyPlan,
  localDate,
  makeSchedule,
  shiftDate,
  timeOf,
} from "./schedule.ts";
import { effectiveRecords, subtractIntervals } from "./tracking.ts";
import { remainingMs, suggestCategory } from "./timer.ts";
import { defaultPreferences } from "./storage.ts";
import type { ScheduleAction } from "./schedule-changes.ts";

const minute = 60000,
  buffer = 10 * minute;
const key = (s: string) => s.trim().toLowerCase();
const median = (values: number[]) => {
  const a = values.slice().sort((a, b) => a - b);
  return (a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2;
};
const clockMinutes = (at: number) =>
  new Date(at).getHours() * 60 + new Date(at).getMinutes();
const clock = (n: number) =>
  [Math.floor(n / 60), n % 60].map((v) => String(v).padStart(2, "0")).join(":");

export interface Evidence {
  name: string;
  days: number;
  minutes: number;
  preferred?: string;
  weekdays: number[];
}
// Exclude partial, overwritten and in-progress records. Multiple logs on one date
// count once so that splitting a session cannot manufacture a habit.
export function learnPatterns(data: AppData, now: number): Evidence[] {
  const since = dateAt(shiftDate(localDate(now), -28), "00:00");
  const groups = new Map<
    string,
    Map<string, { name: string; start: number; minutes: number }>
  >();
  for (const { record, start, end, durationMs } of effectiveRecords(
    data.timeRecords ?? [],
    since,
    now,
  )) {
    if (record.start !== start || record.end !== end || durationMs < minute)
      continue;
    const k = key(record.name);
    if (!groups.has(k)) groups.set(k, new Map());
    const days = groups.get(k)!;
    if (!days.has(localDate(start)))
      days.set(localDate(start), {
        name: record.name,
        start,
        minutes: durationMs / minute,
      });
  }
  const result: Evidence[] = [];
  for (const days of groups.values()) {
    if (days.size < 3) continue;
    const samples = [...days.values()];
    const center = Math.round(
      median(samples.map((s) => clockMinutes(s.start))),
    );
    const consistent = samples.filter(
      (s) => Math.abs(clockMinutes(s.start) - center) <= 30,
    );
    const stable =
      consistent.length >= Math.max(3, Math.ceil(samples.length * 0.75));
    const weekdays = Array.from({ length: 7 }, (_, i) => i).filter(
      (i) =>
        stable &&
        consistent.filter((s) => new Date(s.start).getDay() === i).length >= 3,
    );
    result.push({
      name: samples[0].name,
      days: days.size,
      minutes: Math.ceil(median(samples.map((s) => s.minutes))),
      preferred: stable ? clock(center) : undefined,
      weekdays,
    });
  }
  return result.sort((a, b) => b.days - a.days);
}

export interface Task {
  name: string;
  durationMin?: number;
  priority?: ScheduleItem["priority"];
  deadline?: string;
  fixed?: boolean;
  startTime?: string;
}
export type Intent =
  | { kind: "remaining" }
  | { kind: "routine"; name?: string }
  | { kind: "task"; task: Task };
export type Recommendation = {
  reason: string;
  action?: ScheduleAction;
  needsDuration?: Task;
  needsTask?: boolean;
};
export interface PlanningEnvironment {
  data: AppData;
  now: number;
  preferences?: Preferences;
}
const protectedName =
  /(?:\b(?:sleep|nap|rest|break|prayer|salah|salat|namaz|fajr|zuhr|dhuhr|asr|maghrib|isha|meal|lunch|breakfast|dinner|family|personal|aaram|aram|neend|khana|nashta|leisure)\b|نماز|آرام|نیند|کھانا|ناشتہ)/i;
function movable(o: Occurrence, data: AppData) {
  return (
    !o.fixed &&
    !o.completed &&
    o.durationMin > 0 &&
    o.categoryId !== "personal" &&
    !protectedName.test(o.name) &&
    !data.reminders.some((r) => r.key === o.key && r.confirmedStartAt) &&
    !data.activities.some((a) => a.scheduleKey === o.key) &&
    !data.timeRecords?.some(
      (r) =>
        r.scheduleKey === o.key ||
        (key(r.name) === key(o.name) && r.start < o.end && r.end > o.start),
    )
  );
}

type PlanningContext = PlanningEnvironment & { protectedPatterns: Evidence[] };
function available(
  {
    data,
    now,
    preferences: p = defaultPreferences,
    protectedPatterns,
  }: PlanningContext,
  date: string,
  skip?: string,
) {
  const day = getDailyPlan(data, date);
  const start = Math.max(now + buffer, dateAt(date, p.planningStart)),
    end = dateAt(date, p.planningEnd);
  const busy = day.occurrences
    .filter((o) => o.key !== skip)
    .map((o) => ({ start: o.start - buffer, end: o.end + buffer }));
  // Leave space around recurring personal time without creating a schedule.
  for (const pattern of protectedPatterns) {
    for (const d of [shiftDate(date, -1), date]) {
      const at = dateAt(d, pattern.preferred!);
      if (pattern.weekdays.includes(new Date(at).getDay()))
        busy.push({
          start: at - buffer,
          end: at + pattern.minutes * minute + buffer,
        });
    }
  }
  for (const a of data.activities)
    if (a.status === "running" && date === localDate(now)) {
      const left = remainingMs(a, now);
      if (left <= 0 || a.mode === "elapsed") return [];
      busy.push({ start: now, end: now + left + buffer });
    }
  for (const r of data.reminders)
    if (r.confirmedStartAt)
      busy.push({
        start: r.confirmedStartAt - buffer,
        end: (r.confirmedEndAt ?? r.confirmedStartAt) + buffer,
      });
  return subtractIntervals([{ start, end }], busy);
}

function slot(
  env: PlanningContext,
  date: string,
  task: Task,
  minutes: number,
  preferred?: string,
  skip?: string,
) {
  const latest = task.deadline ? dateAt(date, task.deadline) : Infinity;
  if (task.deadline && timeOf(latest) !== task.deadline) return;
  const preferredAt = preferred ? dateAt(date, preferred) : undefined;
  const options: number[] = [];
  for (const gap of available(env, date, skip)) {
    if (!skip && task.startTime) {
      const requested = dateAt(date, task.startTime);
      if (
        timeOf(requested) === task.startTime &&
        requested >= gap.start &&
        requested + minutes * minute <= Math.min(gap.end, latest)
      )
        return requested;
      continue;
    }
    const first = Math.ceil(gap.start / (5 * minute)) * 5 * minute;
    const last = Math.min(gap.end, latest) - minutes * minute;
    if (first > last) continue;
    options.push(
      preferredAt !== undefined && task.priority !== "high"
        ? Math.min(last, Math.max(first, preferredAt))
        : first,
    );
  }
  if (preferredAt !== undefined && task.priority !== "high")
    options.sort(
      (a, b) => Math.abs(a - preferredAt) - Math.abs(b - preferredAt),
    );
  return options.find((at) => dateAt(date, timeOf(at)) === at);
}
const noRoom = {
  reason:
    "I couldn't fit that within your hours and deadline with space around commitments. Try a shorter task or another day.",
};
const rank = { high: 0, normal: 1, low: 2 };
export function recommend(
  intent: Intent,
  env: PlanningEnvironment,
): Recommendation {
  const { data, now, preferences: p = defaultPreferences } = env;
  if (!p.adaptiveEnabled)
    return { reason: "Adaptive planning is off in Settings." };
  if (p.planningStart >= p.planningEnd)
    return {
      reason: "Choose planning hours ending after they start in Settings.",
    };
  const today = localDate(now);
  const patterns = learnPatterns(data, now);
  const context = {
    ...env,
    protectedPatterns: patterns.filter(
      (e) =>
        e.weekdays.length &&
        (protectedName.test(e.name) ||
          suggestCategory(data, e.name) === "personal"),
    ),
  };
  const alreadyRoutine = (e: Evidence) =>
    data.schedules.some(
      (s) =>
        s.repeat !== "none" &&
        key(s.name) === key(e.name) &&
        (!s.endDate || s.endDate >= today),
    );
  if (intent.kind === "routine") {
    const e = patterns.find(
      (e) =>
        e.weekdays.length &&
        (!intent.name || key(intent.name) === key(e.name)) &&
        !alreadyRoutine(e),
    );
    if (!e)
      return {
        reason:
          "I need three confirmed dates on the same weekday around the same time for a new routine.",
      };
    const startTime = e.preferred!;
    let date = shiftDate(today, 1);
    while (!e.weekdays.includes(new Date(dateAt(date, "12:00")).getDay()))
      date = shiftDate(date, 1);
    for (let i = 0; i < 28; i++) {
      const d = shiftDate(date, i),
        at = dateAt(d, startTime);
      if (!e.weekdays.includes(new Date(at).getDay())) continue;
      if (
        timeOf(at) !== startTime ||
        !available(
          {
            ...context,
            protectedPatterns: context.protectedPatterns.filter((p) => p !== e),
          },
          d,
        ).some((g) => g.start <= at && at + e.minutes * minute <= g.end)
      )
        return noRoom;
    }
    const item = makeSchedule(
      { date, name: e.name, startTime, durationMin: e.minutes },
      suggestCategory(data, e.name),
    );
    item.repeat = "custom";
    item.weekdays = e.weekdays;
    return {
      action: { kind: "add", item },
      reason: `At least three similar starts per selected weekday. Median duration across ${e.days} confirmed days: ${e.minutes} minutes.`,
    };
  }
  if (
    data.activities.some(
      (a) =>
        a.status === "running" &&
        (a.mode === "elapsed" || remainingMs(a, now) <= 0),
    )
  )
    return {
      reason:
        "Your current activity has no known finish. Finish it or set a timer before planning more.",
    };
  const day = getDailyPlan(data, today);
  let task: Task;
  let reason = "";
  if (intent.kind === "remaining") {
    const runningUntil = Math.max(
      now,
      ...data.activities
        .filter((a) => a.status === "running")
        .map((a) => now + remainingMs(a, now)),
    );
    const early = day.occurrences.find(
      (o) =>
        o.end > now &&
        data.activities.some(
          (a) =>
            a.scheduleKey === o.key &&
            a.status === "finished" &&
            a.endedAt !== undefined &&
            a.endedAt <= now &&
            a.endedAt < o.end,
        ),
    );
    const candidates = day.occurrences
      .filter(
        (o) =>
          o.date === today &&
          movable(o, data) &&
          (o.start < runningUntil || early),
      )
      .sort(
        (a, b) =>
          rank[a.priority ?? "normal"] - rank[b.priority ?? "normal"] ||
          (a.deadline ?? "24:00").localeCompare(b.deadline ?? "24:00") ||
          a.start - b.start,
      );
    for (const o of candidates) {
      const at = slot(context, today, o, o.durationMin, undefined, o.key);
      if (!at || at === o.start || (o.start >= runningUntil && at > o.start))
        continue;
      const unknown = accountabilityGaps(data, now).some(
        (g) => g.start < o.end && g.end > o.start,
      );
      reason =
        o.start < now
          ? (unknown ? "Part of that time is unreported. " : "") +
            `If ${o.name} is unfinished, this gap fits it.`
          : o.start < runningUntil
            ? "Your running timer overlaps this task."
            : `${early?.name} finished early. This earlier gap keeps the reserved time intact.`;
      return {
        reason,
        action: {
          kind: "occurrence",
          key: o.key,
          patch: { startTime: timeOf(at) },
        },
      };
    }
    const taken = (name: string) =>
      day.occurrences.some((o) => key(o.name) === key(name)) ||
      data.activities.some(
        (a) => key(a.name) === key(name) && a.startedAt >= day.start,
      ) ||
      data.timeRecords?.some(
        (r) => key(r.name) === key(name) && r.end > day.start && r.start <= now,
      );
    const priority = data.reviews
      ?.flatMap((r) => r.priorities)
      .find((r) => r.date === today && !taken(r.text));
    const pattern = patterns.find(
      (e) =>
        e.weekdays.includes(new Date(now).getDay()) &&
        !taken(e.name) &&
        !context.protectedPatterns.includes(e) &&
        !alreadyRoutine(e),
    );
    if (priority) {
      task = { name: priority.text, priority: "high" };
      reason = "You chose this in your review. ";
    } else if (pattern) {
      task = { name: pattern.name };
      reason = "You recorded this on at least three matching weekdays. ";
    } else
      return {
        needsTask: true,
        reason:
          "What should we fit in today? Tell me the task, duration and any deadline.",
      };
  } else task = intent.task;
  if (
    day.occurrences.some(
      (o) =>
        !o.completed &&
        o.end > now &&
        key(o.name) === key(task.name) &&
        (!task.startTime || o.startTime === task.startTime),
    )
  )
    return {
      reason:
        task.name +
        " is already scheduled today. Ask to move it or specify a different start.",
    };
  const evidence = patterns.find((e) => key(e.name) === key(task.name));
  const minutes = task.durationMin ?? evidence?.minutes;
  if (!minutes)
    return {
      reason: reason + `How long should I allow for ${task.name}?`,
      needsDuration: task,
    };
  const at = slot(context, today, task, minutes, evidence?.preferred);
  if (!at) return noRoom;
  if (!task.durationMin)
    reason += `Median of ${evidence!.days} confirmed days: ${minutes} minutes. `;
  reason += task.startTime
    ? "Your requested time fits the available gap. "
    : task.priority === "high"
      ? "First available priority slot. "
      : evidence?.preferred
        ? "Closest available start to your recorded times. "
        : "This gap leaves space around commitments. ";
  const item = makeSchedule(
    {
      date: today,
      name: task.name,
      startTime: timeOf(at),
      durationMin: minutes,
    },
    suggestCategory(data, task.name),
  );
  return {
    reason,
    action: {
      kind: "add",
      item: {
        ...item,
        priority: task.priority,
        deadline: task.deadline,
        fixed: !!task.fixed,
      },
    },
  };
}
