import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import test from "node:test";
import type { AppData } from "../src/types";
import { confirmAccountabilityGap } from "../src/lib/accountability.ts";
import { emptyConversation, resolveConversation } from "../src/lib/conversation.ts";
import { getDailyRecords } from "../src/lib/history.ts";
import { confirmScheduledStart, reconcileScheduledStarts } from "../src/lib/reminders.ts";
import { dateAt, makeSchedule, occurrencesForDate } from "../src/lib/schedule.ts";
import { emptyData, loadData, saveData, validateImport } from "../src/lib/storage.ts";
import {
  addTime, changeDuration, elapsedMs, finishActivity, pauseActivity,
  reconcileTimers, resumeActivity, startActivity, timerReading,
} from "../src/lib/timer.ts";
import { confirmActivityReport, getConfirmedDay, getPendingReports } from "../src/lib/tracking.ts";

const day = "2026-12-15";
const minute = 60_000;
const at = (clock: string) => dateAt(day, clock);
const now = at("15:00");
const say = (text: string, data: AppData = emptyData(), state = emptyConversation(), time = now) =>
  resolveConversation(text, state, { data, assistantName: "Sobs", now: time });

test("live and paused tracking survives IndexedDB and midnight without a 24-hour expiry", async () => {
  const data = startActivity(emptyData(), { name: "Reading" }, at("23:50"));
  const id = data.activities[0].id;
  const later = at("23:50") + 1500 * minute;
  await saveData(data);
  const restored = await loadData();
  assert.deepEqual(restored, data);
  assert.equal(reconcileTimers(restored, later), restored);
  assert.deepEqual(timerReading(restored.activities[0], later), {
    mode: "elapsed", elapsedMs: 1500 * minute, displayMs: 1500 * minute,
    remainingMs: null, progress: null,
  });
  assert.equal(getDailyRecords(restored, day, later)[0].durationMs, 10 * minute);
  const paused = pauseActivity(restored, id, later);
  await saveData(paused);
  const back = await loadData();
  assert.equal(elapsedMs(back.activities[0], later + 90 * minute), 1500 * minute);
  const resumed = resumeActivity(back, id, later + 90 * minute);
  const done = finishActivity(resumed, id, later + 92 * minute + 345);
  assert.equal(done.activities[0].elapsedMs, 1502 * minute + 345);
  assert.equal(done.activities[0].segments.length, 2);
  assert.equal(finishActivity(done, id, later + 93 * minute), done);
  assert.deepEqual(validateImport({ data: done }).data, done);
});

test("legacy countdowns survive unchanged and inconsistent elapsed backups are refused", () => {
  const old = startActivity(emptyData(), { name: "Study", durationMin: 10 }, now);
  assert.equal("mode" in old.activities[0], false);
  assert.deepEqual(validateImport({ data: old }).data, old);
  const open = startActivity(emptyData(), { name: "Study" }, now);
  for (const patch of [
    { mode: undefined }, { mode: "bad" }, { plannedMs: 1 },
    { status: "expired", runningSince: null }, { scheduleKey: "test" },
  ]) {
    assert.throws(() => validateImport({ data: {
      ...open, activities: [{ ...open.activities[0], ...patch }],
    } }));
  }
  for (const durationMin of [0, -1, NaN, 1441])
    assert.throws(() => startActivity(old, { name: "X", durationMin }, now));
  assert.throws(() => startActivity(old, { name: "X", scheduleKey: "invalid" }, now));
});

test("switching reuses IDs, excludes interruptions and keeps the original countdown", () => {
  let data = startActivity(emptyData(), { name: "Reading" }, now);
  const reading = data.activities[0].id;
  assert.equal(startActivity(data, { name: "reading" }, now + minute), data);
  assert.equal(say("Sobs, track reading", data).command, null);
  data = startActivity(data, { name: "Tea", durationMin: 5 }, now + 3 * minute);
  const tea = data.activities[1].id;
  assert.equal(startActivity(data, { name: "Tea", durationMin: 5 }, now + 4 * minute), data);
  for (const text of ["Switch to reading", "Go back to reading", "Wapas reading shuru karo"])
    assert.deepEqual(say(text, data).command, { type: "resume-id", activityId: reading }, text);
  data = resumeActivity(data, reading, now + 5 * minute);
  assert.equal(say("Resume", data).command, null);
  assert.equal(resumeActivity(data, reading, now + 6 * minute), data);
  assert.equal(timerReading(data.activities[1], now + 6 * minute).remainingMs, 3 * minute);
  assert.equal(say("I finished cooking", data).command, null);
  assert.deepEqual(say("I'm done reading", data).command, { type: "finish-confirmed", activityId: reading });
  data = finishActivity(data, reading, now + 7 * minute);
  assert.equal(data.activities[0].elapsedMs, 5 * minute);
  assert.equal(say("I'm done reading", data).command, null);
  data = resumeActivity(data, tea, now + 10 * minute);
  data = reconcileTimers(data, now + 15 * minute);
  assert.equal(data.activities[1].status, "expired");
  assert.equal(getConfirmedDay(data, day, now + 15 * minute).unconfirmedMs, 10 * minute);
  assert.equal(data.activities.length, 2);
});

