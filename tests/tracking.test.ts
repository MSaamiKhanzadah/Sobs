import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import test from "node:test";
import {
  emptyData,
  loadData,
  saveData,
  validateImport,
} from "../src/lib/storage.ts";
import {
  dateAt,
  makeSchedule,
  occurrencesForDate,
  shiftDate,
} from "../src/lib/schedule.ts";
import { pauseActivity, startScheduledActivity } from "../src/lib/timer.ts";
import {
  confirmActivityReport,
  deleteTimeRecord,
  getConfirmedDay,
  getPendingReports,
  intervalDuration,
  saveTimeRecord,
  subtractIntervals,
} from "../src/lib/tracking.ts";

const date = "2026-11-18",
  minute = 60_000;
const at = (time: string) => dateAt(date, time);
function fixture() {
  let d = emptyData();
  d.schedules = [
    makeSchedule({
      name: "College",
      date,
      startTime: "09:00",
      durationMin: 240,
    }),
  ];
  d = startScheduledActivity(d, occurrencesForDate(d, date)[0], at("09:00"));
  return pauseActivity(d, d.activities[0].id, at("11:00"));
}
const claim = (name: string, start = "09:00", end = "10:00") => ({
  name,
  start: at(start),
  end: at(end),
  categoryId: "personal",
  kind: "unplanned" as const,
});

