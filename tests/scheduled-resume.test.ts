import test from "node:test";
import assert from "node:assert/strict";
import { emptyData, validateImport } from "../src/lib/storage.ts";
import {
  dateAt,
  makeSchedule,
  occurrencesForDate,
  updateOverride,
} from "../src/lib/schedule.ts";
import {
  finishActivity,
  pauseActivity,
  resumeActivity,
  startActivity,
  startScheduledActivity,
} from "../src/lib/timer.ts";
import {
  confirmScheduledStart,
  reconcileScheduledStarts,
} from "../src/lib/reminders.ts";
import { getConfirmedDay, getPendingReports } from "../src/lib/tracking.ts";

const date = "2026-11-18",
  minute = 60000;
const at = (time: string) => dateAt(date, time);
function setup() {
  let d = emptyData();
  d.schedules = [
    makeSchedule({
      name: "College",
      date,
      startTime: "09:00",
      durationMin: 240,
    }),
    makeSchedule({ name: "Rest", date, startTime: "11:00", durationMin: 30 }),
  ];
  const [college, rest] = occurrencesForDate(d, date);
  d = startScheduledActivity(d, college, at("09:00"));
  d = confirmScheduledStart(d, rest, at("10:55"));
  return reconcileScheduledStarts(d, at("11:00"));
}
test("approved interruption returns to the original deadline without confirming work", () => {
  const before = setup();
  assert.equal(before.activities[0].status, "paused");
  assert.equal(before.activities[1].resumeActivityId, before.activities[0].id);
  const next = reconcileScheduledStarts(before, at("11:30"));
  assert.equal(next.activities.length, 2);
  assert.equal(next.activities[0].status, "running");
  assert.equal(next.activities[0].runningSince, at("11:30"));
  assert.equal(next.activities[0].scheduledEndAt, at("13:00"));
  assert.equal(next.activities[0].elapsedMs, 120 * minute);
  assert.equal(next.activities[1].elapsedMs, 30 * minute);
  assert.equal(next.activities[1].status, "expired");
  assert.equal(next.activities[1].resumeActivityId, undefined);
  assert.equal(reconcileScheduledStarts(next, at("11:30")), next);
  const end = reconcileScheduledStarts(next, at("13:00"));
  assert.equal(end.activities[0].elapsedMs, 210 * minute);
  assert.equal(end.activities[0].status, "expired");
  assert.equal(getConfirmedDay(end, date, at("13:00")).totalMs, 0);
  assert.equal(getConfirmedDay(end, date, at("13:00")).pausedMs, 30 * minute);
  assert.equal(getPendingReports(end).length, 2);
  assert.deepEqual(end.schedules, before.schedules);
  assert.deepEqual(end.overrides, []);
});
test("reload and late background return preserve consent but do not backfill the resume gap", () => {
  const restored = validateImport({
    data: JSON.parse(JSON.stringify(setup())),
  }).data;
  const next = reconcileScheduledStarts(restored, at("11:40"));
  assert.equal(next.activities[0].runningSince, at("11:40"));
  const ended = reconcileScheduledStarts(next, at("13:15"));
  assert.equal(ended.activities[0].elapsedMs, 200 * minute);
  assert.equal(getConfirmedDay(ended, date, at("13:15")).pausedMs, 40 * minute);
  const missed = reconcileScheduledStarts(restored, at("14:00"));
  assert.equal(
    missed.activities.filter((a) => a.status === "running").length,
    0,
  );
  assert.equal(missed.activities[0].elapsedMs, 120 * minute);
  assert.equal(
    getConfirmedDay(missed, date, at("14:00")).pausedMs,
    120 * minute,
  );
});
test("manual pause, finish, switch or resume cancels a stale automatic return", () => {
  const d = setup(),
    [college, rest] = d.activities;
  const variants = [
    pauseActivity(d, rest.id, at("11:10")),
    finishActivity(d, rest.id, at("11:10")),
    startActivity(d, { name: "Manual", durationMin: 60 }, at("11:10")),
    resumeActivity(d, college.id, at("11:10")),
  ];
  for (const variant of variants) {
    assert.ok(variant.activities.every((a) => !a.resumeActivityId));
    const next = reconcileScheduledStarts(variant, at("11:30"));
    assert.notEqual(next.activities[0].runningSince, at("11:30"));
    assert.ok(
      next.activities.filter((a) => a.status === "running").length <= 1,
    );
  }
});
test("nested shorter interruptions return in order and consume each link once", () => {
  let d = setup();
  d.schedules.push(
    makeSchedule({ name: "Salah", date, startTime: "11:05", durationMin: 10 }),
  );
  const salah = occurrencesForDate(d, date).find((o) => o.name === "Salah")!;
  d = startScheduledActivity(d, salah, at("11:05"));
  d = reconcileScheduledStarts(d, at("11:15"));
  assert.equal(d.activities.find((a) => a.status === "running")?.name, "Rest");
  d = reconcileScheduledStarts(d, at("11:30"));
  assert.equal(
    d.activities.find((a) => a.status === "running")?.name,
    "College",
  );
  assert.equal(d.activities[1].elapsedMs, 20 * minute);
  assert.equal(d.activities[2].elapsedMs, 10 * minute);
});
test("deleted, moved, skipped and completed original plans never silently resume", () => {
  const d = setup(),
    key = d.activities[0].scheduleKey!;
  for (const updated of [
    updateOverride(d, key, { skipped: true }),
    updateOverride(d, key, { completed: true }),
    updateOverride(d, key, { startTime: "14:00" }),
    { ...d, schedules: d.schedules.filter((s) => s.name !== "College") },
  ]) {
    const next = reconcileScheduledStarts(updated, at("11:30"));
    assert.equal(next.activities[0].status, "paused");
    assert.equal(next.activities[1].resumeActivityId, undefined);
  }
});
test("a recurring overnight interruption keeps its occurrence-specific return deadline", () => {
  let d = emptyData();
  d.schedules = [
    {
      ...makeSchedule({
        name: "Night work",
        date,
        startTime: "23:00",
        durationMin: 180,
      }),
      repeat: "daily",
    },
    makeSchedule({ name: "Break", date, startTime: "23:50", durationMin: 30 }),
  ];
  const [work, rest] = occurrencesForDate(d, date);
  d = startScheduledActivity(d, work, at("23:00"));
  d = startScheduledActivity(d, rest, at("23:50"));
  const returnedAt = dateAt("2026-11-19", "00:20");
  d = reconcileScheduledStarts(validateImport({ data: d }).data, returnedAt);
  assert.equal(d.activities[0].runningSince, returnedAt);
  assert.equal(d.activities[0].scheduledEndAt, dateAt("2026-11-19", "02:00"));
  assert.equal(d.activities[0].elapsedMs, 50 * minute);
});
