import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import test from "node:test";
import {
  accountabilityGaps,
  CHECK_IN_QUESTION,
  confirmAccountabilityGap,
  dismissAccountabilityGap,
  resetAccountability,
  scheduledAttention,
  tickAccountability,
} from "../src/lib/accountability.ts";
import {
  defaultPreferences,
  emptyData,
  loadData,
  saveData,
  validateImport,
} from "../src/lib/storage.ts";
import {
  dateAt,
  makeSchedule,
  occurrencesForDate,
} from "../src/lib/schedule.ts";
import {
  pauseActivity,
  startActivity,
  startScheduledActivity,
} from "../src/lib/timer.ts";
import {
  classifyTimeRecord,
  confirmActivityReport,
  getConfirmedDay,
  saveTimeRecord,
} from "../src/lib/tracking.ts";
import {
  emptyConversation,
  resolveConversation,
  type ConversationState,
} from "../src/lib/conversation.ts";

const day = "2026-11-18",
  minute = 60_000;
const at = (time: string, date = day) => dateAt(date, time);
const preferences = { ...defaultPreferences };
const available = { visible: true, busy: false };

test("DND duration follow-ups stay separate from timer commands and expire normally", () => {
  const now = at("09:00");
  const env = { data: emptyData(), assistantName: "Sobs", now };
  const answer = (text: string, state = emptyConversation()) =>
    resolveConversation(text, state, env);
  assert.deepEqual(answer("Boss, don’t disturb me for one hour.").command, {
    type: "accountability-dnd",
    minutes: 60,
  });
  const pending = answer("Pause reminders");
  assert.match(pending.question!, /How long/);
  assert.deepEqual(answer("Half an hour", pending.state).command, {
    type: "accountability-dnd",
    minutes: 30,
  });
  assert.equal(answer("Pause my timer", pending.state).command?.type, "pause");
  assert.equal(
    resolveConversation("30 minutes", pending.state, {
      ...env,
      now: now + 3 * minute,
    }).command?.type,
    "clarify",
  );
  assert.equal(
    answer("Resume reminders").command?.type,
    "accountability-resume",
  );
});

test("a retrospective answer needs a fresh confirmation and leaves normal commands available", () => {
  const now = at("09:00");
  const env = { data: emptyData(), assistantName: "Sobs", now };
  const gap = { start: at("08:10"), end: at("08:40") };
  const state: ConversationState = {
    recentTimer: null,
    pending: {
      kind: "accountability",
      context: { stage: "gap-activity", ...gap },
      expiresAt: now + minute,
      question: "What were you doing?",
    },
  };
  const answer = resolveConversation("I was having lunch", state, env);
  assert.equal(answer.command, null);
  assert.equal(
    resolveConversation("Yes", answer.state, env).command?.type,
    "accountability-record",
  );
  assert.deepEqual(resolveConversation("Not now", answer.state, env).command, {
    type: "accountability-decline",
    gap,
  });
  assert.equal(
    resolveConversation("yes", answer.state, { ...env, now: now + 3 * minute })
      .command,
    null,
  );
  assert.equal(
    resolveConversation("Hold on", state, env).command?.type,
    "pause",
  );
  assert.equal(
    resolveConversation("Start Python for 10 minutes", state, env).command
      ?.type,
    "start",
  );
});

test("legacy backups gain defaults and validation rejects invalid accountability settings", () => {
  const data = emptyData();
  const prefs = validateImport({
    data,
    preferences: { assistantName: "Mira" },
  }).preferences!;
  assert.equal(prefs.assistantName, "Mira");
  assert.equal(prefs.proactiveIntervalMinutes, 5);
  assert.equal(prefs.proactiveLimit, 3);
  for (const patch of [
    { proactiveLimit: 1.5 },
    { proactiveIntervalMinutes: 0 },
    { proactiveVoice: "yes" },
    { dndUntil: -1 },
  ]) {
    assert.throws(() => validateImport({ data, preferences: patch }));
  }
});

