import type {
  AccountabilityState,
  AppData,
  Preferences,
  Segment,
} from "../types";
import {
  dateAt,
  formatTime,
  getDailyPlan,
  localDate,
  shiftDate,
} from "./schedule.ts";
import { liveSegment, suggestCategory } from "./timer.ts";
import {
  intervalDuration,
  mergeIntervals,
  saveTimeRecord,
  subtractIntervals,
} from "./tracking.ts";

export type AccountabilityPrompt =
  | { kind: "check-in"; question: string }
  | ({ kind: "gap"; question: string } & Segment);
export interface AccountabilityGuards {
  visible: boolean;
  busy: boolean;
  /** Repeated gap questions retain their original interval, not a moving end time. */
  pendingPrompt?: AccountabilityPrompt;
}
export const CHECK_IN_QUESTION =
  "Boss, abhi kya kar rahe ho, ya kya karna chahte ho?";
const intervalMs = (preferences: Preferences) =>
  preferences.proactiveIntervalMinutes * 60_000;

function idleToken(data: AppData): string {
  const running = data.activities.find(
    (activity) => activity.status === "running",
  );
  if (running) return `running:${running.id}:${running.runningSince}`;
  const latest = data.activities.reduce<{ token: string; at: number }>(
    (latest, activity) => {
      const at =
        activity.endedAt ?? activity.segments.at(-1)?.end ?? activity.startedAt;
      return at >= latest.at
        ? { at, token: `${activity.id}:${at}:${activity.status}` }
        : latest;
    },
    { token: "empty", at: -Infinity },
  );
  return `idle:${latest.token}`;
}

function recentDismissals(data: AppData, now: number): Segment[] {
  const earliest = dateAt(shiftDate(localDate(now), -1), "00:00");
  return mergeIntervals(
    (data.accountability?.dismissedGaps ?? []).filter(
      (gap) => gap.end > earliest,
    ),
  );
}

/** Responses restart a sequence without erasing decisions about previously asked gaps. */
export function resetAccountability(
  data: AppData,
  preferences: Preferences,
  now = Date.now(),
): AppData {
  return {
    ...data,
    accountability: {
      day: localDate(now),
      nextAt: now + intervalMs(preferences),
      attempts: 0,
      idleToken: idleToken(data),
      dismissedGaps: recentDismissals(data, now),
    },
  };
}

/** Scheduled commitments always take precedence, including an unanswered snoozed current task. */
export function scheduledAttention(
  data: AppData,
  preferences: Preferences,
  now = Date.now(),
): boolean {
  return getDailyPlan(data, localDate(now)).occurrences.some((occurrence) => {
    if (
      occurrence.completed ||
      occurrence.end <= now ||
      data.activities.some(
        (activity) => activity.scheduleKey === occurrence.key,
      )
    )
      return false;
    const reminder = data.reminders.find((r) => r.key === occurrence.key);
    if (reminder?.confirmedStartAt !== undefined) return true;
    if (reminder?.dismissed) return false;
    return (
      occurrence.start <= now ||
      (preferences.remindersEnabled &&
        occurrence.start - preferences.upcomingMinutes * 60_000 <= now)
    );
  });
}

/** Raw timer coverage remains excluded even if a Phase 4 report confirmed zero work. */
function trackedIntervals(data: AppData, now: number): Segment[] {
  return data.activities.flatMap((activity) => {
    const live = liveSegment(activity, now);
    return live ? [...activity.segments, live] : activity.segments;
  });
}

export function accountabilityGaps(data: AppData, now = Date.now()): Segment[] {
  const today = localDate(now);
  const excluded = [
    ...trackedIntervals(data, now),
    ...(data.timeRecords ?? []),
    ...recentDismissals(data, now),
  ];
  // Keep questions within a local day even when a continuous gap crosses midnight.
  return [shiftDate(today, -1), today].flatMap((date) =>
    subtractIntervals(
      [
        {
          start: dateAt(date, "00:00"),
          end: Math.min(now, dateAt(shiftDate(date, 1), "00:00")),
        },
      ],
      excluded,
    ),
  );
}

function gapPrompt(gap: Segment, now: number): AccountabilityPrompt {
  const dateLabel =
    localDate(gap.start) === localDate(now)
      ? ""
      : `${new Date(gap.start).toLocaleDateString([], { month: "short", day: "numeric" })}, `;
  return {
    kind: "gap",
    start: gap.start,
    end: gap.end,
    question: `Boss, ${dateLabel}${formatTime(gap.start)} se ${formatTime(gap.end)} tak kya kar rahe the?`,
  };
}

/** Keep a single answer to a manageable interval even if much of the day is unreported. */
export function latestGapPrompt(
  data: AppData,
  preferences: Preferences,
  now: number,
) {
  const gap = accountabilityGaps(data, now)
    .filter((g) => g.end - g.start >= intervalMs(preferences))
    .at(-1);
  return (
    gap &&
    gapPrompt(
      { start: Math.max(gap.start, gap.end - 60 * 60_000), end: gap.end },
      now,
    )
  );
}

