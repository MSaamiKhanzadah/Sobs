import assert from "node:assert/strict";
import test from "node:test";
import { parseCommand, parseDuration } from "../src/lib/commands.ts";
import {
  emptyConversation,
  rememberTimer,
  resolveConversation,
  CONVERSATION_TIMEOUT_MS,
} from "../src/lib/conversation.ts";
import { emptyData } from "../src/lib/storage.ts";
import {
  addTime,
  changeDuration,
  pauseActivity,
  startActivity,
} from "../src/lib/timer.ts";
import type { AppData } from "../src/types";

const now = new Date(2026, 10, 11, 10).getTime();
const environment = (data: AppData, time = now) => ({
  data,
  now: time,
  assistantName: "Sobs",
});
const running = () =>
  startActivity(emptyData(), { name: "Python", durationMin: 30 }, now);

test("casual English and bounded Hinglish controls preserve confirmation and target rules", () => {
  const data = running();
  for (const text of ["Take a break", "Pause for now", "Rok do", "Zara pause karo"])
    assert.deepEqual(resolveConversation(text, emptyConversation(), environment(data)).command, { type: "pause" }, text);
  const paused = pauseActivity(data, data.activities[0].id, now);
  for (const text of ["Keep going", "Continue working", "Phir se chalu karo"])
    assert.deepEqual(resolveConversation(text, emptyConversation(), environment(paused)).command, { type: "resume-id", activityId: data.activities[0].id }, text);
  for (const text of ["Stop tracking", "End the timer", "Band karo", "Ho gaya"])
    assert.equal(resolveConversation(text, emptyConversation(), environment(data)).state.pending?.kind, "finish", text);
  for (const text of ["Aur paanch minute add do", "Paanch minute aur de do"])
    assert.deepEqual(resolveConversation(text, emptyConversation(), environment(data)).command, { type: "extend-id", activityId: data.activities[0].id, minutes: 5 }, text);
});

test("casual starts retain activity names and ambiguous actions do not execute", () => {
  for (const [text, name, durationMin] of [
    ["Mujhe Python ke liye aadha ghanta padhna hai", "Python", 30],
    ["Shuru karo Arabic for pandrah minute", "Arabic", 15],
    ["Start reading for an hour and a half", "reading", 90],
  ] as const)
    assert.deepEqual(resolveConversation(text, emptyConversation(), environment(emptyData())).command, { type: "start", name, durationMin }, text);
  for (const text of ["Pause and resume", "Start Python for ten minutes then stop", "Stop then start"])
    assert.equal(resolveConversation(text, emptyConversation(), environment(running())).command?.type, "clarify", text);
  assert.equal(resolveConversation("Start Python for thodi der", emptyConversation(), environment(emptyData())).command, null);
  assert.equal(parseDuration("paanch minutes"), 5);
  assert.equal(parseDuration("dedh ghanta"), 90);
});

test("references and corrected gap explanations remain bound to the original question", () => {
  const data = running();
  assert.equal(resolveConversation("Stop that", emptyConversation(), environment(data)).state.pending?.kind, "finish");
  const paused = pauseActivity(data, data.activities[0].id, now);
  assert.deepEqual(resolveConversation("Go back to Python", emptyConversation(), environment(paused)).command, { type: "resume-id", activityId: data.activities[0].id });
  const question = {
    ...emptyConversation(),
    pending: {
      kind: "accountability" as const,
      question: "What were you doing?",
      context: { stage: "gap-activity" as const, start: now - 300_000, end: now },
      expiresAt: now + 30_000,
    },
  };
  const first = resolveConversation("I was resting", question, environment(emptyData()));
  assert.equal(first.state.pending?.kind, "accountability");
  assert.equal(first.command, null);
  const corrected = resolveConversation("Actually I was reading", first.state, environment(emptyData()));
  assert.match(corrected.question!, /reading/);
  assert.equal(corrected.command, null);
  assert.deepEqual(resolveConversation("Yes", corrected.state, environment(emptyData())).command, {
    type: "accountability-record", name: "reading", start: now - 300_000, end: now,
  });
  assert.equal(resolveConversation("Yes", corrected.state, environment(emptyData(), now + CONVERSATION_TIMEOUT_MS + 1)).command, null);
});

