import test from "node:test";
import assert from "node:assert/strict";
import type { AppData, Preferences, ScheduleItem } from "../src/types";
import { dateAt } from "../src/lib/schedule.ts";
import { defaultPreferences, emptyData } from "../src/lib/storage.ts";
import {
  getDueReminders,
  markRemindersDelivered,
  REMINDER_REPEAT_MS,
  snoozeReminder,
} from "../src/lib/reminders.ts";
import { startActivity } from "../src/lib/timer.ts";

const today = "2026-11-10";
const dueAt = dateAt(today, "18:00");
const prefs: Preferences = {
  ...defaultPreferences,
  remindersEnabled: true,
  upcomingMinutes: 0,
};
const schedule: ScheduleItem = {
  id: "exercise",
  name: "Exercise",
  date: today,
  startTime: "18:00",
  durationMin: 30,
  repeat: "none",
  weekdays: [],
  categoryId: "wellbeing",
  fixed: false,
};
const seed = (): AppData => ({ ...emptyData(), schedules: [{ ...schedule }] });

test("reminders become due at their local scheduled timestamp and never switch activities", () => {
  const data = startActivity(
    seed(),
    { name: "Python", durationMin: 30 },
    dueAt - 10 * 60_000,
  );
  assert.equal(getDueReminders(data, prefs, dueAt - 1).length, 0);
  assert.equal(getDueReminders(data, prefs, dueAt).length, 1);
  const delivered = markRemindersDelivered(
    data,
    getDueReminders(data, prefs, dueAt),
    dueAt,
  );
  assert.equal(delivered.activities, data.activities);
  assert.equal(delivered.activities[0].status, "running");
  assert.equal(delivered.overrides.length, 0);
});

test("delivery repeats at five minutes, deduplicates keys, and survives serialization", () => {
  const data = seed();
  const due = getDueReminders(data, prefs, dueAt);
  const delivered = markRemindersDelivered(data, [...due, ...due], dueAt);
  assert.equal(delivered.reminders.length, 1);
  const restored = JSON.parse(JSON.stringify(delivered)) as AppData;
  assert.equal(
    getDueReminders(restored, prefs, dueAt + REMINDER_REPEAT_MS - 1).length,
    0,
  );
  assert.equal(
    getDueReminders(restored, prefs, dueAt + REMINDER_REPEAT_MS).length,
    1,
  );
});

test("snooze keeps the current timer running and dismiss stops repetition", () => {
  const data = startActivity(
    seed(),
    { name: "Python", durationMin: 30 },
    dueAt,
  );
  const key = getDueReminders(data, prefs, dueAt)[0].key;
  const snoozed = snoozeReminder(data, key, dueAt);
  assert.equal(snoozed.activities, data.activities);
  assert.equal(getDueReminders(snoozed, prefs, dueAt + 1).length, 0);
  assert.equal(
    getDueReminders(snoozed, prefs, dueAt + REMINDER_REPEAT_MS).length,
    1,
  );
  const dismissed = snoozeReminder(snoozed, key, dueAt, true);
  assert.equal(
    getDueReminders(dismissed, prefs, dueAt + 10 * REMINDER_REPEAT_MS).length,
    0,
  );
});

test("started, completed, and skipped occurrences do not produce reminders", () => {
  const data = seed();
  const key = getDueReminders(data, prefs, dueAt)[0].key;
  const started = startActivity(
    data,
    { name: "Exercise", durationMin: 30, scheduleKey: key },
    dueAt,
  );
  assert.equal(getDueReminders(started, prefs, dueAt).length, 0);
  assert.equal(
    getDueReminders(
      { ...data, overrides: [{ key, completed: true }] },
      prefs,
      dueAt,
    ).length,
    0,
  );
  assert.equal(
    getDueReminders(
      { ...data, overrides: [{ key, skipped: true }] },
      prefs,
      dueAt,
    ).length,
    0,
  );
});

test("upcoming preference and disabled reminders are respected", () => {
  assert.equal(
    getDueReminders(
      seed(),
      { ...prefs, upcomingMinutes: 5 },
      dueAt - 5 * 60_000,
    ).length,
    1,
  );
  assert.equal(
    getDueReminders(seed(), { ...prefs, remindersEnabled: false }, dueAt)
      .length,
    0,
  );
});

test("an unfinished overnight occurrence remains eligible across local midnight", () => {
  const data = {
    ...seed(),
    schedules: [
      { ...schedule, date: "2026-11-09", startTime: "23:30", durationMin: 90 },
    ],
  };
  assert.equal(getDueReminders(data, prefs, dateAt(today, "00:15")).length, 1);
  assert.equal(
    getDueReminders(data, prefs, dateAt("2026-11-11", "00:15")).length,
    0,
  );
});
