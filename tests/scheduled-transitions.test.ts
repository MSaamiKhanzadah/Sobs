import test from "node:test";
import assert from "node:assert/strict";
import {
  emptyData,
  defaultPreferences,
  validateImport,
} from "../src/lib/storage.ts";
import {
  dateAt,
  makeSchedule,
  nextScheduledOccurrence,
  occurrencesForDate,
  updateOverride,
} from "../src/lib/schedule.ts";
import {
  confirmScheduledStart,
  getDueReminders,
  reconcileScheduledStarts,
  snoozeReminder,
} from "../src/lib/reminders.ts";
import {
  elapsedMs,
  remainingMs,
  startScheduledActivity,
} from "../src/lib/timer.ts";

const day = "2026-11-12",
  minute = 60_000;
const at = (time: string) => dateAt(day, time);
function fixture() {
  let data = emptyData();
  data.schedules = [
    makeSchedule({
      name: "College",
      date: day,
      startTime: "09:00",
      durationMin: 240,
    }),
    makeSchedule({
      name: "Rest",
      date: day,
      startTime: "11:00",
      durationMin: 30,
    }),
  ];
  const [college, rest] = occurrencesForDate(data, day);
  data = startScheduledActivity(data, college, at("10:20"));
  return { data, college, rest };
}

test("advance consent persists without work, then atomically switches activities at the scheduled start", () => {
  const { data, rest } = fixture();
  const original = structuredClone(data);
  let accepted = confirmScheduledStart(data, rest, at("10:55"));
  accepted = confirmScheduledStart(accepted, rest, at("10:55"));
  assert.deepEqual(data, original);
  assert.equal(accepted.activities.length, 1);
  assert.equal(accepted.reminders.length, 1);
  assert.equal(accepted.activities[0].status, "running");
  assert.equal(
    getDueReminders(
      accepted,
      { ...defaultPreferences, upcomingMinutes: 5 },
      at("10:56"),
    ).length,
    0,
  );
  accepted = validateImport({
    data: JSON.parse(JSON.stringify(accepted)),
  }).data;
  assert.equal(reconcileScheduledStarts(accepted, at("10:59")), accepted);
  assert.equal(nextScheduledOccurrence(accepted, at("10:59"))?.name, "Rest");
  const switched = reconcileScheduledStarts(accepted, at("11:00"));
  assert.equal(switched.activities[0].status, "paused");
  assert.equal(switched.activities[0].elapsedMs, 40 * minute);
  assert.equal(switched.activities[0].scheduledEndAt, at("13:00"));
  assert.equal(switched.activities[1].name, "Rest");
  assert.equal(switched.activities[1].runningSince, at("11:00"));
  assert.equal(switched.activities[1].scheduledEndAt, at("11:30"));
  assert.equal(remainingMs(switched.activities[1], at("11:00")), 30 * minute);
  assert.equal(nextScheduledOccurrence(switched, at("11:00")), undefined);
  assert.equal(switched.overrides.length, 0);
  assert.deepEqual(switched.schedules, data.schedules);
  assert.equal(reconcileScheduledStarts(switched, at("11:00")), switched);
  assert.equal(
    reconcileScheduledStarts(switched, at("11:30")).activities[1].elapsedMs,
    30 * minute,
  );
});

test("late wakeups preserve deadlines and never backfill an approved activity's untracked time", () => {
  const { data, rest } = fixture();
  const accepted = confirmScheduledStart(data, rest, at("10:55"));
  const late = reconcileScheduledStarts(accepted, at("11:10"));
  assert.equal(late.activities[0].elapsedMs, 50 * minute);
  assert.equal(late.activities[1].startedAt, at("11:10"));
  assert.equal(elapsedMs(late.activities[1], at("11:10")), 0);
  assert.equal(remainingMs(late.activities[1], at("11:10")), 20 * minute);
  const ended = reconcileScheduledStarts(late, at("12:30"));
  assert.equal(ended.activities[1].elapsedMs, 20 * minute);
  assert.equal(ended.activities[1].status, "expired");
  assert.equal(remainingMs(ended.activities[0], at("12:30")), 30 * minute);
  const missed = reconcileScheduledStarts(accepted, at("11:40"));
  assert.equal(missed.activities.length, 1);
  assert.equal(missed.activities[0].status, "running");
  assert.equal(missed.overrides.length, 0);
  assert.equal(missed.reminders[0].confirmedStartAt, undefined);
});