test("extension variations resolve to the same active timer with safe implied minutes", () => {
  const data = running();
  const snapshot = structuredClone(data);
  for (const [text, minutes] of [
    ["Add 5 minutes.", 5],
    ["Add 5 more.", 5],
    ["Give me another 5.", 5],
    ["Give me another ten.", 10],
    ["Five more minutes.", 5],
    ["Extend it by 15.", 15],
    ["I need 10 extra minutes.", 10],
    ["Increase my timer by 5 minutes.", 5],
    ["Give me five more minutes.", 5],
    ["Please add twenty-five more.", 25],
  ] as const) {
    const result = resolveConversation(
      text,
      emptyConversation(),
      environment(data),
    );
    assert.deepEqual(
      result.command,
      { type: "extend-id", activityId: data.activities[0].id, minutes },
      text,
    );
    assert.equal(result.state.pending, null);
  }
  assert.deepEqual(data, snapshot, "Parsing never mutates timer data");
  assert.equal(
    parseCommand("Add 5 more").type,
    "clarify",
    "Stateless parsing cannot invent units without context",
  );
});

test("control intents distinguish a temporary pause, resume, and confirmed finish", () => {
  const data = running();
  for (const text of [
    "Pause.",
    "Pause it.",
    "Hold on.",
    "Stop counting for now.",
  ])
    assert.deepEqual(
      resolveConversation(text, emptyConversation(), environment(data)).command,
      { type: "pause" },
      text,
    );
  const paused = pauseActivity(data, data.activities[0].id, now);
  for (const text of [
    "Resume.",
    "Continue.",
    "Carry on.",
    "Start counting again.",
  ])
    assert.deepEqual(
      resolveConversation(text, emptyConversation(), environment(paused))
        .command,
      { type: "resume-id", activityId: data.activities[0].id },
      text,
    );
  for (const text of [
    "I'm done.",
    "Finished.",
    "End this session.",
    "Stop this activity.",
  ]) {
    const result = resolveConversation(
      text,
      emptyConversation(),
      environment(data),
    );
    assert.equal(result.command, null, text);
    assert.equal(result.state.pending?.kind, "finish", text);
  }
});

test("natural starts and spoken fractions keep the intended activity and duration", () => {
  for (const [text, name, durationMin] of [
    ["Study Python for 30 minutes.", "Study Python", 30],
    ["Study Python for half an hour.", "Study Python", 30],
    ["I'm going to study Python for half an hour.", "study Python", 30],
    ["Start a 20-minute reading session.", "reading", 20],
    ["I'll watch reels for 10 minutes.", "watch reels", 10],
    ["Read for a quarter of an hour.", "Read", 15],
  ] as const)
    assert.deepEqual(
      resolveConversation(text, emptyConversation(), environment(emptyData()))
        .command,
      { type: "start", name, durationMin },
      text,
    );
  for (const [text, duration] of [
    ["five", 5],
    ["ten", 10],
    ["fifteen", 15],
    ["twenty", 20],
    ["half an hour", 30],
    ["quarter of an hour", 15],
    ["an hour", 60],
    ["one and a half hours", 90],
  ] as const)
    assert.equal(parseDuration(text, true), duration, text);
  for (const text of [
    "five five minutes",
    "ten twenty minutes",
    "twenty zero minutes",
    "-5",
    "0",
    "25 hours",
    "five minutes and delete everything",
    "an",
  ])
    assert.equal(parseDuration(text, true), null, text);
  assert.equal(parseDuration("15"), null, "Bare quantities need context");
});

test("a recent unitless correction changes the existing target and preserves elapsed time", () => {
  const data = startActivity(
    emptyData(),
    { name: "Python", durationMin: 50 },
    now,
  );
  const id = data.activities[0].id;
  const state = rememberTimer(emptyConversation(), id, now);
  const result = resolveConversation(
    "No, I meant 15.",
    state,
    environment(data, now + 60_000),
  );
  assert.deepEqual(result.command, {
    type: "correct-duration",
    activityId: id,
    durationMin: 15,
  });
  const corrected = changeDuration(data, id, 15, now + 60_000);
  assert.equal(corrected.activities.length, 1);
  assert.equal(corrected.activities[0].id, id);
  assert.equal(corrected.activities[0].elapsedMs, 60_000);
  assert.equal(corrected.activities[0].plannedMs, 15 * 60_000);
  assert.equal(
    resolveConversation(
      "No, I meant 15",
      state,
      environment(data, now + CONVERSATION_TIMEOUT_MS + 1),
    ).command,
    null,
  );
});

