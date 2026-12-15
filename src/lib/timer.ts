import type { Activity, AppData, Occurrence, Segment } from "../types";
import { occurrencesForDate } from "./schedule.ts";

const MINUTE = 60_000;
const safeNow = (now: number) => (Number.isFinite(now) ? now : Date.now());

/** The live tracked interval stops at the deadline, never including pauses or a late arrival. */
export function liveSegment(
  activity: Activity,
  now = Date.now(),
): Segment | undefined {
  if (activity.status !== "running" || activity.runningSince === null) return;
  const deadline = activity.scheduledEndAt ??
    activity.runningSince + activity.plannedMs - activity.elapsedMs;
  const end = activity.mode === "elapsed"
    ? safeNow(now)
    : Math.min(safeNow(now), deadline);
  return end > activity.runningSince
    ? { start: activity.runningSince, end }
    : undefined;
}

/** Actual tracked time only; scheduled wall-clock time is not completed work. */
export function elapsedMs(activity: Activity, now = Date.now()): number {
  const live = liveSegment(activity, now);
  return activity.elapsedMs + (live ? live.end - live.start : 0);
}

function countdownMs(activity: Activity, now: number, elapsed = elapsedMs(activity, now)): number {
  if (activity.scheduledEndAt !== undefined)
    return activity.status === "finished" || activity.status === "expired"
      ? 0
      : Math.max(0, activity.scheduledEndAt - safeNow(now));
  return Math.max(0, activity.plannedMs - elapsed);
}

/** Clock contract for the dashboard. Elapsed tracking has no deadline or progress fraction. */
export function timerReading(activity: Activity, now = Date.now()) {
  const elapsed = elapsedMs(activity, now);
  const remaining = activity.mode === "elapsed" ? null : countdownMs(activity, now, elapsed);
  return {
    mode: activity.mode ?? "countdown",
    elapsedMs: elapsed,
    remainingMs: remaining,
    displayMs: remaining ?? elapsed,
    progress: remaining === null ? null : Math.max(0, 1 - remaining / activity.plannedMs),
  } as const;
}

/** Numeric countdown budget for legacy callers. Use timerReading to distinguish no target. */
export function remainingMs(activity: Activity, now = Date.now()): number {
  return activity.mode === "elapsed" ? 0 : countdownMs(activity, now);
}

function settle(activity: Activity, now: number, pause: boolean): Activity {
  const deadlinePassed =
    activity.scheduledEndAt !== undefined && now >= activity.scheduledEndAt;
  if (activity.status === "paused" && deadlinePassed)
    return { ...activity, status: "expired" };
  if (activity.status !== "running" || activity.runningSince === null)
    return activity;
  const segment = liveSegment(activity, now);
  const newlyTracked = segment ? segment.end - segment.start : 0;
  const elapsed = activity.elapsedMs + newlyTracked;
  const expired =
    activity.scheduledEndAt !== undefined
      ? deadlinePassed
      : activity.mode !== "elapsed" && elapsed >= activity.plannedMs;
  if (!pause && !expired) return activity;
  return {
    ...activity,
    elapsedMs: elapsed,
    ...(activity.correctedMs !== undefined
      ? { correctedMs: activity.correctedMs + newlyTracked }
      : {}),
    segments: segment ? [...activity.segments, segment] : activity.segments,
    runningSince: null,
    status: expired ? "expired" : "paused",
  };
}

function transform(
  data: AppData,
  change: (activity: Activity) => Activity,
): AppData {
  const activities = data.activities.map(change);
  return activities.some(
    (activity, index) => activity !== data.activities[index],
  )
    ? { ...data, activities }
    : data;
}

function clearScheduledReturns(data: AppData, activityId?: string): AppData {
  return transform(data, (activity) => {
    if (
      !activity.resumeActivityId ||
      (activityId &&
        activity.id !== activityId &&
        activity.resumeActivityId !== activityId)
    )
      return activity;
    const next = { ...activity };
    delete next.resumeActivityId;
    return next;
  });
}

const earliestNextStart = (activity: Activity, now: number) =>
  Math.max(now, activity.startedAt, activity.segments.at(-1)?.end ?? 0);

