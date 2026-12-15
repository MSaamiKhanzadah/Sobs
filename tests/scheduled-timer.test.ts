import test from "node:test";
import assert from "node:assert/strict";
import { emptyData, validateImport } from "../src/lib/storage.ts";
import {
  dateAt,
  makeSchedule,
  occurrencesForDate,
  shiftDate,
} from "../src/lib/schedule.ts";
import {
  addTime,
  changeDuration,
  elapsedMs,
  finishActivity,
  pauseActivity,
  reconcileTimers,
  remainingMs,
  resumeActivity,
  startActivity,
  startScheduledActivity,
} from "../src/lib/timer.ts";
import { getDailySummary } from "../src/lib/history.ts";

const date = "2026-11-12";
const minute = 60_000;
const at = (time: string) => dateAt(date, time);
function college() {
  const data = emptyData();
  data.schedules = [
    makeSchedule({
      name: "College",
      date,
      startTime: "09:00",
      durationMin: 240,
    }),
  ];
  return { data, occurrence: occurrencesForDate(data, date)[0] };
}

test("late scheduled starts count down to 1 PM and track only confirmed running time", () => {
  const { data, occurrence } = college();
  for (const [time, remaining] of [
    ["10:20", 160],
    ["10:50", 130],
    ["12:30", 30],
  ] as const) {
    const late = startScheduledActivity(data, occurrence, at(time))
      .activities[0];
    assert.equal(remainingMs(late, at(time)), remaining * minute);
    assert.equal(elapsedMs(late, at(time)), 0);
  }
  const running = startScheduledActivity(data, occurrence, at("10:20"));
  const activity = running.activities[0];
  assert.equal(activity.scheduledEndAt, at("13:00"));
  assert.equal(activity.startedAt, at("10:20"));
  assert.equal(elapsedMs(activity, at("10:20")), 0);
  for (const [time, remaining, tracked] of [
    ["10:20", 160, 0],
    ["10:50", 130, 30],
    ["12:30", 30, 130],
    ["13:00", 0, 160],
    ["14:00", 0, 160],
  ] as const) {
    assert.equal(remainingMs(activity, at(time)), remaining * minute);
    assert.equal(elapsedMs(activity, at(time)), tracked * minute);
    assert.equal(
      getDailySummary(running, date, at(time)).totalMs,
      tracked * minute,
    );
  }
  assert.equal(
    startScheduledActivity(running, occurrence, at("12:30")),
    running,
  );
  const expired = startScheduledActivity(running, occurrence, at("13:00"));
  assert.equal(expired.activities.length, 1);
  assert.equal(expired.activities[0].status, "expired");
  assert.equal(expired.activities[0].elapsedMs, 160 * minute);
  assert.deepEqual(expired.activities[0].segments, [
    { start: at("10:20"), end: at("13:00") },
  ]);
  assert.deepEqual(expired.schedules, data.schedules);
  assert.equal(
    expired.overrides.length,
    0,
    "Expiration is not confirmed task completion",
  );
  assert.deepEqual(validateImport({ data: expired }).data, expired);
  assert.equal(reconcileTimers(expired, at("14:00")), expired);
});

test("pause and resume suspend tracking but never suspend or extend a scheduled deadline", () => {
  const { data, occurrence } = college();
  let state = startScheduledActivity(data, occurrence, at("10:20"));
  const id = state.activities[0].id;
  state = pauseActivity(state, id, at("10:50"));
  assert.equal(remainingMs(state.activities[0], at("11:20")), 100 * minute);
  assert.equal(elapsedMs(state.activities[0], at("11:20")), 30 * minute);
  const paused = validateImport({
    data: JSON.parse(JSON.stringify(state)),
  }).data;
  const expiredWhilePaused = resumeActivity(paused, id, at("13:00"));
  assert.equal(expiredWhilePaused.activities[0].status, "expired");
  assert.equal(expiredWhilePaused.activities[0].elapsedMs, 30 * minute);
  assert.equal(
    reconcileTimers(paused, at("13:00")).activities[0].status,
    "expired",
  );
  state = startScheduledActivity(paused, occurrence, at("12:30"));
  assert.equal(remainingMs(state.activities[0], at("12:30")), 30 * minute);
  state = reconcileTimers(state, at("14:00"));
  assert.equal(state.activities[0].elapsedMs, 60 * minute);
  assert.deepEqual(state.activities[0].segments, [
    { start: at("10:20"), end: at("10:50") },
    { start: at("12:30"), end: at("13:00") },
  ]);
  assert.equal(getDailySummary(state, date, at("14:00")).totalMs, 60 * minute);
  assert.equal(state.activities[0].scheduledEndAt, occurrence.end);
  assert.deepEqual(validateImport({ data: state }).data, state);
});

