import test from "node:test";
import assert from "node:assert/strict";
import {
  emptyConversation,
  expireConversation,
  rememberTimer,
  resolveConversation,
  CONVERSATION_TIMEOUT_MS,
} from "../src/lib/conversation.ts";
import { emptyData } from "../src/lib/storage.ts";
import { pauseActivity, startActivity } from "../src/lib/timer.ts";
import type { AppData } from "../src/types";

const now = new Date(2026, 10, 11, 10).getTime();
const env = (
  data: AppData = emptyData(),
  time = now,
  assistantName = "Sobs",
) => ({ data, now: time, assistantName });
const minute = 60_000;

test("missing durations create an explicit follow-up and a short answer starts only that activity", () => {
  const question = resolveConversation(
    "Sobs, I'm going to study Python.",
    emptyConversation(),
    env(),
  );
  assert.equal(question.command, null);
  assert.equal(question.state.pending?.kind, "duration");
  assert.match(question.question!, /How long.*study Python/);
  const answer = resolveConversation(
    "30 minutes",
    question.state,
    env(emptyData(), now + 5000),
  );
  assert.deepEqual(answer.command, {
    type: "start",
    name: "study Python",
    durationMin: 30,
  });
  assert.equal(answer.state.pending, null);
  const generic = resolveConversation(
    "Set a timer",
    emptyConversation(),
    env(),
  );
  assert.deepEqual(
    resolveConversation("half an hour", generic.state, env()).command,
    { type: "start", name: "Focus session", durationMin: 30 },
  );
  const invalidYes = resolveConversation("Yes", question.state, env());
  assert.equal(invalidYes.state.pending?.kind, "duration");
  assert.ok(invalidYes.question);
  assert.deepEqual(
    resolveConversation("30 minutes", invalidYes.state, env()).command,
    { type: "start", name: "study Python", durationMin: 30 },
  );
});

test("normal timer variations reuse existing parser and custom assistant addressing", () => {
  for (const [input, expected] of [
    [
      "I'm studying Python for 30 minutes",
      { type: "start", name: "studying Python", durationMin: 30 },
    ],
    [
      "Start Python for half an hour",
      { type: "start", name: "Python", durationMin: 30 },
    ],
    [
      "I'm watching reels for 10 minutes",
      { type: "start", name: "watching reels", durationMin: 10 },
    ],
    [
      "Set a timer for 15 minutes",
      { type: "start", name: "Focus session", durationMin: 15 },
    ],
    ["Pause", { type: "pause" }],
    ["Pause my timer", { type: "pause" }],
    ["What am I doing?", { type: "current" }],
    ["How much time is left?", { type: "current" }],
    ["What's my current activity?", { type: "current" }],
  ] as const)
    assert.deepEqual(
      resolveConversation(input, emptyConversation(), env()).command,
      expected,
      input,
    );
  const running = startActivity(
    emptyData(),
    { name: "Python", durationMin: 30 },
    now,
  );
  for (const [input, minutes] of [
    ["Add 5 minutes", 5],
    ["Give me 10 more minutes", 10],
  ] as const)
    assert.deepEqual(
      resolveConversation(input, emptyConversation(), env(running)).command,
      { type: "extend-id", activityId: running.activities[0].id, minutes },
    );
  assert.deepEqual(
    resolveConversation(
      "Hey Mira+, pause my timer.",
      emptyConversation(),
      env(emptyData(), now, "Mira+"),
    ).command,
    { type: "pause" },
  );
  assert.deepEqual(
    resolveConversation(
      "C++, pause my timer.",
      emptyConversation(),
      env(emptyData(), now, "C++"),
    ).command,
    { type: "pause" },
  );
  assert.deepEqual(
    resolveConversation(
      "C pause my timer.",
      emptyConversation(),
      env(emptyData(), now, "C++"),
    ).command?.type,
    "clarify",
  );
  assert.deepEqual(
    resolveConversation(
      "I'm going to study Python for 30 minutes",
      emptyConversation(),
      env(),
    ).command,
    { type: "start", name: "study Python", durationMin: 30 },
  );
  assert.deepEqual(
    resolveConversation(
      "I am about to read for half an hour",
      emptyConversation(),
      env(),
    ).command,
    { type: "start", name: "read", durationMin: 30 },
  );
});

test("finish commands capture the exact target and require a fresh strict confirmation", () => {
  let data = startActivity(
    emptyData(),
    { name: "Python", durationMin: 30 },
    now,
  );
  const id = data.activities[0].id;
  for (const text of [
    "Stop the timer",
    "I'm done",
    "Finish this activity",
    "Stop my current activity",
    "Finish the current timer",
  ]) {
    const result = resolveConversation(text, emptyConversation(), env(data));
    assert.equal(result.command, null);
    assert.equal(result.state.pending?.kind, "finish");
    assert.deepEqual(
      resolveConversation("Yes", result.state, env(data)).command,
      { type: "finish-confirmed", activityId: id },
    );
    assert.equal(
      resolveConversation("No", result.state, env(data)).state.pending,
      null,
    );
    assert.equal(
      resolveConversation(
        "yes and also delete everything",
        result.state,
        env(data),
      ).command?.type,
      "clarify",
    );
  }
  const pending = resolveConversation("Stop", emptyConversation(), env(data));
  data = startActivity(data, { name: "Reels", durationMin: 5 }, now + minute);
  assert.deepEqual(
    resolveConversation("yes please", pending.state, env(data, now + minute))
      .command,
    { type: "finish-confirmed", activityId: id },
  );
  assert.equal(
    resolveConversation("yes", emptyConversation(), env(data)).command,
    null,
  );
  assert.equal(
    resolveConversation(
      "yes",
      pending.state,
      env(data, now + CONVERSATION_TIMEOUT_MS + 1),
    ).command,
    null,
  );
});

