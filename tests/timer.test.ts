import assert from "node:assert/strict";
import test from "node:test";
import { emptyData, validateImport } from "../src/lib/storage.ts";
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
} from "../src/lib/timer.ts";
import {
  getDailyRecords,
  getDailySummary,
  localDateKey,
} from "../src/lib/history.ts";

const minute = 60_000;
const start = new Date(2026, 10, 10, 10).getTime();

test("correcting a running timer changes its target in place and preserves timestamp intervals", () => {
  let data = startActivity(
    emptyData(),
    { name: "Python", durationMin: 50 },
    start,
  );
  const id = data.activities[0].id;
  data = changeDuration(data, id, 15, start + 2 * minute);
  assert.equal(data.activities.length, 1);
  assert.equal(data.activities[0].id, id);
  assert.equal(data.activities[0].plannedMs, 15 * minute);
  assert.equal(data.activities[0].elapsedMs, 2 * minute);
  assert.equal(
    remainingMs(data.activities[0], start + 3 * minute),
    12 * minute,
  );
  assert.deepEqual(validateImport({ data }).data, data);
  assert.equal(
    getDailySummary(data, localDateKey(start), start + 3 * minute).totalMs,
    3 * minute,
  );
});

test("a corrected target shorter than elapsed time expires without deleting recorded time", () => {
  let data = startActivity(
    emptyData(),
    { name: "Python", durationMin: 50 },
    start,
  );
  const id = data.activities[0].id;
  data = changeDuration(data, id, 15, start + 20 * minute);
  assert.equal(data.activities[0].status, "expired");
  assert.equal(data.activities[0].plannedMs, 15 * minute);
  assert.equal(elapsedMs(data.activities[0]), 20 * minute);
  assert.equal(remainingMs(data.activities[0]), 0);
  assert.deepEqual(validateImport({ data }).data, data);
  assert.equal(getDailySummary(data, localDateKey(start)).totalMs, 20 * minute);
  const finished = finishActivity(data, id, start + 25 * minute);
  assert.deepEqual(validateImport({ data: finished }).data, finished);
  data = addTime(data, id, 5, start + 25 * minute);
  assert.equal(
    remainingMs(data.activities[0], start + 25 * minute),
    5 * minute,
  );
  assert.equal(data.activities[0].elapsedMs, 20 * minute);
});

test("correcting a paused session never restarts it or interrupts another running timer", () => {
  let data = startActivity(
    emptyData(),
    { name: "Python", durationMin: 50 },
    start,
  );
  const id = data.activities[0].id;
  data = startActivity(
    data,
    { name: "Reels", durationMin: 10 },
    start + minute,
  );
  data = changeDuration(data, id, 15, start + 2 * minute);
  assert.equal(data.activities[0].status, "paused");
  assert.equal(data.activities[1].status, "running");
  assert.equal(data.activities[0].elapsedMs, minute);
  assert.throws(() => changeDuration(data, id, 0), /duration/);
  assert.throws(() => changeDuration(data, id, Number.NaN), /duration/);
});

test("Python pauses at 20 minutes, reels finishes, Python resumes and survives serialization", () => {
  let data = startActivity(
    emptyData(),
    { name: "Study Python", durationMin: 30 },
    start,
  );
  const python = data.activities[0].id;
  data = startActivity(
    data,
    { name: "Watching reels", durationMin: 5 },
    start + 10 * minute,
  );
  assert.equal(data.activities[0].status, "paused");
  assert.equal(
    remainingMs(data.activities[0], start + 12 * minute),
    20 * minute,
  );
  const reels = data.activities[1].id;
  data = finishActivity(data, reels, start + 15 * minute);
  data = resumeActivity(data, python, start + 15 * minute);
  assert.equal(data.activities[1].elapsedMs, 5 * minute);
  data = JSON.parse(JSON.stringify(data));
  data = reconcileTimers(data, start + 20 * minute);
  assert.equal(
    remainingMs(data.activities[0], start + 20 * minute),
    15 * minute,
  );
  assert.equal(
    data.activities.filter((activity) => activity.status === "running").length,
    1,
  );
  assert.equal(
    getDailySummary(data, localDateKey(start), start + 20 * minute).totalMs,
    20 * minute,
  );
});

test("reopening after deadline caps elapsed and repeated reconciliation never double-counts", () => {
  let data = startActivity(
    emptyData(),
    { name: "Python", durationMin: 30 },
    start,
  );
  data = reconcileTimers(data, start + 90 * minute);
  assert.equal(data.activities[0].status, "expired");
  assert.equal(data.activities[0].elapsedMs, 30 * minute);
  assert.equal(data.activities[0].segments[0].end, start + 30 * minute);
  assert.equal(reconcileTimers(data, start + 120 * minute), data);
  data = finishActivity(data, data.activities[0].id, start + 120 * minute);
  assert.equal(data.activities[0].elapsedMs, 30 * minute);
  assert.equal(data.activities[0].segments.length, 1);
});

test("paused timers remain paused after reload and pause/resume does not duplicate intervals", () => {
  let data = startActivity(
    emptyData(),
    { name: "Study", durationMin: 30 },
    start,
  );
  const id = data.activities[0].id;
  data = pauseActivity(data, id, start + 10 * minute);
  data = reconcileTimers(
    JSON.parse(JSON.stringify(data)),
    start + 2 * 60 * minute,
  );
  assert.equal(data.activities[0].status, "paused");
  assert.equal(remainingMs(data.activities[0]), 20 * minute);
  data = resumeActivity(data, id, start + 3 * 60 * minute);
  data = pauseActivity(data, id, start + 3 * 60 * minute + 5 * minute);
  data = pauseActivity(data, id, start + 4 * 60 * minute);
  assert.equal(data.activities[0].elapsedMs, 15 * minute);
  assert.equal(data.activities[0].segments.length, 2);
});