test("classifying an older record leaves overlap ownership, activity category and duration intact", () => {
  const now = at("13:00");
  let data = confirmAccountabilityGap(
    emptyData(),
    { name: "Lunch", start: at("12:00"), end: at("12:40") },
    now,
  );
  const record = data.timeRecords![0];
  data = saveTimeRecord(
    data,
    {
      name: "Call",
      categoryId: "work",
      kind: "unplanned",
      start: at("12:20"),
      end: at("12:30"),
    },
    now + 1,
  );
  const dayBefore = getConfirmedDay(data, day, now);
  const classified = classifyTimeRecord(data, record.id, "necessary");
  assert.equal(classified.timeRecords![0].categoryId, record.categoryId);
  assert.equal(classified.timeRecords![0].updatedAt, record.updatedAt);
  const projection = (d: typeof dayBefore) =>
    d.records.map((r) => [r.record.name, r.start, r.end]);
  assert.deepEqual(
    projection(getConfirmedDay(classified, day, now)),
    projection(dayBefore),
  );
  assert.equal(
    validateImport({ data: classified }).data.timeRecords![0].classification,
    "necessary",
  );
  assert.deepEqual(classifyTimeRecord(classified, record.id), data);
  assert.throws(() =>
    validateImport({
      data: { ...data, timeRecords: [{ ...record, classification: "auto" }] },
    }),
  );
});
const hasOverlap = (
  gaps: { start: number; end: number }[],
  start: number,
  end: number,
) => gaps.some((gap) => gap.start < end && gap.end > start);

test("idle check-ins wait for their interval and cannot duplicate within a tick", () => {
  const original = emptyData();
  const initial = tickAccountability(
    original,
    preferences,
    at("09:00"),
    available,
  );
  assert.equal(initial.prompt, undefined);
  assert.equal(initial.data.accountability?.nextAt, at("09:05"));
  assert.equal(original.accountability, undefined);
  const first = tickAccountability(
    initial.data,
    preferences,
    at("09:05"),
    available,
  );
  assert.deepEqual(first.prompt, {
    kind: "check-in",
    question: CHECK_IN_QUESTION,
  });
  assert.equal(first.data.accountability?.attempts, 1);
  const duplicate = tickAccountability(
    first.data,
    preferences,
    at("09:05"),
    available,
  );
  assert.equal(duplicate.data, first.data);
  assert.equal(duplicate.prompt, undefined);
  const disabled = { ...preferences, proactiveEnabled: false };
  assert.equal(
    tickAccountability(original, disabled, at("09:00"), available).data,
    original,
  );
});

test("finite limits stop total prompts while unlimited reminders keep their interval", () => {
  let data = resetAccountability(emptyData(), preferences, at("09:00"));
  for (const time of ["09:05", "09:10", "09:15"]) {
    const result = tickAccountability(data, preferences, at(time), available);
    assert.ok(result.prompt);
    data = result.data;
  }
  assert.equal(data.accountability?.attempts, 3);
  const stopped = tickAccountability(data, preferences, at("10:00"), available);
  assert.equal(stopped.prompt, undefined);
  assert.equal(stopped.data, data);
  const unlimited = { ...preferences, proactiveUnlimited: true };
  const continued = tickAccountability(data, unlimited, at("10:00"), available);
  assert.ok(continued.prompt);
  assert.equal(continued.data.accountability?.attempts, 4);
  assert.equal(continued.data.accountability?.nextAt, at("10:05"));
  const responded = resetAccountability(
    continued.data,
    preferences,
    at("10:01"),
  );
  assert.equal(responded.accountability?.attempts, 0);
  assert.equal(responded.accountability?.nextAt, at("10:06"));
});

test("running activities suppress check-ins without rewriting state on every clock tick", () => {
  let data = resetAccountability(emptyData(), preferences, at("09:00"));
  data = tickAccountability(data, preferences, at("09:05"), available).data;
  data = startActivity(data, { name: "Python", durationMin: 60 }, at("09:06"));
  const running = tickAccountability(data, preferences, at("09:06"), available);
  assert.equal(running.prompt, undefined);
  assert.equal(running.data.accountability?.attempts, 0);
  const stillRunning = tickAccountability(
    running.data,
    preferences,
    at("09:30"),
    available,
  );
  assert.equal(stillRunning.data, running.data);
  assert.equal(stillRunning.prompt, undefined);
  const paused = pauseActivity(
    stillRunning.data,
    data.activities[0].id,
    at("09:30"),
  );
  const idle = tickAccountability(paused, preferences, at("09:30"), available);
  assert.equal(idle.prompt, undefined);
  assert.equal(idle.data.accountability?.nextAt, at("09:35"));
});

test("hidden tabs and other conversations preserve attempts and return without backlog bursts", () => {
  const data = resetAccountability(emptyData(), preferences, at("09:00"));
  for (const guard of [
    { visible: false, busy: false },
    { visible: true, busy: true },
  ]) {
    const suppressed = tickAccountability(
      data,
      preferences,
      at("12:00"),
      guard,
    );
    assert.equal(suppressed.prompt, undefined);
    assert.equal(suppressed.data, data);
  }
  const returned = tickAccountability(
    data,
    preferences,
    at("12:00"),
    available,
  );
  assert.equal(returned.data.accountability?.attempts, 1);
  assert.equal(returned.data.accountability?.nextAt, at("12:05"));
  assert.equal(
    tickAccountability(returned.data, preferences, at("12:00") + 500, available)
      .prompt,
    undefined,
  );
});