test("immediate interruptions, replay and a backward clock cannot duplicate previous intervals", () => {
  let data = startActivity(emptyData(), { name: "A" }, now);
  const a = data.activities[0].id;
  data = resumeActivity(pauseActivity(data, a, now), a, now);
  assert.equal(data.activities[0].status, "running");
  data = pauseActivity(data, a, now + 12 * minute);
  data = startActivity(data, { name: "B" }, now + minute);
  assert.equal(data.activities[1].runningSince, now + 12 * minute);
  assert.equal(elapsedMs(data.activities[1], now + 13 * minute), minute);
  assert.equal(getConfirmedDay(data, day, now + 13 * minute).unconfirmedMs, 13 * minute);
});

test("adding time sets a countdown from now and changing the total preserves elapsed evidence", () => {
  const data = startActivity(emptyData(), { name: "Study" }, now);
  const id = data.activities[0].id;
  const next = now + 8 * minute;
  const countdown = addTime(data, id, 5, next);
  assert.equal(timerReading(countdown.activities[0], next).remainingMs, 5 * minute);
  assert.equal(countdown.activities[0].plannedMs, 13 * minute);
  assert.equal(reconcileTimers(countdown, next + 5 * minute).activities[0].status, "expired");
  const shortened = changeDuration(data, id, 4, next);
  assert.equal(shortened.activities[0].status, "expired");
  assert.equal(shortened.activities[0].elapsedMs, 8 * minute);
  assert.deepEqual(validateImport({ data: shortened }).data, shortened);
});

test("an approved schedule interrupts elapsed tracking only once and makes no automatic claims", () => {
  let data = startActivity(emptyData(), { name: "Writing" }, at("08:00"));
  data.schedules = [makeSchedule({ date: day, name: "Call", startTime: "09:00", durationMin: 10 })];
  data = confirmScheduledStart(data, occurrencesForDate(data, day)[0], at("08:30"));
  data = reconcileScheduledStarts(validateImport({ data }).data, at("09:03"));
  assert.equal(data.activities[0].status, "paused");
  assert.equal(data.activities[0].elapsedMs, 63 * minute);
  data = reconcileScheduledStarts(data, at("09:15"));
  assert.equal(data.activities.length, 2);
  assert.equal(data.activities[1].elapsedMs, 7 * minute);
  assert.equal(data.activities[1].status, "expired");
  const summary = getConfirmedDay(data, day, now);
  assert.equal(summary.totalMs, 0);
  assert.equal(summary.unconfirmedMs, 70 * minute);
  const report = getPendingReports(data)[0];
  data = confirmActivityReport(data, report.activity.id, report.through, 60, [], now);
  assert.equal(getConfirmedDay(data, day, now).totalMs, 60 * minute);
  assert.equal(confirmActivityReport(data, report.activity.id, report.through, 60, [], now), data);
});