function validPendingGap(
  data: AppData,
  prompt: AccountabilityPrompt,
  now: number,
): boolean {
  if (
    prompt.kind !== "gap" ||
    prompt.start === undefined ||
    prompt.end === undefined ||
    !Number.isFinite(prompt.start) ||
    !Number.isFinite(prompt.end) ||
    prompt.start < 0 ||
    prompt.end <= prompt.start ||
    prompt.end > now
  )
    return false;
  const untouched = subtractIntervals(
    [{ start: prompt.start, end: prompt.end }],
    [
      ...trackedIntervals(data, now),
      ...(data.timeRecords ?? []),
      ...recentDismissals(data, now),
    ],
  );
  return intervalDuration(untouched) === prompt.end - prompt.start;
}

/** Called by the existing app clock. This creates no timer, listener, speech, or microphone loop. */
export function tickAccountability(
  data: AppData,
  preferences: Preferences,
  now: number,
  guards: AccountabilityGuards,
): { data: AppData; prompt?: AccountabilityPrompt } {
  if (!preferences.proactiveEnabled || !Number.isFinite(now)) return { data };
  const token = idleToken(data);
  let next = data;
  if (
    !data.accountability ||
    data.accountability.day !== localDate(now) ||
    data.accountability.idleToken !== token
  )
    next = resetAccountability(data, preferences, now);
  let state: AccountabilityState = next.accountability!;
  if (preferences.dndUntil > now) {
    if (state.attempts || state.nextAt < preferences.dndUntil) {
      state = {
        ...state,
        attempts: 0,
        nextAt: Math.max(state.nextAt, preferences.dndUntil),
      };
      next = { ...next, accountability: state };
    }
    return { data: next };
  }
  if (
    now < state.nextAt ||
    (!preferences.proactiveUnlimited &&
      state.attempts >= preferences.proactiveLimit)
  )
    return { data: next };
  if (
    data.activities.some((a) => a.status === "running") ||
    !guards.visible ||
    guards.busy ||
    scheduledAttention(data, preferences, now)
  )
    return { data: next };
  let prompt: AccountabilityPrompt = {
    kind: "check-in",
    question: CHECK_IN_QUESTION,
  };
  if (guards.pendingPrompt && validPendingGap(next, guards.pendingPrompt, now))
    prompt = guards.pendingPrompt;
  else if (state.attempts > 0) {
    prompt = latestGapPrompt(next, preferences, now) ?? prompt;
  }
  return {
    data: {
      ...next,
      accountability: {
        ...state,
        attempts: Math.min(Number.MAX_SAFE_INTEGER, state.attempts + 1),
        nextAt: now + intervalMs(preferences),
      },
    },
    prompt,
  };
}

export function dismissAccountabilityGap(
  data: AppData,
  gap: Segment,
  preferences: Preferences,
  now = Date.now(),
): AppData {
  const next = resetAccountability(data, preferences, now);
  if (
    !Number.isFinite(gap.start) ||
    !Number.isFinite(gap.end) ||
    gap.start < 0 ||
    gap.end <= gap.start ||
    gap.end > now
  )
    return next;
  return {
    ...next,
    accountability: {
      ...next.accountability!,
      dismissedGaps: mergeIntervals([
        ...next.accountability!.dismissedGaps,
        gap,
      ]),
    },
  };
}

type GapReport = Segment & { name: string; manual?: true };

/** Preview and commit both check coverage. A dismissed prompt does not bar a later voluntary log. */
export function checkGapReport(
  data: AppData,
  input: GapReport,
  now = Date.now(),
) {
  if (
    ![input.start, input.end, now].every(Number.isFinite) ||
    input.start < 0 ||
    input.end <= input.start ||
    input.end > now
  )
    throw new Error("Choose a valid past interval to report.");
  if (
    data.timeRecords?.some(
      (r) =>
        r.kind === "unplanned" &&
        r.name === input.name &&
        r.start === input.start &&
        r.end === input.end,
    )
  )
    return "duplicate";
  if (
    intervalDuration(
      subtractIntervals(
        [input],
        [
          ...trackedIntervals(data, now),
          ...(data.timeRecords ?? []),
          ...(input.manual ? [] : recentDismissals(data, now)),
        ],
      ),
    ) !==
    input.end - input.start
  )
    throw new Error(
      "That interval now contains tracked or confirmed time, or has been dismissed. Review it in History before recording anything else.",
    );
  return "available";
}

/** Only an explicit confirmation reaches this path. New coverage invalidates a stale question. */
export function confirmAccountabilityGap(
  data: AppData,
  input: GapReport,
  now = Date.now(),
): AppData {
  if (checkGapReport(data, input, now) === "duplicate") return data;
  const rest = /^(?:intentional(?:ly)? )?(?:rest(?:ed|ing)?|relax(?:ed|ing)?|(?:taking |took )?(?:a )?break|aa?ram)(?: on purpose)?$/i.test(input.name);
  return saveTimeRecord(
    data,
    {
      name: input.name,
      categoryId: suggestCategory(data, input.name),
      ...(rest ? { classification: "intentional-rest" as const } : {}),
      kind: "unplanned",
      start: input.start,
      end: input.end,
    },
    now,
  );
}