test("DND survives a validated refresh and expires at its absolute timestamp", async () => {
  const dnd = { ...preferences, dndUntil: at("10:00") };
  const data = resetAccountability(emptyData(), preferences, at("09:00"));
  const quiet = tickAccountability(data, dnd, at("09:15"), available);
  assert.equal(quiet.prompt, undefined);
  assert.equal(quiet.data.accountability?.nextAt, at("10:00"));
  const restored = validateImport(
    JSON.parse(JSON.stringify({ data: quiet.data, preferences: dnd })),
  );
  await saveData(restored.data);
  assert.deepEqual(await loadData(), restored.data);
  const before = tickAccountability(
    restored.data,
    restored.preferences!,
    at("09:59"),
    available,
  );
  assert.equal(before.prompt, undefined);
  assert.equal(before.data, restored.data);
  const after = tickAccountability(
    before.data,
    restored.preferences!,
    at("10:00"),
    available,
  );
  assert.equal(after.prompt?.kind, "check-in");
  assert.equal(after.data.accountability?.attempts, 1);
  assert.equal(
    tickAccountability(after.data, dnd, at("10:00"), available).prompt,
    undefined,
  );
});

test("current, advance, snoozed and approved commitments take precedence until explicitly dismissed", () => {
  const data = emptyData();
  data.schedules = [
    makeSchedule({
      name: "College",
      date: day,
      startTime: "10:00",
      durationMin: 60,
    }),
  ];
  const key = occurrencesForDate(data, day)[0].key;
  const advance = { ...preferences, upcomingMinutes: 5 };
  assert.equal(scheduledAttention(data, advance, at("09:54")), false);
  assert.equal(scheduledAttention(data, advance, at("09:55")), true);
  assert.equal(scheduledAttention(data, preferences, at("10:05")), true);
  const due = tickAccountability(
    resetAccountability(data, preferences, at("09:50")),
    preferences,
    at("10:00"),
    available,
  );
  assert.equal(due.prompt, undefined);
  assert.equal(due.data.accountability?.attempts, 0);
  data.reminders = [{ key, nextAt: at("10:10") }];
  assert.equal(scheduledAttention(data, preferences, at("10:05")), true);
  data.reminders[0].dismissed = true;
  assert.equal(scheduledAttention(data, preferences, at("10:05")), false);
  data.reminders[0].confirmedStartAt = at("10:00");
  assert.equal(scheduledAttention(data, preferences, at("09:30")), true);
  assert.equal(scheduledAttention(data, preferences, at("11:00")), false);
  const started = startScheduledActivity(
    data,
    occurrencesForDate(data, day)[0],
    at("10:00"),
  );
  assert.equal(scheduledAttention(started, preferences, at("10:05")), false);
});

test("gap reminders retain the original interval and exclude all recorded or tracked evidence", () => {
  let data = startActivity(
    emptyData(),
    { name: "Python", durationMin: 120 },
    at("09:00"),
  );
  data = pauseActivity(data, data.activities[0].id, at("10:00"));
  data = confirmActivityReport(
    data,
    data.activities[0].id,
    at("10:00"),
    0,
    [],
    at("10:00"),
  );
  data = saveTimeRecord(
    data,
    {
      name: "Lunch",
      categoryId: "personal",
      kind: "unplanned",
      start: at("10:00"),
      end: at("10:20"),
    },
    at("10:20"),
  );
  assert.equal(
    hasOverlap(accountabilityGaps(data, at("10:30")), at("09:00"), at("10:20")),
    false,
  );
  data = resetAccountability(data, preferences, at("10:20"));
  data = tickAccountability(data, preferences, at("10:25"), available).data;
  const second = tickAccountability(data, preferences, at("10:30"), available);
  assert.equal(second.prompt?.kind, "gap");
  assert.equal(second.prompt?.start, at("10:20"));
  assert.equal(second.prompt?.end, at("10:30"));
  const repeated = tickAccountability(second.data, preferences, at("10:35"), {
    ...available,
    pendingPrompt: second.prompt,
  });
  assert.deepEqual(repeated.prompt, second.prompt);
  const running = startActivity(
    data,
    { name: "Reading", durationMin: 60 },
    at("10:25"),
  );
  assert.equal(
    hasOverlap(
      accountabilityGaps(running, at("10:40")),
      at("10:25"),
      at("10:40"),
    ),
    false,
  );
});