test("English and Hinglish starts, interruptions, switches and completions stay bounded", () => {
  for (const [text, name] of [
    ["Sobs, I'm studying Python", "studying Python"], ["Track reading", "reading"],
    ["Start tracking Arabic without a timer", "Arabic"], ["I'm taking a break", "break"],
    ["Now I'm coding", "coding"], ["Switch to lunch", "lunch"],
    ["Main coding kar raha hoon", "coding"], ["Ab padhai shuru karo", "padhai"],
    ["Main Python padh rahi hu", "Python"], ["Kaam track karo", "Kaam"],
    ["Main padhai shuru kar raha hoon", "padhai"], ["Mujhe coding karni hai", "coding"],
    ["Track reading until I stop", "reading"], ["I'm on a break", "break"],
  ]) assert.deepEqual(say(text).command, { type: "start", name }, text);
  assert.deepEqual(say("Switch to lunch for 20 minutes").command,
    { type: "start", name: "lunch", durationMin: 20 });
  const data = startActivity(emptyData(), { name: "padhai" }, now);
  for (const text of ["I got interrupted", "I'll be right back", "Rok do"])
    assert.deepEqual(say(text, data).command, { type: "pause" });
  for (const text of ["I'm done", "Padhai khatam ho gayi", "Ho gaya"])
    assert.deepEqual(say(text, data).command, { type: "finish-confirmed", activityId: data.activities[0].id });
  for (const text of [
    "I'm not studying", "I'm feeling tired", "Start reading later", "Start a timer",
    "Start math for -5 minutes", "Switch to coding or reading", "Start tracking",
    "Main coding nahi kar raha hoon", "Start study and stop", "I'm done with yoga",
    "I'm doing nothing", "Start coding and reading", "I'm having a meeting at six",
  ]) assert.ok([undefined, "clarify"].includes(say(text, data).command?.type), text);
  const q = say("I'm going to read");
  assert.deepEqual(say("Not sure", data, q.state).command, { type: "start", name: "read" });
});

test("a partial completion name is disambiguated before closing the matching activity", () => {
  let data = startActivity(emptyData(), { name: "Math notes" }, now);
  data = startActivity(data, { name: "Math practice" }, now + minute);
  const question = say("I finished Math", data, emptyConversation(), now + minute);
  assert.equal(question.command, null);
  assert.equal(question.state.pending?.kind, "finish-choice");
  assert.deepEqual(say("practice", data, question.state, now + minute).command, {
    type: "finish-confirmed", activityId: data.activities[1].id,
  });
});

test("voluntary logs require confirmation, freeze timestamps and distinguish intentional rest", () => {
  for (const [text, name] of [
    ["I studied Python for 20 minutes", "studying Python"],
    ["I spent the last twenty minutes on reading", "reading"],
    ["I've been reading for the last 20 minutes", "reading"],
    ["Log 20 minutes of reading", "reading"],
    ["Maine bees minute padhai ki", "padhai"],
    ["Main 20 minute se padh raha hu", "padhai"],
  ]) {
    const q = say(text);
    assert.equal(q.command, null);
    assert.deepEqual(say("Yes", emptyData(), q.state, now + minute).command, {
      type: "accountability-record", manual: true, name, start: now - 20 * minute, end: now,
    }, text);
  }
  const q = say("I was resting from 1 PM to 1:30 PM");
  const answer = say("Haan", emptyData(), q.state);
  const cmd = answer.command;
  assert.ok(cmd?.type === "accountability-record");
  const data = confirmAccountabilityGap(emptyData(), cmd, now);
  assert.equal(data.timeRecords?.[0].classification, "intentional-rest");
  assert.equal(getConfirmedDay(data, day, now).totalMs, 30 * minute);
  assert.equal(confirmAccountabilityGap(data, cmd, now), data);
  assert.equal(say("yes", data, answer.state).command, null);
  assert.equal(say("Log tea from 1:25 PM to 2 PM", data).state.pending, null);
  assert.equal(say("Cancel", emptyData(), q.state).command, null);
  assert.equal(say("yes", emptyData(), q.state, now + 3 * minute).command, null);
});

test("past logs reject future, ambiguous or covered intervals and recheck on commit", () => {
  const active = startActivity(emptyData(), { name: "Reading" }, at("14:45"));
  assert.match(say("I studied for 30 minutes", active).reply!, /overlap/);
  for (const text of ["Log tea from 1 to 2", "Log tea from 8 PM to 9 PM", "I was walking"]) {
    const question = say(text);
    assert.equal(say("yes", emptyData(), question.state).command, null);
    const fixed = say("from 1 PM to 2 PM", emptyData(), question.state);
    const cmd = say("yes", emptyData(), fixed.state).command;
    assert.ok(cmd?.type === "accountability-record");
    assert.equal(cmd.start, at("13:00"));
    assert.equal(cmd.end, at("14:00"));
  }
  const question = say("I was walking");
  const range = say("the last 30 minutes", emptyData(), question.state, now + 5000);
  const cmd = say("Yes", emptyData(), range.state, now + 10000).command;
  assert.ok(cmd?.type === "accountability-record");
  assert.equal(cmd.end, now);
  assert.throws(() => confirmAccountabilityGap(active, cmd, now), /tracked or confirmed/);
  const interrupted = say("Start reading", emptyData(), range.state);
  assert.equal(interrupted.command?.type, "start");
  assert.equal(say("yes", emptyData(), interrupted.state).command, null);
});