test("legacy plans and timer estimates never become confirmed without a report", () => {
  const d = fixture();
  const snapshot = structuredClone(d);
  const day = getConfirmedDay(d, date, at("11:30"));
  assert.equal(day.totalMs, 0);
  assert.equal(day.unconfirmedMs, 120 * minute);
  assert.equal(getPendingReports(d)[0].durationMs, 120 * minute);
  assert.deepEqual(d, snapshot);
  assert.deepEqual(validateImport({ data: d }).data, d);
  assert.equal(
    day.totalMs + day.unconfirmedMs + day.untrackedMs,
    at("11:30") - day.dayStart,
  );
});
test("partial confirmation allocates only explicit minutes and duplicate reports are idempotent", () => {
  const d = fixture(),
    id = d.activities[0].id;
  const reported = confirmActivityReport(
    d,
    id,
    at("11:00"),
    90,
    [],
    at("11:05"),
  );
  assert.equal(
    getConfirmedDay(reported, date, at("11:05")).totalMs,
    90 * minute,
  );
  assert.equal(getConfirmedDay(reported, date, at("11:05")).unconfirmedMs, 0);
  assert.equal(getPendingReports(reported).length, 0);
  assert.equal(
    confirmActivityReport(reported, id, at("11:00"), 120, [], at("11:06")),
    reported,
  );
  assert.deepEqual(reported.schedules, d.schedules);
  assert.deepEqual(reported.activities, d.activities);
  assert.deepEqual(reported.overrides, []);
  const zero = confirmActivityReport(d, id, at("11:00"), 0, [], at("11:05"));
  assert.equal(getConfirmedDay(zero, date, at("11:05")).totalMs, 0);
  assert.throws(
    () => confirmActivityReport(d, id, at("11:00"), 121, [], at("11:05")),
    /cannot exceed/,
  );
});
test("outside-plan intervals are deducted and a later timer report preserves earlier actual reports", () => {
  const d = fixture(),
    id = d.activities[0].id;
  const extra = claim("Phone", "10:00", "10:15");
  const together = confirmActivityReport(
    d,
    id,
    at("11:00"),
    105,
    [extra],
    at("11:10"),
  );
  const earlier = saveTimeRecord(d, extra, at("11:01"));
  assert.throws(
    () => confirmActivityReport(earlier, id, at("11:00"), 120, [], at("11:10")),
    /cannot exceed/,
  );
  const later = confirmActivityReport(
    earlier,
    id,
    at("11:00"),
    105,
    [],
    at("11:10"),
  );
  for (const result of [together, later]) {
    const day = getConfirmedDay(result, date, at("11:10"));
    assert.equal(day.totalMs, 120 * minute);
    assert.equal(day.unplannedMs, 15 * minute);
    assert.ok(
      day.records.every((r, i) => !i || r.start >= day.records[i - 1].end),
    );
  }
});
test("explicit interval edits and deletions restore earlier overlap without duplicate minutes", () => {
  let d = saveTimeRecord(
    emptyData(),
    { ...claim("Study", "09:00", "11:00"), kind: "planned" },
    at("12:00"),
  );
  d = saveTimeRecord(d, claim("Phone", "10:00", "10:30"), at("12:00"));
  const phone = d.timeRecords!.at(-1)!;
  assert.equal(getConfirmedDay(d, date, at("12:00")).unplannedMs, 30 * minute);
  d = saveTimeRecord(
    d,
    { ...phone, start: at("09:30"), end: at("10:30") },
    at("12:01"),
  );
  const day = getConfirmedDay(d, date, at("12:01"));
  assert.equal(day.totalMs, 120 * minute);
  assert.equal(day.unplannedMs, 60 * minute);
  d = deleteTimeRecord(d, phone.id);
  assert.equal(getConfirmedDay(d, date, at("12:02")).totalMs, 120 * minute);
  assert.equal(getConfirmedDay(d, date, at("12:02")).unplannedMs, 0);
});
test("new edits retain priority after a backward clock adjustment", () => {
  let d = saveTimeRecord(emptyData(), claim("First"), at("13:00"));
  d = saveTimeRecord(d, claim("Second"), at("12:00"));
  assert.equal(
    getConfirmedDay(d, date, at("14:00")).records[0].record.name,
    "Second",
  );
});
test("overlapping reports split at local midnight and total only elapsed time", () => {
  let d = saveTimeRecord(
    emptyData(),
    {
      ...claim("Sleep"),
      start: dateAt("2026-11-17", "23:30"),
      end: at("00:30"),
    },
    at("01:00"),
  );
  d = saveTimeRecord(
    d,
    {
      ...claim("Snack"),
      start: dateAt("2026-11-17", "23:50"),
      end: at("00:10"),
    },
    at("01:01"),
  );
  assert.equal(
    getConfirmedDay(d, "2026-11-17", at("01:01")).totalMs,
    30 * minute,
  );
  assert.equal(getConfirmedDay(d, date, at("01:01")).totalMs, 30 * minute);
  assert.equal(getConfirmedDay(d, "2026-11-19", at("01:01")).untrackedMs, 0);
});
test("confirmed records and report boundaries survive validated backups and IndexedDB", async () => {
  const d = fixture();
  const reported = confirmActivityReport(
    d,
    d.activities[0].id,
    at("11:00"),
    120,
    [],
    at("11:05"),
  );
  const imported = validateImport({
    data: JSON.parse(JSON.stringify(reported)),
  }).data;
  assert.deepEqual(imported, reported);
  await saveData(imported);
  assert.deepEqual(await loadData(), imported);
  for (const patch of [
    { end: at("08:00") },
    { start: Infinity },
    { categoryId: "missing" },
    { kind: "wasted" },
    { activityId: "missing" },
    { updatedAt: 0 },
  ]) {
    assert.throws(() =>
      validateImport({
        data: {
          ...reported,
          timeRecords: [{ ...reported.timeRecords![0], ...patch }],
        },
      }),
    );
  }
  assert.throws(() =>
    validateImport({
      data: {
        ...reported,
        activityReports: [
          { ...reported.activityReports![0], through: at("14:00") },
        ],
      },
    }),
  );
  assert.throws(
    () => saveTimeRecord(d, claim("Future", "13:00", "14:00"), at("12:00")),
    /already happened/,
  );
});
test("interval unions and subtraction partition overlaps without negative or repeated time", () => {
  const all = [
    { start: 0, end: 50 },
    { start: 30, end: 100 },
  ];
  assert.equal(intervalDuration(all), 100);
  assert.deepEqual(
    subtractIntervals(all, [
      { start: 20, end: 40 },
      { start: 35, end: 60 },
    ]),
    [
      { start: 0, end: 20 },
      { start: 60, end: 100 },
    ],
  );
});

test("confirmed full-day records use local calendar boundaries on 23/25-hour DST days", () => {
  for (const [date, nyHours] of [
    ["2026-03-08", 23],
    ["2026-11-01", 25],
  ] as const) {
    const start = dateAt(date, "00:00"),
      end = dateAt(shiftDate(date, 1), "00:00");
    const d = saveTimeRecord(
      emptyData(),
      {
        name: "Reported day",
        categoryId: "other",
        kind: "unplanned",
        start,
        end,
      },
      end,
    );
    const day = getConfirmedDay(d, date, end);
    assert.equal(day.totalMs, end - start);
    assert.equal(day.unconfirmedMs, 0);
    assert.equal(day.untrackedMs, 0);
    if (process.env.TZ === "America/New_York")
      assert.equal(day.totalMs, nyHours * 60 * minute);
  }
});