test("unstarted and ended plans do not automatically create tracking or interrupt another timer", () => {
  const { data, occurrence } = college();
  assert.equal(reconcileTimers(data, at("13:00")), data);
  const manual = startActivity(
    data,
    { name: "Project", durationMin: 30 },
    at("12:50"),
  );
  assert.throws(
    () => startScheduledActivity(manual, occurrence, at("13:00")),
    /ended/,
  );
  assert.throws(
    () => startScheduledActivity(manual, occurrence, at("14:00")),
    /ended/,
  );
  assert.equal(manual.activities.length, 1);
  assert.equal(manual.activities[0].status, "running");
  assert.equal(remainingMs(manual.activities[0], at("13:00")), 20 * minute);
});

test("overlapping scheduled timers keep separate deadlines and never modify either commitment", () => {
  const { data, occurrence } = college();
  data.schedules.push(
    makeSchedule({
      name: "Appointment",
      date,
      startTime: "12:00",
      durationMin: 120,
    }),
  );
  const appointments = occurrencesForDate(data, date);
  let state = startScheduledActivity(data, occurrence, at("10:20"));
  state = startScheduledActivity(state, appointments[1], at("12:30"));
  const id = state.activities[0].id;
  assert.equal(state.activities[0].status, "paused");
  assert.equal(state.activities[0].elapsedMs, 130 * minute);
  assert.equal(state.activities[0].scheduledEndAt, at("13:00"));
  assert.equal(state.activities[1].scheduledEndAt, at("14:00"));
  state = resumeActivity(state, id, at("13:00"));
  assert.equal(state.activities[0].status, "expired");
  assert.equal(
    state.activities[1].status,
    "running",
    "An ended session cannot interrupt the active one",
  );
  assert.deepEqual(state.schedules, data.schedules);
  assert.deepEqual(state.overrides, data.overrides);
});

test("recurring overnight occurrences retain their own local midnight-aware deadlines after reload", () => {
  const data = emptyData();
  data.schedules = [
    {
      ...makeSchedule({
        name: "Night study",
        date,
        startTime: "23:00",
        durationMin: 150,
      }),
      repeat: "daily",
      endTime: "01:30",
    },
  ];
  const occurrence = occurrencesForDate(data, date)[0];
  const nextDate = shiftDate(date, 1);
  const acrossMidnight = startScheduledActivity(
    data,
    occurrence,
    dateAt(date, "23:30"),
  );
  assert.equal(
    getDailySummary(acrossMidnight, date, dateAt(nextDate, "04:00")).totalMs,
    30 * minute,
  );
  assert.equal(
    getDailySummary(acrossMidnight, nextDate, dateAt(nextDate, "04:00"))
      .totalMs,
    90 * minute,
  );
  let state = startScheduledActivity(
    data,
    occurrence,
    dateAt(nextDate, "00:30"),
  );
  assert.equal(
    remainingMs(state.activities[0], dateAt(nextDate, "00:30")),
    60 * minute,
  );
  state = reconcileTimers(
    validateImport({ data: JSON.parse(JSON.stringify(state)) }).data,
    dateAt(nextDate, "04:00"),
  );
  assert.equal(state.activities[0].status, "expired");
  assert.equal(state.activities[0].elapsedMs, 60 * minute);
  assert.equal(
    getDailySummary(state, date, dateAt(nextDate, "04:00")).totalMs,
    0,
  );
  assert.equal(
    getDailySummary(state, nextDate, dateAt(nextDate, "04:00")).totalMs,
    60 * minute,
  );
  const nextOccurrence = occurrencesForDate(state, nextDate)[0];
  state = startScheduledActivity(
    state,
    nextOccurrence,
    dateAt(nextDate, "23:50"),
  );
  assert.equal(state.activities.length, 2);
  assert.notEqual(
    state.activities[0].scheduleKey,
    state.activities[1].scheduleKey,
  );
  assert.equal(
    state.activities[1].scheduledEndAt,
    dateAt(shiftDate(date, 2), "01:30"),
  );
  assert.equal(
    remainingMs(state.activities[1], dateAt(nextDate, "23:50")),
    100 * minute,
  );
});