test("declining a gap records no activity and suppression survives refresh and local day rollover", () => {
  const gap = { start: at("23:00"), end: at("23:40") };
  const dismissed = dismissAccountabilityGap(
    emptyData(),
    gap,
    preferences,
    at("23:45"),
  );
  assert.equal(dismissed.timeRecords, undefined);
  assert.equal(dismissed.activities.length, 0);
  assert.equal(
    hasOverlap(accountabilityGaps(dismissed, at("23:50")), gap.start, gap.end),
    false,
  );
  const restored = validateImport({
    data: JSON.parse(JSON.stringify(dismissed)),
  }).data;
  const tomorrow = at("00:10", "2026-11-19");
  const rolled = tickAccountability(restored, preferences, tomorrow, available);
  assert.equal(rolled.data.accountability?.day, "2026-11-19");
  assert.equal(rolled.data.accountability?.attempts, 0);
  assert.equal(
    hasOverlap(accountabilityGaps(rolled.data, tomorrow), gap.start, gap.end),
    false,
  );
});

test("confirmed gaps save once without inferred classification and never replace later user edits", () => {
  const input = { name: "Lunch", start: at("12:00"), end: at("12:40") };
  const initial = resetAccountability(emptyData(), preferences, at("12:45"));
  const saved = confirmAccountabilityGap(initial, input, at("12:45"));
  assert.equal(confirmAccountabilityGap(saved, input, at("12:45")), saved);
  assert.equal(saved.timeRecords?.length, 1);
  assert.equal(saved.timeRecords![0].kind, "unplanned");
  assert.equal(saved.timeRecords![0].classification, undefined);
  assert.equal(getConfirmedDay(saved, day, at("13:00")).totalMs, 40 * minute);
  assert.equal(
    hasOverlap(accountabilityGaps(saved, at("13:00")), input.start, input.end),
    false,
  );
  const corrected = saveTimeRecord(
    saved,
    { ...saved.timeRecords![0], name: "Lunch with family", end: at("12:30") },
    at("12:50"),
  );
  assert.throws(
    () => confirmAccountabilityGap(corrected, input, at("13:00")),
    /now contains/,
  );
  assert.equal(
    hasOverlap(
      accountabilityGaps(corrected, at("13:00")),
      at("12:30"),
      at("12:40"),
    ),
    true,
  );
  assert.equal(corrected.timeRecords?.length, 1);
  assert.deepEqual(saved.activities, initial.activities);
  assert.deepEqual(saved.schedules, initial.schedules);
});

test("a stale gap confirmation rejects new timer or confirmed coverage without overwriting it", () => {
  const input = { name: "Lunch", start: at("12:00"), end: at("12:40") };
  const confirmed = saveTimeRecord(
    emptyData(),
    {
      ...input,
      name: "Phone",
      categoryId: "personal",
      kind: "unplanned",
      start: at("12:20"),
      end: at("12:25"),
    },
    at("13:00"),
  );
  const running = startActivity(
    emptyData(),
    { name: "Study", durationMin: 60 },
    at("12:30"),
  );
  for (const data of [confirmed, running]) {
    const snapshot = structuredClone(data);
    assert.throws(
      () => confirmAccountabilityGap(data, input, at("13:00")),
      /now contains tracked or confirmed time/,
    );
    assert.deepEqual(data, snapshot);
  }
  for (const patch of [
    { end: at("14:00") },
    { start: NaN },
    { end: input.start },
  ]) {
    assert.throws(
      () =>
        confirmAccountabilityGap(
          emptyData(),
          { ...input, ...patch },
          at("13:00"),
        ),
      /valid past interval/,
    );
  }
});

test("midnight-crossing confirmations use local calendar boundaries without double counting", () => {
  const input = {
    name: "Rest",
    start: at("23:30", "2026-11-17"),
    end: at("00:30"),
  };
  const saved = confirmAccountabilityGap(emptyData(), input, at("00:45"));
  assert.equal(
    getConfirmedDay(saved, "2026-11-17", at("00:45")).totalMs,
    30 * minute,
  );
  assert.equal(getConfirmedDay(saved, day, at("00:45")).totalMs, 30 * minute);
  assert.equal(
    hasOverlap(accountabilityGaps(saved, at("00:45")), input.start, input.end),
    false,
  );
  const gaps = accountabilityGaps(emptyData(), at("00:45"));
  assert.equal(gaps[0].start, at("00:00", "2026-11-17"));
  assert.equal(gaps[0].end, at("00:00"));
  assert.deepEqual(gaps[1], { start: at("00:00"), end: at("00:45") });
});