test("partial adjustments ask a specific question and short answers use that target", () => {
  const data = running();
  const result = resolveConversation(
    "Add more time.",
    emptyConversation(),
    environment(data),
  );
  assert.equal(result.command, null);
  assert.equal(result.question, "How many minutes should I add?");
  const answer = resolveConversation("ten", result.state, environment(data));
  assert.deepEqual(answer.command, {
    type: "extend-id",
    activityId: data.activities[0].id,
    minutes: 10,
  });
  const question = resolveConversation(
    "Start studying Python for...",
    emptyConversation(),
    environment(emptyData()),
  );
  assert.match(question.question!, /How long.*study Python/);
  assert.deepEqual(
    resolveConversation(
      "Half an hour.",
      question.state,
      environment(emptyData()),
    ).command,
    { type: "start", name: "studying Python", durationMin: 30 },
  );
});

test("missing or ambiguous timer targets never cause a guessed adjustment or resume", () => {
  const none = resolveConversation(
    "Add 5 more.",
    emptyConversation(),
    environment(emptyData()),
  );
  assert.equal(none.command, null);
  assert.match(none.question!, /What activity.*extend/);
  let data = running();
  data = startActivity(data, { name: "Reading", durationMin: 20 }, now);
  data = pauseActivity(data, data.activities[1].id, now);
  const snapshot = structuredClone(data);
  const resume = resolveConversation(
    "Continue",
    emptyConversation(),
    environment(data),
  );
  assert.equal(resume.command, null);
  assert.equal(resume.state.pending?.kind, "resume-choice");
  assert.match(resume.question!, /Which activity.*resume/);
  const extension = resolveConversation(
    "Add 5 more",
    emptyConversation(),
    environment(data),
  );
  assert.equal(extension.command, null);
  const choice = resolveConversation(
    "Reading",
    extension.state,
    environment(data),
  );
  assert.deepEqual(choice.command, {
    type: "extend-id",
    activityId: data.activities[1].id,
    minutes: 5,
  });
  assert.deepEqual(data, snapshot);
});

test("replacing a timer duration is distinct from adding time and creates no activity", () => {
  const data = running();
  const set = resolveConversation(
    "Set my timer to five minutes.",
    emptyConversation(),
    environment(data),
  );
  assert.deepEqual(set.command, {
    type: "correct-duration",
    activityId: data.activities[0].id,
    durationMin: 5,
  });
  const unitless = resolveConversation(
    "Set timer to 5",
    emptyConversation(),
    environment(data),
  );
  assert.deepEqual(unitless.command, set.command);
  const added = addTime(data, data.activities[0].id, 5, now);
  const replaced = changeDuration(data, data.activities[0].id, 5, now);
  assert.equal(added.activities[0].plannedMs, 35 * 60_000);
  assert.equal(replaced.activities[0].plannedMs, 5 * 60_000);
  assert.equal(added.activities.length, 1);
  assert.equal(replaced.activities.length, 1);
  assert.equal(
    resolveConversation(
      "Set timer to 5",
      emptyConversation(),
      environment(emptyData()),
    ).command,
    null,
  );
});

test("unrelated, negated, multi-action, and malformed speech cannot mutate timers", () => {
  const data = running();
  for (const text of [
    "I studied Python for 30 minutes",
    "My friend said add five minutes",
    "Don't pause it",
    "I'm not done",
    "Five more minutes of sunlight would help",
    "Add five minutes then stop the timer",
    "Start a 20-minute reading session then stop the timer",
    "Start a 20-minute reading session and pause it",
    "Add 5 apples",
    "Give me another ten dollars",
    "Set timer to five minutes and delete everything",
    "Add -5 more",
    "Add five five minutes",
  ]) {
    const result = resolveConversation(
      text,
      emptyConversation(),
      environment(data),
    );
    assert.ok(!result.command || result.command.type === "clarify", text);
  }
  const pending = resolveConversation(
    "Add more time",
    emptyConversation(),
    environment(data),
  );
  const unrelated = resolveConversation(
    "The sky is blue",
    pending.state,
    environment(data),
  );
  assert.equal(unrelated.state.pending, null);
  assert.equal(
    resolveConversation("5", unrelated.state, environment(data)).command?.type,
    "clarify",
  );
});