/** A clock rollback must not replay saved intervals, even when switching IDs. */
function nextIntervalStart(data: AppData, now: number) {
  const last = data.activities.reduce(
    (at, a) => Math.max(at, a.segments.at(-1)?.end ?? 0), now,
  );
  return (data.timeRecords ?? []).reduce((at, r) => Math.max(at, r.end), last);
}

/** Bind legacy unfinished records once. Recorded intervals and existing deadline snapshots stay intact. */
function withScheduledDeadline(data: AppData, activity: Activity): Activity {
  if (
    !activity.scheduleKey ||
    activity.scheduledEndAt !== undefined ||
    activity.status === "finished"
  )
    return activity;
  const occurrence = occurrencesForDate(
    data,
    activity.scheduleKey.slice(-10),
  ).find((o) => o.key === activity.scheduleKey);
  return occurrence
    ? { ...activity, scheduledEndAt: occurrence.end }
    : activity;
}

export function reconcileTimers(data: AppData, now = Date.now()): AppData {
  return transform(data, (activity) =>
    settle(withScheduledDeadline(data, activity), safeNow(now), false),
  );
}

export function pauseActivity(
  data: AppData,
  id: string,
  now = Date.now(),
): AppData {
  const target = data.activities.find((activity) => activity.id === id);
  if (!target || !["running", "paused"].includes(target.status)) return data;
  const cancelled = clearScheduledReturns(
    data,
    target.status === "running" ? undefined : id,
  );
  return transform(cancelled, (activity) =>
    activity.id === id
      ? settle(withScheduledDeadline(data, activity), safeNow(now), true)
      : activity,
  );
}

export function suggestCategory(data: AppData, name: string): string {
  const normalized = name.trim().toLowerCase();
  const remembered = data.categoryMemory[normalized];
  if (
    remembered &&
    data.categories.some((category) => category.id === remembered)
  )
    return remembered;
  const hints: [RegExp, string][] = [
    [/study|learn|read|python|course|practice|homework/, "learning"],
    [/work|project|meeting|email|code|develop|design/, "work"],
    [/walk|gym|exercise|run|yoga|meditat|sleep/, "wellbeing"],
    [/reels|break|movie|watch|game|relax|music/, "personal"],
  ];
  const hint = hints.find(([pattern]) => pattern.test(normalized))?.[1];
  return (
    data.categories.find((category) => category.id === hint)?.id ??
    data.categories[0]?.id ??
    ""
  );
}

export interface StartActivityInput {
  name: string;
  /** Omit for manual, open-ended tracking. Scheduled starts always have a duration. */
  durationMin?: number;
  categoryId?: string;
  scheduleKey?: string;
  scheduledEndAt?: number;
}