test("adding five minutes to an expired timer resumes it and pauses another timer", () => {
  let data = startActivity(
    emptyData(),
    { name: "Python", durationMin: 1 },
    start,
  );
  const id = data.activities[0].id;
  data = startActivity(
    data,
    { name: "Reels", durationMin: 10 },
    start + 2 * minute,
  );
  data = addTime(data, id, 5, start + 3 * minute);
  assert.equal(data.activities[0].status, "running");
  assert.equal(remainingMs(data.activities[0], start + 3 * minute), 5 * minute);
  assert.equal(data.activities[1].status, "paused");
  assert.equal(data.activities[1].elapsedMs, minute);
  assert.equal(elapsedMs(data.activities[0], start + 4 * minute), 2 * minute);
});

test("history splits intervals at local midnight and scales manual corrections", () => {
  const late = new Date(2026, 10, 10, 23, 50).getTime();
  let data = startActivity(
    emptyData(),
    { name: "Read", durationMin: 30 },
    late,
  );
  data = finishActivity(data, data.activities[0].id, late + 20 * minute);
  assert.equal(getDailyRecords(data, "2026-11-10")[0].durationMs, 10 * minute);
  assert.equal(getDailyRecords(data, "2026-11-11")[0].durationMs, 10 * minute);
  data.activities[0].correctedMs = 40 * minute;
  assert.equal(getDailyRecords(data, "2026-11-10")[0].durationMs, 20 * minute);
  assert.equal(getDailyRecords(data, "2026-11-11")[0].durationMs, 20 * minute);
  assert.equal(getDailyRecords(data, "2026-11-11")[0].manuallyCorrected, true);
});

test("resuming missing/finished/expired activities does not pause the current activity", () => {
  const data = startActivity(
    emptyData(),
    { name: "Work", durationMin: 10 },
    start,
  );
  assert.equal(resumeActivity(data, "missing", start + minute), data);
});

test("a clock moving backward never records overlapping or negative intervals", () => {
  let data = startActivity(
    emptyData(),
    { name: "Work", durationMin: 30 },
    start,
  );
  const id = data.activities[0].id;
  data = pauseActivity(data, id, start + 10 * minute);
  data = resumeActivity(data, id, start + 5 * minute);
  assert.equal(elapsedMs(data.activities[0], start + 7 * minute), 10 * minute);
  data = finishActivity(data, id, start + 12 * minute);
  assert.equal(data.activities[0].elapsedMs, 12 * minute);
  assert.equal(
    data.activities[0].segments[1].start,
    data.activities[0].segments[0].end,
  );
  assert.equal(data.activities[0].endedAt, start + 12 * minute);
});

test("correcting a paused five-minute record to ten minutes still adds five newly tracked minutes after resume", () => {
  let data = startActivity(
    emptyData(),
    { name: "Python", durationMin: 30 },
    start,
  );
  const id = data.activities[0].id;
  data = pauseActivity(data, id, start + 5 * minute);
  data.activities[0].correctedMs = 10 * minute;
  assert.equal(
    getDailySummary(data, localDateKey(start), start + 5 * minute).totalMs,
    10 * minute,
  );
  data = resumeActivity(data, id, start + 10 * minute);
  assert.equal(
    getDailySummary(data, localDateKey(start), start + 15 * minute).totalMs,
    15 * minute,
  );
  data = pauseActivity(data, id, start + 15 * minute);
  assert.equal(data.activities[0].elapsedMs, 10 * minute);
  assert.equal(data.activities[0].correctedMs, 15 * minute);
  assert.equal(
    getDailySummary(data, localDateKey(start), start + 15 * minute).totalMs,
    15 * minute,
  );
  data = pauseActivity(data, id, start + 20 * minute);
  assert.equal(data.activities[0].correctedMs, 15 * minute);
});

test("corrected resumed time remains proportional across local dates before and after settling", () => {
  const late = new Date(2026, 10, 10, 23, 55).getTime();
  let data = startActivity(
    emptyData(),
    { name: "Read", durationMin: 30 },
    late,
  );
  const id = data.activities[0].id;
  data = pauseActivity(data, id, late + 5 * minute);
  data.activities[0].correctedMs = 10 * minute;
  data = resumeActivity(data, id, late + 5 * minute);
  const liveBefore = getDailyRecords(data, "2026-11-10", late + 10 * minute)[0]
    .durationMs;
  const liveAfter = getDailyRecords(data, "2026-11-11", late + 10 * minute)[0]
    .durationMs;
  assert.equal(liveBefore, 7.5 * minute);
  assert.equal(liveAfter, 7.5 * minute);
  data = finishActivity(data, id, late + 10 * minute);
  assert.equal(getDailyRecords(data, "2026-11-10")[0].durationMs, liveBefore);
  assert.equal(getDailyRecords(data, "2026-11-11")[0].durationMs, liveAfter);
});

test("a manually selected category is remembered when the same activity is started again", () => {
  let data = startActivity(
    emptyData(),
    { name: "Python", durationMin: 30, categoryId: "personal" },
    start,
  );
  data = startActivity(
    data,
    { name: "PYTHON", durationMin: 10 },
    start + minute,
  );
  assert.equal(data.activities[1].categoryId, "personal");
  assert.equal(data.categoryMemory.python, "personal");
  assert.throws(
    () =>
      startActivity(data, {
        name: "Other work",
        durationMin: 5,
        categoryId: "missing",
      }),
    /existing category/,
  );
});
