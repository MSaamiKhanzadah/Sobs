import type { AppData, Occurrence, Preferences } from "../types";
import {
  getDailyPlan,
  localDate,
  occurrencesForDate,
  shiftDate,
} from "./schedule.ts";
import { reconcileScheduledResumes, startScheduledActivity } from "./timer.ts";

export const REMINDER_REPEAT_MS = 5 * 60_000;

/** Confirmation before the start queues consent; confirmation when due starts tracking now. */
export function confirmScheduledStart(
  data: AppData,
  occurrence: Occurrence,
  now = Date.now(),
): AppData {
  const current = occurrencesForDate(data, occurrence.date).find(
    (o) => o.key === occurrence.key,
  );
  if (
    !current ||
    !current.durationMin ||
    current.completed ||
    current.start !== occurrence.start ||
    current.end !== occurrence.end
  )
    throw new Error(
      "That scheduled activity changed. Please review it before confirming.",
    );
  if (current.end <= now)
    throw new Error(
      "This scheduled time has ended. Reschedule it or start a separate manual timer.",
    );
  const next =
    current.start > now ? data : startScheduledActivity(data, current, now);
  return {
    ...next,
    reminders: [
      ...next.reminders.filter((r) => r.key !== current.key),
      {
        key: current.key,
        nextAt: 0,
        dismissed: true,
        ...(current.start > now
          ? { confirmedStartAt: current.start, confirmedEndAt: current.end }
          : {}),
      },
    ],
  };
}

/** One atomic clock transition. Never backfill tracking for a start missed while suspended. */
export function reconcileScheduledStarts(
  data: AppData,
  now = Date.now(),
): AppData {
  let next = reconcileScheduledResumes(data, now);
  const ready: Occurrence[] = [];
  let changed = false;
  const reminders = next.reminders.map((reminder) => {
    if (reminder.confirmedStartAt === undefined) return reminder;
    const occurrence = occurrencesForDate(next, reminder.key.slice(-10)).find(
      (o) => o.key === reminder.key,
    );
    const unchanged =
      occurrence &&
      !occurrence.completed &&
      occurrence.start === reminder.confirmedStartAt &&
      occurrence.end === reminder.confirmedEndAt;
    const alreadyStarted = next.activities.some(
      (a) => a.scheduleKey === reminder.key,
    );
    if (unchanged && !alreadyStarted && now < occurrence.start) return reminder;
    changed = true;
    if (
      unchanged &&
      !alreadyStarted &&
      now >= occurrence.start &&
      now < occurrence.end
    )
      ready.push(occurrence);
    // A changed plan needs new consent. An elapsed plan remains unfinished.
    return { key: reminder.key, nextAt: 0, dismissed: Boolean(unchanged) };
  });
  if (changed) next = { ...next, reminders };
  // If several approved starts were missed, use the latest still-current one. No invented intervening work.
  const latest = ready.sort((a, b) => a.start - b.start).at(-1);
  return latest ? startScheduledActivity(next, latest, now) : next;
}

/** Discover only. Delivery never starts, pauses, or marks an activity complete. */
export function getDueReminders(
  data: AppData,
  preferences: Preferences,
  now = Date.now(),
): Occurrence[] {
  if (!preferences.remindersEnabled) return [];
  const today = localDate(now);
  const occurrences = [
    ...getDailyPlan(data, today).occurrences,
    ...occurrencesForDate(data, shiftDate(today, 1)),
  ];
  return occurrences.filter((item) => {
    if (
      item.completed ||
      item.start -
        (item.remindBeforeMin ?? preferences.upcomingMinutes) * 60_000 >
        now
    )
      return false;
    if (
      data.activities.some(
        (activity) =>
          activity.scheduleKey === item.key && activity.status !== "finished",
      )
    )
      return false;
    const delivery = data.reminders.find(
      (reminder) => reminder.key === item.key,
    );
    return (
      delivery?.confirmedStartAt === undefined &&
      !delivery?.dismissed &&
      (!delivery || delivery.nextAt <= now)
    );
  });
}

/** One persisted record per occurrence makes repeat delivery safe across reloads. */
export function markRemindersDelivered(
  data: AppData,
  occurrences: Occurrence[],
  now = Date.now(),
): AppData {
  if (!occurrences.length) return data;
  const keys = new Set(occurrences.map((item) => item.key));
  return {
    ...data,
    reminders: [
      ...data.reminders.filter((reminder) => !keys.has(reminder.key)),
      ...[...keys].map((key) => {
        const item = occurrences.find((o) => o.key === key)!;
        return {
          key,
          nextAt:
            item.start > now && item.remindBeforeMin !== undefined
              ? item.start
              : now + REMINDER_REPEAT_MS,
        };
      }),
    ],
  };
}

export function snoozeReminder(
  data: AppData,
  key: string,
  now = Date.now(),
  dismiss = false,
): AppData {
  return {
    ...data,
    reminders: [
      ...data.reminders.filter((reminder) => reminder.key !== key),
      {
        key,
        nextAt: now + REMINDER_REPEAT_MS,
        ...(dismiss ? { dismissed: true } : {}),
      },
    ],
  };
}