export function startActivity(
  data: AppData,
  input: StartActivityInput,
  now = Date.now(),
): AppData {
  now = safeNow(now);
  if (input.scheduleKey && input.scheduledEndAt === undefined) {
    const occurrence = occurrencesForDate(
      data,
      input.scheduleKey.slice(-10),
    ).find((o) => o.key === input.scheduleKey);
    if (occurrence) input = { ...input, scheduledEndAt: occurrence.end };
  }
  if (
    input.scheduledEndAt !== undefined &&
    (!input.scheduleKey ||
      !Number.isFinite(input.scheduledEndAt) ||
      input.scheduledEndAt > 8_640_000_000_000_000 ||
      input.scheduledEndAt <= now)
  )
    throw new Error(
      "This scheduled activity has ended. Reschedule it or start a separate manual timer.",
    );
  if (!input.name.trim()) throw new Error("Give your activity a name.");
  if (
    input.durationMin === undefined
      ? input.scheduleKey !== undefined
      : !Number.isFinite(input.durationMin) ||
        input.durationMin <= 0 ||
        (input.durationMin > 1440 && input.scheduledEndAt === undefined)
  )
    throw new Error("Choose a duration between 1 minute and 24 hours.");
  if (
    input.categoryId &&
    !data.categories.some((c) => c.id === input.categoryId)
  )
    throw new Error("Choose an existing category for this activity.");
  const running = data.activities.find(
    (activity) => activity.status === "running",
  );
  const name = input.name.trim().slice(0, 200);
  if (
    running && !input.scheduleKey &&
    running.name.toLowerCase() === name.toLowerCase() &&
    (!input.categoryId || input.categoryId === running.categoryId) &&
    (input.durationMin === undefined || running.plannedMs === input.durationMin * MINUTE) &&
    (running.mode === "elapsed" || countdownMs(running, now) > 0)
  ) return data;
  const interrupted = running && withScheduledDeadline(data, running);
  const returnsTo =
    input.scheduledEndAt !== undefined &&
    interrupted?.scheduledEndAt !== undefined &&
    interrupted.scheduleKey &&
    interrupted.scheduledEndAt > input.scheduledEndAt
      ? interrupted.id
      : undefined;
  // A scheduled shorter interruption preserves its return chain. A new independent
  // session represents a fresh user decision and cancels any pending returns.
  const source = returnsTo ? data : clearScheduledReturns(data);
  const paused = transform(source, (activity) =>
    settle(withScheduledDeadline(data, activity), now, true),
  );
  const start = nextIntervalStart(paused, now);
  const activity: Activity = {
    id: crypto.randomUUID(),
    name,
    categoryId: input.categoryId ?? suggestCategory(data, input.name),
    ...(input.durationMin === undefined ? { mode: "elapsed" as const } : {}),
    plannedMs: (input.durationMin ?? 0) * MINUTE,
    elapsedMs: 0,
    status: "running",
    startedAt: start,
    runningSince: start,
    segments: [],
    ...(input.scheduleKey ? { scheduleKey: input.scheduleKey } : {}),
    ...(input.scheduledEndAt !== undefined
      ? { scheduledEndAt: input.scheduledEndAt }
      : {}),
    ...(returnsTo ? { resumeActivityId: returnsTo } : {}),
  };
  return {
    ...paused,
    activities: [...paused.activities, activity],
    categoryMemory: input.categoryId
      ? {
          ...paused.categoryMemory,
          [activity.name.toLowerCase()]: activity.categoryId,
        }
      : paused.categoryMemory,
  };
}

export function resumeActivity(
  data: AppData,
  id: string,
  now = Date.now(),
): AppData {
  return resume(data, id, now, false);
}

function resume(
  data: AppData,
  id: string,
  now: number,
  automatic: boolean,
): AppData {
  now = safeNow(now);
  const original = data.activities.find((activity) => activity.id === id);
  if (!original || original.status !== "paused") return data;
  const target = withScheduledDeadline(data, original);
  if (target.mode !== "elapsed" && countdownMs(target, now) <= 0)
    return transform(data, (activity) =>
      activity.id === id ? settle(target, now, false) : activity,
    );
  const paused = transform(
    automatic ? data : clearScheduledReturns(data),
    (activity) => settle(withScheduledDeadline(data, activity), now, true),
  );
  return transform(paused, (activity) =>
    activity.id === id
      ? {
          ...activity,
          status: "running",
          runningSince: earliestNextStart(activity, nextIntervalStart(paused, now)),
        }
      : activity,
  );
}

/** Resume only the activity a user-approved scheduled interruption actually paused.
 * Late callbacks start a new estimated interval now, never at a missed past deadline.
 */
export function reconcileScheduledResumes(
  data: AppData,
  now = Date.now(),
): AppData {
  now = safeNow(now);
  let next = reconcileTimers(data, now);
  const due = next.activities.filter(
    (activity) =>
      activity.resumeActivityId &&
      activity.scheduledEndAt !== undefined &&
      activity.scheduledEndAt <= now,
  );
  if (!due.length) return next;
  const running = next.activities.some(
    (activity) => activity.status === "running",
  );
  let targetId: string | undefined;
  for (const interruption of due) {
    const target = next.activities.find(
      (activity) => activity.id === interruption.resumeActivityId,
    );
    if (
      !running &&
      interruption.status === "expired" &&
      target?.status === "paused" &&
      target.scheduleKey &&
      target.scheduledEndAt !== undefined &&
      target.scheduledEndAt > now
    ) {
      const occurrence = occurrencesForDate(
        next,
        target.scheduleKey.slice(-10),
      ).find((o) => o.key === target.scheduleKey);
      if (
        occurrence &&
        !occurrence.completed &&
        occurrence.end === target.scheduledEndAt
      )
        targetId = target.id;
    }
    next = transform(next, (activity) => {
      if (activity.id !== interruption.id) return activity;
      const consumed = { ...activity };
      delete consumed.resumeActivityId;
      return consumed;
    });
  }
  return targetId ? resume(next, targetId, now, true) : next;
}