test("unconfirmed, cancelled, moved, skipped, deleted, and completed occurrences never auto-start", () => {
  const { data, rest } = fixture();
  assert.equal(
    reconcileScheduledStarts(data, at("11:00")).activities.length,
    1,
  );
  const accepted = confirmScheduledStart(data, rest, at("10:55"));
  for (const updated of [
    snoozeReminder(accepted, rest.key, at("10:56"), true),
    snoozeReminder(accepted, rest.key, at("10:56")),
    updateOverride(accepted, rest.key, { startTime: "11:10" }),
    updateOverride(accepted, rest.key, { skipped: true }),
    updateOverride(accepted, rest.key, { completed: true }),
    {
      ...accepted,
      schedules: accepted.schedules.filter((s) => s.id !== rest.id),
    },
  ]) {
    const next = reconcileScheduledStarts(updated, at("11:15"));
    assert.equal(next.activities.length, 1);
    assert.equal(next.activities[0].status, "running");
    assert.equal(next.reminders[0].confirmedStartAt, undefined);
  }
});

test("due confirmations start immediately and repeated confirmations reuse the occurrence", () => {
  const { data, rest } = fixture();
  let next = confirmScheduledStart(data, rest, at("11:05"));
  next = confirmScheduledStart(next, rest, at("11:06"));
  assert.equal(next.activities.length, 2);
  assert.equal(next.activities[1].startedAt, at("11:05"));
  assert.equal(remainingMs(next.activities[1], at("11:06")), 24 * minute);
  assert.equal(next.reminders[0].confirmedStartAt, undefined);
  assert.throws(() => confirmScheduledStart(data, rest, at("11:30")), /ended/);
});

test("an approved recurring overnight occurrence keeps its local end across midnight", () => {
  const data = emptyData();
  data.schedules = [
    {
      ...makeSchedule({
        name: "Night study",
        date: day,
        startTime: "23:55",
        durationMin: 65,
      }),
      repeat: "daily",
      endTime: "01:00",
    },
  ];
  const occurrence = occurrencesForDate(data, day)[0];
  const approved = confirmScheduledStart(data, occurrence, at("23:50"));
  const wake = dateAt("2026-11-13", "00:10");
  assert.equal(nextScheduledOccurrence(approved, wake)?.key, occurrence.key);
  const started = reconcileScheduledStarts(approved, wake);
  assert.equal(started.activities[0].startedAt, wake);
  assert.equal(
    started.activities[0].scheduledEndAt,
    dateAt("2026-11-13", "01:00"),
  );
  assert.equal(remainingMs(started.activities[0], wake), 50 * minute);
  const ended = reconcileScheduledStarts(
    started,
    dateAt("2026-11-13", "02:00"),
  );
  assert.equal(ended.activities[0].elapsedMs, 50 * minute);
  assert.equal(ended.activities[0].status, "expired");
  assert.equal(ended.overrides.length, 0);
});

test("multiple approved overlaps missed while suspended start only the latest current activity", () => {
  const { data, rest } = fixture();
  data.schedules.push(
    makeSchedule({
      name: "Lunch",
      date: day,
      startTime: "11:10",
      durationMin: 30,
    }),
  );
  const lunch = occurrencesForDate(data, day).find((o) => o.name === "Lunch")!;
  let approved = confirmScheduledStart(data, rest, at("10:55"));
  approved = confirmScheduledStart(approved, lunch, at("10:55"));
  const started = reconcileScheduledStarts(approved, at("11:15"));
  assert.deepEqual(started.schedules, data.schedules);
  assert.equal(started.activities.length, 2);
  assert.equal(started.activities[1].name, "Lunch");
  assert.equal(started.activities[1].startedAt, at("11:15"));
  assert.equal(started.activities[1].elapsedMs, 0);
  assert.equal(started.activities[0].status, "paused");
  assert.equal(started.overrides.length, 0);
});

test("recurring approvals target one occurrence and reject malformed confirmation backups", () => {
  const { data, rest } = fixture();
  data.schedules[1].repeat = "daily";
  const accepted = confirmScheduledStart(data, rest, at("10:55"));
  const nextDay = dateAt("2026-11-13", "11:05");
  const restored = reconcileScheduledStarts(accepted, nextDay);
  assert.equal(
    restored.activities.length,
    1,
    "Yesterday's approval cannot start today's recurrence",
  );
  assert.equal(nextScheduledOccurrence(restored, nextDay)?.name, "Rest");
  for (const patch of [
    { confirmedEndAt: undefined },
    { confirmedEndAt: at("10:00") },
    { confirmedStartAt: "11 AM" },
    { confirmedEndAt: Infinity },
  ])
    assert.throws(
      () =>
        validateImport({
          data: {
            ...accepted,
            reminders: [{ ...accepted.reminders[0], ...patch }],
          },
        }),
      /confirmed/,
    );
  assert.deepEqual(
    validateImport({ data }).data,
    data,
    "Legacy reminders retain their original shape",
  );
});