test("a recent duration correction targets the same timer and asks for units if ambiguous", () => {
  const data = startActivity(
    emptyData(),
    { name: "Python", durationMin: 50 },
    now,
  );
  const id = data.activities[0].id;
  const state = rememberTimer(emptyConversation(), id, now);
  for (const text of [
    "No, I meant 15 minutes",
    "No, change it to 15 minutes",
    "Make it 15 minutes",
  ])
    assert.deepEqual(
      resolveConversation(text, state, env(data, now + 10000)).command,
      { type: "correct-duration", activityId: id, durationMin: 15 },
    );
  assert.deepEqual(
    resolveConversation("Make it 15", state, env(data)).command,
    { type: "correct-duration", activityId: id, durationMin: 15 },
  );
  const ambiguous = resolveConversation("Make it a quarter", state, env(data));
  assert.equal(ambiguous.state.pending?.kind, "correction-duration");
  assert.deepEqual(
    resolveConversation("15 minutes", ambiguous.state, env(data)).command,
    { type: "correct-duration", activityId: id, durationMin: 15 },
  );
  assert.equal(
    resolveConversation(
      "I meant 15 minutes",
      state,
      env(data, now + CONVERSATION_TIMEOUT_MS + 1),
    ).command,
    null,
  );
  assert.equal(
    resolveConversation("I meant 15 minutes", state, env(emptyData())).command,
    null,
  );
});

test("unrelated speech and new commands replace pending questions instead of answering an old question", () => {
  const pending = resolveConversation(
    "Start Python",
    emptyConversation(),
    env(),
  ).state;
  assert.equal(
    resolveConversation("What am I doing?", pending, env()).state.pending,
    null,
  );
  const unrelated = resolveConversation("The weather is nice", pending, env());
  assert.equal(unrelated.state.pending, null);
  assert.equal(
    resolveConversation("30 minutes", unrelated.state, env()).command?.type,
    "clarify",
  );
  assert.equal(
    resolveConversation(
      "30 minutes",
      pending,
      env(emptyData(), now + CONVERSATION_TIMEOUT_MS),
    ).command?.type,
    "clarify",
  );
  assert.equal(
    expireConversation(pending, now + CONVERSATION_TIMEOUT_MS).pending,
    null,
  );
  assert.equal(
    resolveConversation("I'm happy", emptyConversation(), env()).state.pending,
    null,
  );
  assert.equal(
    resolveConversation("I'm stressed", emptyConversation(), env()).state
      .pending,
    null,
  );
});

test("resume uses available activities, supports a previous activity, and resolves short choice answers", () => {
  let data = startActivity(
    emptyData(),
    { name: "Studying Python", durationMin: 30 },
    now,
  );
  const python = data.activities[0].id;
  data = startActivity(
    data,
    { name: "Reading", durationMin: 30 },
    now + minute,
  );
  const reading = data.activities[1].id;
  assert.deepEqual(
    resolveConversation("Continue studying", emptyConversation(), env(data))
      .command,
    { type: "resume-id", activityId: python },
  );
  assert.deepEqual(
    resolveConversation("Resume Python", emptyConversation(), env(data))
      .command,
    { type: "resume-id", activityId: python },
  );
  data = pauseActivity(data, reading, now + 2 * minute);
  const question = resolveConversation(
    "Resume",
    emptyConversation(),
    env(data, now + 2 * minute),
  );
  assert.equal(question.state.pending?.kind, "resume-choice");
  assert.deepEqual(
    resolveConversation("Python", question.state, env(data, now + 2 * minute))
      .command,
    { type: "resume-id", activityId: python },
  );
  assert.deepEqual(
    resolveConversation(
      "Continue my previous activity",
      emptyConversation(),
      env(data, now + 2 * minute),
    ).command,
    { type: "resume-id", activityId: reading },
  );
});

test("missing or finished targets cannot be confirmed or corrected, and existing schedule commands remain compatible", () => {
  const data = startActivity(
    emptyData(),
    { name: "Python", durationMin: 30 },
    now,
  );
  const question = resolveConversation("Stop", emptyConversation(), env(data));
  assert.equal(resolveConversation("yes", question.state, env()).command, null);
  const state = rememberTimer(emptyConversation(), data.activities[0].id, now);
  const ended = {
    ...data,
    activities: data.activities.map((a) => ({
      ...a,
      status: "finished" as const,
      runningSince: null,
    })),
  };
  assert.equal(
    resolveConversation("Make it 10 minutes", state, env(ended)).command,
    null,
  );
  assert.equal(
    resolveConversation(
      "What is my schedule today?",
      emptyConversation(),
      env(),
    ).command?.type,
    "schedule",
  );
  assert.equal(
    resolveConversation(
      "Remind me to exercise at 6 PM",
      emptyConversation(),
      env(),
    ).command?.type,
    "schedule-preview",
  );
});