/** One timer record per scheduled occurrence; repeated clicks and reloads reuse it. */
export function startScheduledActivity(
  data: AppData,
  occurrence: Occurrence,
  now = Date.now(),
): AppData {
  now = safeNow(now);
  const existing = data.activities
    .slice()
    .reverse()
    .find((a) => a.scheduleKey === occurrence.key);
  if (existing) {
    const reconciled = reconcileTimers(data, now);
    return existing.status === "paused"
      ? resumeActivity(reconciled, existing.id, now)
      : reconciled;
  }
  return startActivity(
    data,
    {
      name: occurrence.name,
      durationMin: occurrence.durationMin,
      categoryId: occurrence.categoryId,
      scheduleKey: occurrence.key,
      scheduledEndAt: occurrence.end,
    },
    now,
  );
}

export function addTime(
  data: AppData,
  id: string,
  minutes = 5,
  now = Date.now(),
): AppData {
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 1440)
    throw new Error("Add between 1 minute and 24 hours.");
  now = safeNow(now);
  const reconciled = reconcileTimers(data, now);
  const target = reconciled.activities.find((activity) => activity.id === id);
  if (!target || target.status === "finished") return reconciled;
  if (target.mode === "elapsed")
    return setTarget(reconciled, target, elapsedMs(target, now) + minutes * MINUTE, now);
  if (target.scheduleKey !== undefined)
    throw new Error(
      "Scheduled deadlines stay fixed. Reschedule the activity or start a separate manual timer.",
    );
  const base =
    target.status === "expired"
      ? transform(reconciled, (activity) => settle(activity, now, true))
      : reconciled;
  return transform(base, (activity) =>
    activity.id === id
      ? {
          ...activity,
          plannedMs:
            Math.max(activity.plannedMs, activity.elapsedMs) + minutes * MINUTE,
          ...(activity.status === "expired"
            ? {
                status: "running" as const,
                runningSince: earliestNextStart(activity, nextIntervalStart(base, now)),
              }
            : {}),
        }
      : activity,
  );
}

/** Change a session's intended total duration without creating another record or rewriting tracked time. */
export function changeDuration(
  data: AppData,
  id: string,
  durationMin: number,
  now = Date.now(),
): AppData {
  if (!Number.isFinite(durationMin) || durationMin <= 0 || durationMin > 1440)
    throw new Error("Choose a duration between 1 minute and 24 hours.");
  const target = data.activities.find((activity) => activity.id === id);
  if (!target || target.status === "finished")
    throw new Error("That session has finished. Start a new timer instead.");
  if (target.scheduleKey !== undefined)
    throw new Error(
      "Scheduled deadlines stay fixed. Reschedule the activity or start a separate manual timer.",
    );
  return setTarget(data, target, durationMin * MINUTE, safeNow(now));
}

function setTarget(data: AppData, target: Activity, plannedMs: number, now: number): AppData {
  const settled = settle(target, now, true);
  const { mode: _mode, ...countdown } = settled;
  const expired = settled.elapsedMs >= plannedMs;
  const status = expired
    ? "expired"
    : target.status === "running"
      ? "running"
      : "paused";
  return transform(data, (activity) =>
    activity.id === target.id
      ? {
          ...countdown,
          plannedMs,
          status,
          runningSince:
            status === "running" ? earliestNextStart(settled, now) : null,
        }
      : activity,
  );
}

/** Finishing records elapsed time only; schedule completion is a separate user choice. */
export function finishActivity(
  data: AppData,
  id: string,
  now = Date.now(),
): AppData {
  now = safeNow(now);
  const target = data.activities.find((activity) => activity.id === id);
  if (!target || target.status === "finished") return data;
  const cancelled = clearScheduledReturns(
    data,
    target.status === "running" ? undefined : id,
  );
  return transform(cancelled, (activity) => {
    if (activity.id !== id || activity.status === "finished") return activity;
    const settled = settle(withScheduledDeadline(data, activity), now, true);
    return {
      ...settled,
      status: "finished",
      endedAt: earliestNextStart(settled, now),
      runningSince: null,
    };
  });
}