test("legacy active scheduled records acquire deadlines without altering recorded history", () => {
  const { data, occurrence } = college();
  let state = startScheduledActivity(data, occurrence, at("10:20"));
  state = pauseActivity(state, state.activities[0].id, at("10:50"));
  delete state.activities[0].scheduledEndAt;
  const original = structuredClone(state.activities[0]);
  state = reconcileTimers(state, at("12:30"));
  assert.deepEqual(state.activities[0], {
    ...original,
    scheduledEndAt: occurrence.end,
  });
  assert.equal(remainingMs(state.activities[0], at("12:30")), 30 * minute);
  state = resumeActivity(state, original.id, at("12:30"));
  delete state.activities[0].scheduledEndAt;
  state = reconcileTimers(state, at("14:00"));
  assert.equal(state.activities[0].elapsedMs, 60 * minute);
  assert.equal(state.activities[0].status, "expired");
  delete state.activities[0].scheduledEndAt;
  const legacyExpired = structuredClone(state.activities[0]);
  state = reconcileTimers(state, at("14:00"));
  assert.deepEqual(state.activities[0], {
    ...legacyExpired,
    scheduledEndAt: occurrence.end,
  });
  const finished = finishActivity(state, original.id, at("14:00"));
  delete finished.activities[0].scheduledEndAt;
  assert.equal(reconcileTimers(finished, at("15:00")), finished);
});

test("duration adjustments cannot change scheduled deadlines; explicit manual timers remain adjustable", () => {
  const { data, occurrence } = college();
  const state = startScheduledActivity(data, occurrence, at("10:20"));
  const snapshot = structuredClone(state);
  assert.throws(
    () => addTime(state, state.activities[0].id, 5, at("12:00")),
    /deadlines stay fixed/,
  );
  assert.throws(
    () => changeDuration(state, state.activities[0].id, 10, at("12:00")),
    /deadlines stay fixed/,
  );
  assert.deepEqual(state, snapshot);
  let continued = startActivity(
    reconcileTimers(state, at("13:00")),
    { name: "College", durationMin: 5 },
    at("13:00"),
  );
  assert.equal(continued.activities[1].scheduleKey, undefined);
  assert.equal(continued.activities[1].scheduledEndAt, undefined);
  continued = addTime(continued, continued.activities[1].id, 5, at("13:01"));
  assert.equal(remainingMs(continued.activities[1], at("13:01")), 9 * minute);
  assert.equal(continued.activities[0].scheduledEndAt, occurrence.end);
});

test("saved deadline survives plan removal and rejects invalid imported timestamps", () => {
  const { data, occurrence } = college();
  const state = startScheduledActivity(data, occurrence, at("10:20"));
  const removed = { ...state, schedules: [] };
  const restored = validateImport({ data: removed }).data;
  assert.equal(
    reconcileTimers(restored, at("14:00")).activities[0].elapsedMs,
    160 * minute,
  );
  for (const deadline of [NaN, Infinity, -1, "13:00"]) {
    assert.throws(
      () =>
        validateImport({
          data: {
            ...state,
            activities: [{ ...state.activities[0], scheduledEndAt: deadline }],
          },
        }),
      /deadline/,
    );
  }
  const unlinked = { ...state.activities[0] };
  delete unlinked.scheduleKey;
  assert.throws(
    () => validateImport({ data: { ...state, activities: [unlinked] } }),
    /occurrence key/,
  );
});

test("recurring local end clocks remain deadline-based on daylight-saving transition nights", () => {
  const data = emptyData();
  data.schedules = [
    {
      ...makeSchedule({
        name: "Sleep",
        date: "2026-10-30",
        startTime: "22:00",
        durationMin: 480,
      }),
      repeat: "daily",
      endTime: "06:00",
    },
  ];
  const occurrence = occurrencesForDate(data, "2026-10-31")[0];
  const start = dateAt("2026-11-01", "00:30"),
    end = dateAt("2026-11-01", "06:00");
  const running = startScheduledActivity(data, occurrence, start);
  assert.equal(running.activities[0].scheduledEndAt, end);
  assert.equal(remainingMs(running.activities[0], start), end - start);
  const expired = reconcileTimers(running, end + 60 * minute);
  assert.equal(expired.activities[0].elapsedMs, end - start);
  assert.equal(expired.activities[0].segments[0].end, end);
  assert.equal(expired.activities[0].status, "expired");
  assert.equal(
    getDailySummary(expired, "2026-11-01", end + 60 * minute).totalMs,
    end - start,
  );
});
