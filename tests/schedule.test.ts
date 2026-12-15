import test from "node:test";
import assert from "node:assert/strict";
import {
  occurrencesForDate,
  overlaps,
  conflictsFor,
  updateOverride,
  resolveRecurringConflict,
  dateAt,
  localDate,
  shiftDate,
  findDraftConflicts,
  seriesConflicts,
  makeSchedule,
  validateScheduleDrafts,
  dailyPlannedMs,
  editScheduleOccurrence,
} from "../src/lib/schedule.ts";
import type { AppData, ScheduleItem } from "../src/types";
const item: ScheduleItem = {
  id: "python",
  name: "Python",
  date: "2026-11-09",
  startTime: "17:00",
  durationMin: 60,
  repeat: "weekdays",
  weekdays: [],
  categoryId: "study",
  fixed: false,
};
const data = (): AppData => ({
  version: 1,
  activities: [],
  schedules: [{ ...item }],
  overrides: [],
  categories: [],
  categoryMemory: {},
  reminders: [],
});

test("moving one recurring occurrence across midnight preserves the series, category, and fixed flag", () => {
  const original = data();
  original.schedules[0] = { ...item, startTime: "00:05", fixed: true };
  const occurrence = occurrencesForDate(original, "2026-11-10")[0];
  const shifted = occurrence.start - 15 * 60000;
  const edited = editScheduleOccurrence(original, occurrence, {
    name: occurrence.name,
    date: localDate(shifted),
    startTime: "23:50",
    durationMin: 60,
  });
  assert.deepEqual(edited.data.schedules[0], original.schedules[0]);
  assert.equal(
    edited.data.overrides.find((o) => o.key === occurrence.key)?.skipped,
    true,
  );
  const replacement = edited.data.schedules.find((s) => s.id === edited.id)!;
  assert.equal(replacement.date, "2026-11-09");
  assert.equal(replacement.startTime, "23:50");
  assert.equal(replacement.repeat, "none");
  assert.equal(replacement.categoryId, item.categoryId);
  assert.equal(replacement.fixed, true);
  assert.equal(
    occurrencesForDate(edited.data, "2026-11-11").find((o) => o.id === item.id)
      ?.startTime,
    "00:05",
  );
});
test("weekday recurrence starts on series date and skips weekends", () => {
  assert.equal(occurrencesForDate(data(), "2026-11-06").length, 0);
  assert.equal(occurrencesForDate(data(), "2026-11-09").length, 1);
  assert.equal(occurrencesForDate(data(), "2026-11-14").length, 0);
  assert.equal(
    occurrencesForDate(data(), "2026-11-16")[0].key,
    "python:2026-11-16",
  );
});
test("daily and selected weekday recurrence use local calendar dates", () => {
  const d = data();
  d.schedules[0].repeat = "daily";
  assert.equal(occurrencesForDate(d, "2026-11-14").length, 1);
  d.schedules[0].repeat = "custom";
  d.schedules[0].weekdays = [0, 2];
  assert.equal(occurrencesForDate(d, "2026-11-10").length, 1);
  assert.equal(occurrencesForDate(d, "2026-11-11").length, 0);
});
test("one occurrence edit and skip leave the recurring series unchanged", () => {
  const original = data();
  const edited = updateOverride(original, "python:2026-11-10", {
    startTime: "18:30",
    durationMin: 30,
    name: "Python exercises",
    completed: true,
  });
  assert.equal(occurrencesForDate(edited, "2026-11-10")[0].startTime, "18:30");
  assert.equal(occurrencesForDate(edited, "2026-11-10")[0].completed, true);
  assert.equal(occurrencesForDate(edited, "2026-11-11")[0].startTime, "17:00");
  const skipped = resolveRecurringConflict(
    edited,
    occurrencesForDate(edited, "2026-11-10")[0],
    "skip",
  );
  assert.equal(occurrencesForDate(skipped, "2026-11-10").length, 0);
  assert.equal(original.overrides.length, 0);
});
test("conflicts have exclusive end boundaries and can be explicitly moved, skipped, or kept", () => {
  const d = data();
  const recurring = occurrencesForDate(d, "2026-11-10")[0];
  const draft = {
    name: "Appointment",
    date: "2026-11-10",
    startTime: "17:30",
    durationMin: 30,
  };
  assert.equal(findDraftConflicts(d, [draft]).length, 1);
  assert.equal(
    findDraftConflicts(d, [{ ...draft, startTime: "18:00" }]).length,
    0,
  );
  assert.equal(resolveRecurringConflict(d, recurring, "keep"), d);
  const moved = resolveRecurringConflict(d, recurring, "move", "18:00");
  assert.equal(findDraftConflicts(moved, [draft]).length, 0);
  assert.throws(() =>
    resolveRecurringConflict(d, { ...recurring, fixed: true }, "move", "18:00"),
  );
  assert.equal(overlaps({ start: 1, end: 2 }, { start: 2, end: 3 }), false);
});
test("conflicts detect activities from previous day crossing midnight", () => {
  const d = data();
  d.schedules = [
    {
      ...item,
      date: "2026-11-09",
      startTime: "23:45",
      durationMin: 60,
      repeat: "none",
    },
  ];
  const candidate = {
    ...occurrencesForDate(d, "2026-11-09")[0],
    id: "b",
    key: "b",
    date: "2026-11-10",
    start: dateAt("2026-11-10", "00:15"),
    end: dateAt("2026-11-10", "00:30"),
  };
  assert.equal(conflictsFor(d, candidate).length, 1);
  assert.equal(localDate(dateAt("2026-11-10", "00:15")), "2026-11-10");
  assert.equal(shiftDate("2026-12-31", 1), "2027-01-01");
});
test("series conflict checks include later one-time tasks and recurring start dates", () => {
  const d = data();
  d.schedules.push({
    ...item,
    id: "later",
    date: "2026-12-21",
    name: "Appointment",
    repeat: "none",
    startTime: "17:30",
  });
  d.schedules.push({
    ...item,
    id: "later-series",
    date: "2027-01-04",
    name: "Practice",
    startTime: "17:30",
  });
  const found = seriesConflicts(d, "python", "2026-11-10");
  assert.deepEqual(
    found.map((o) => o.id),
    ["later", "later-series"],
  );
  assert.equal(
    makeSchedule({
      name: "Test",
      date: "2026-11-10",
      startTime: "13:00",
      durationMin: 10,
    }).categoryId,
    "other",
  );
});
test("schedule preview validates names, real dates, clock times, and finite duration", () => {
  const draft = {
    name: "Python",
    date: "2026-11-10",
    startTime: "17:00",
    durationMin: 30,
  };
  assert.equal(validateScheduleDrafts([draft]), null);
  assert.match(validateScheduleDrafts([])!, /at least one/);
  assert.match(validateScheduleDrafts([{ ...draft, name: " " }])!, /name/);
  assert.match(
    validateScheduleDrafts([{ ...draft, date: "2026-02-30" }])!,
    /valid date/,
  );
  assert.match(
    validateScheduleDrafts([{ ...draft, date: "2026-2-03" }])!,
    /valid date/,
  );
  assert.match(
    validateScheduleDrafts([{ ...draft, startTime: "24:00" }])!,
    /valid start time/,
  );
  for (const durationMin of [NaN, Infinity, 0, 1441])
    assert.match(
      validateScheduleDrafts([{ ...draft, durationMin }])!,
      /duration/,
    );
});
test("schedule preview detects internal overlaps including across midnight but accepts adjacent tasks", () => {
  const draft = {
    name: "Python",
    date: "2026-11-10",
    startTime: "23:45",
    durationMin: 30,
  };
  assert.match(
    validateScheduleDrafts([
      draft,
      { ...draft, name: "Rest", date: "2026-11-11", startTime: "00:05" },
    ])!,
    /overlaps/,
  );
  assert.equal(
    validateScheduleDrafts([
      draft,
      { ...draft, name: "Rest", date: "2026-11-11", startTime: "00:15" },
    ]),
    null,
  );
});
test("daily planned duration clips overnight occurrences to each local date", () => {
  const d = data();
  d.schedules = [
    {
      ...item,
      date: "2026-11-10",
      startTime: "23:45",
      durationMin: 60,
      repeat: "none",
    },
  ];
  assert.equal(dailyPlannedMs(d, "2026-11-09"), 0);
  assert.equal(dailyPlannedMs(d, "2026-11-10"), 15 * 60000);
  assert.equal(dailyPlannedMs(d, "2026-11-11"), 45 * 60000);
  assert.equal(dailyPlannedMs(d, "2026-11-12"), 0);
  d.schedules.push({
    ...item,
    id: "morning",
    date: "2026-11-11",
    startTime: "09:00",
    durationMin: 30,
    repeat: "none",
  });
  assert.equal(dailyPlannedMs(d, "2026-11-11"), 75 * 60000);
});
test("daily planned boundaries use local midnight on daylight-saving transition dates", () => {
  const d = data();
  d.schedules = [
    {
      ...item,
      date: "2026-03-08",
      startTime: "00:00",
      durationMin: 1440,
      repeat: "none",
    },
  ];
  const dayLength =
    dateAt("2026-03-09", "00:00") - dateAt("2026-03-08", "00:00");
  assert.equal(
    dailyPlannedMs(d, "2026-03-08"),
    Math.min(dayLength, 1440 * 60000),
  );
  assert.equal(
    dailyPlannedMs(d, "2026-03-09"),
    Math.max(0, 1440 * 60000 - dayLength),
  );
  d.schedules = [
    {
      ...item,
      date: "2026-03-07",
      startTime: "23:30",
      durationMin: 1440,
      repeat: "none",
    },
  ];
  const overnightEnd = dateAt("2026-03-07", "23:30") + 1440 * 60000;
  const march9Start = dateAt("2026-03-09", "00:00");
  assert.equal(
    dailyPlannedMs(d, "2026-03-09"),
    Math.max(0, overnightEnd - march9Start),
  );
  const candidate = {
    ...occurrencesForDate(d, "2026-03-07")[0],
    id: "test",
    key: "test",
    date: "2026-03-09",
    start: march9Start + 15 * 60000,
    end: march9Start + 45 * 60000,
  };
  assert.equal(
    conflictsFor(d, candidate).length,
    overnightEnd > candidate.start ? 1 : 0,
  );
});
