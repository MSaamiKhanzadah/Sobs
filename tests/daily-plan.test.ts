import assert from "node:assert/strict";
import test from "node:test";
import {
  durationFromTimes,
  getDailyPlan,
  makeSchedule,
  occurrencesForDate,
  dateAt,
} from "../src/lib/schedule.ts";
import { emptyData, validateImport } from "../src/lib/storage.ts";
import {
  startActivity,
  startScheduledActivity,
  pauseActivity,
  finishActivity,
  reconcileTimers,
} from "../src/lib/timer.ts";

const date = "2026-11-11";
const hour = 3600000;
test("start/end times include overnight and full-day activities and reject invalid inputs", () => {
  assert.equal(durationFromTimes(date, "09:00", "10:30"), 90);
  assert.equal(durationFromTimes(date, "22:00", "06:00"), 480);
  assert.equal(durationFromTimes(date, "00:00", "00:00"), 1440);
  assert.throws(
    () => durationFromTimes("2026-02-30", "09:00", "10:00"),
    /date|time/,
  );
  assert.throws(() => durationFromTimes(date, "25:00", "10:00"), /valid/);
});
test("a daily plan includes overnight carryover and every gap without double-counting overlaps", () => {
  const d = emptyData();
  d.schedules = [
    makeSchedule({
      name: "Sleep",
      date: "2026-11-10",
      startTime: "22:00",
      durationMin: 480,
    }),
    makeSchedule({ name: "Work", date, startTime: "09:00", durationMin: 120 }),
    makeSchedule({
      name: "Meeting",
      date,
      startTime: "10:00",
      durationMin: 120,
    }),
    makeSchedule({ name: "Rest", date, startTime: "23:00", durationMin: 120 }),
  ];
  const plan = getDailyPlan(d, date);
  assert.deepEqual(
    plan.occurrences.map((o) => o.name),
    ["Sleep", "Work", "Meeting", "Rest"],
  );
  assert.equal(plan.scheduledMs, 10 * hour);
  assert.equal(plan.unscheduledMs, 14 * hour);
  assert.deepEqual(
    plan.gaps.map((g) => [
      (g.start - plan.start) / hour,
      (g.end - plan.start) / hour,
    ]),
    [
      [6, 9],
      [12, 23],
    ],
  );
  assert.equal(getDailyPlan(d, "2026-11-12").scheduledMs, hour);
  assert.equal(getDailyPlan(emptyData(), date).unscheduledMs, 24 * hour);
  assert.equal(getDailyPlan(emptyData(), date).gaps.length, 1);
  assert.deepEqual(validateImport({ data: d }).data, d);
});
test("starting a scheduled occurrence pauses the existing timer and reuses the saved record", () => {
  let d = emptyData();
  d.schedules = [
    makeSchedule({
      name: "Reading",
      date,
      startTime: "10:00",
      durationMin: 30,
    }),
  ];
  const occurrence = occurrencesForDate(d, date)[0];
  d = startActivity(
    d,
    { name: "Python", durationMin: 30 },
    dateAt(date, "09:50"),
  );
  d = startScheduledActivity(d, occurrence, dateAt(date, "10:00"));
  const id = d.activities[1].id;
  assert.equal(d.activities[0].status, "paused");
  assert.equal(
    d.activities[0].plannedMs - d.activities[0].elapsedMs,
    20 * 60000,
  );
  assert.equal(startScheduledActivity(d, occurrence, dateAt(date, "10:01")), d);
  d = validateImport({ data: JSON.parse(JSON.stringify(d)) }).data;
  d = pauseActivity(d, id, dateAt(date, "10:05"));
  d = startScheduledActivity(d, occurrence, dateAt(date, "10:06"));
  assert.equal(d.activities.length, 2);
  assert.equal(d.activities[1].id, id);
  assert.equal(d.activities[1].status, "running");
  d = reconcileTimers(d, dateAt(date, "11:00"));
  assert.equal(
    startScheduledActivity(d, occurrence),
    d,
    "Expired sessions need an explicit extension, not a duplicate start",
  );
  d = finishActivity(d, id, dateAt(date, "11:00"));
  assert.equal(
    startScheduledActivity(d, occurrence),
    d,
    "Finished sessions are not duplicated",
  );
});
