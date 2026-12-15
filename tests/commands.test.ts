import test from "node:test";
import assert from "node:assert/strict";
import {
  parseClock,
  parseCommand,
  parseDuration,
} from "../src/lib/commands.ts";

const now = new Date(2026, 10, 10, 12);

test("activity commands understand common variations and word durations", () => {
  assert.deepEqual(parseCommand("I'm watching reels for 10 minutes."), {
    type: "start",
    name: "watching reels",
    durationMin: 10,
  });
  assert.deepEqual(parseCommand("I’m watching reels for ten minutes."), {
    type: "start",
    name: "watching reels",
    durationMin: 10,
  });
  assert.deepEqual(parseCommand("Start studying Python for 30 minutes."), {
    type: "start",
    name: "studying Python",
    durationMin: 30,
  });
  assert.deepEqual(parseCommand("Set a timer for 15 minutes."), {
    type: "start",
    name: "Focus session",
    durationMin: 15,
  });
  assert.deepEqual(parseCommand("Start timer 15 minutes"), {
    type: "start",
    name: "Focus session",
    durationMin: 15,
  });
  assert.deepEqual(
    parseCommand("Please start reading for twenty five minutes"),
    { type: "start", name: "reading", durationMin: 25 },
  );
  assert.deepEqual(parseCommand("begin writing for an hour"), {
    type: "start",
    name: "writing",
    durationMin: 60,
  });
});

test("timer controls and natural questions route without side effects", () => {
  assert.deepEqual(parseCommand("Pause the timer."), { type: "pause" });
  assert.deepEqual(parseCommand("Resume my timer."), { type: "resume" });
  assert.deepEqual(parseCommand("Resume Python."), {
    type: "resume",
    name: "Python",
  });
  assert.deepEqual(parseCommand("Give me 5 more minutes."), {
    type: "extend",
    minutes: 5,
  });
  assert.deepEqual(parseCommand("Stop this activity."), { type: "finish" });
  assert.deepEqual(parseCommand("I'm done studying."), { type: "finish", name: "studying" });
  assert.deepEqual(parseCommand("start studying"), { type: "start", name: "studying" });
  assert.deepEqual(parseCommand("What am I doing?"), { type: "current" });
  assert.deepEqual(parseCommand("What's next?"), { type: "next" });
  assert.deepEqual(parseCommand("What is my schedule today?"), {
    type: "schedule",
  });
  assert.deepEqual(parseCommand("Boss, how was my day?"), { type: "review" });
  assert.deepEqual(parseCommand("Plan my evening from 5 PM."), {
    type: "plan",
    startTime: "17:00",
  });
});

test("reminders create a reviewable local-date preview", () => {
  const command = parseCommand("Remind me to exercise at 6 PM.", now);
  assert.equal(command.type, "schedule-preview");
  if (command.type === "schedule-preview") {
    assert.deepEqual(command.drafts, [
      {
        name: "exercise",
        date: "2026-11-10",
        startTime: "18:00",
        durationMin: 30,
      },
    ]);
    assert.match(command.message ?? "", /30 minutes/);
  }
  const tomorrow = parseCommand(
    "Remind me to exercise tomorrow at 6 PM for an hour",
    now,
  );
  assert.equal(tomorrow.type, "schedule-preview");
  if (tomorrow.type === "schedule-preview")
    assert.equal(tomorrow.drafts[0].date, "2026-11-11");
});

test("sequential planning produces exact contiguous preview blocks", () => {
  const command = parseCommand(
    "From 5 PM to 6 PM study Python, then take a 30-minute break, then work on my project for an hour.",
    now,
  );
  assert.equal(command.type, "schedule-preview");
  if (command.type === "schedule-preview")
    assert.deepEqual(command.drafts, [
      {
        name: "study Python",
        date: "2026-11-10",
        startTime: "17:00",
        durationMin: 60,
      },
      {
        name: "Break",
        date: "2026-11-10",
        startTime: "18:00",
        durationMin: 30,
      },
      {
        name: "work on my project",
        date: "2026-11-10",
        startTime: "18:30",
        durationMin: 60,
      },
    ]);
});

test("ambiguous, unsupported, impossible and excessive input asks for clarification", () => {
  for (const command of [
    "From 5 to 6 study Python, then take a 30-minute break",
    "Remind me to exercise at 6",
    "start a timer",
    "start Python for 0 minutes",
    "start Python for 25 hours",
    "start Python for banana minutes",
    "start Python for -5 minutes",
    "From 6 PM to 5 PM study Python",
    "do something magical",
    "",
  ])
    assert.equal(parseCommand(command, now).type, "clarify", command);
});

test("duration and clock boundaries are validated", () => {
  assert.equal(parseDuration("one hour and thirty minutes"), 90);
  assert.equal(parseDuration("half an hour"), 30);
  assert.equal(parseDuration("1.5 hours"), 90);
  assert.equal(parseDuration("30-minute"), 30);
  assert.equal(parseDuration("0 minutes"), null);
  assert.equal(parseClock("12 AM"), "00:00");
  assert.equal(parseClock("12 PM"), "12:00");
  assert.equal(parseClock("17:30"), "17:30");
  assert.equal(parseClock("5"), null);
  assert.equal(parseClock("25:00"), null);
});
