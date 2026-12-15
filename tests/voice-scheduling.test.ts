import assert from "node:assert/strict";
import test from "node:test";
import { emptyData, validateImport } from "../src/lib/storage.ts";
import {
  emptyConversation,
  resolveConversation,
  type ConversationResult,
} from "../src/lib/conversation.ts";
import {
  dateAt,
  makeSchedule,
  occurrencesForDate,
  getDailyPlan,
} from "../src/lib/schedule.ts";
import { commitProposal } from "../src/lib/schedule-changes.ts";
import {
  parseScheduleRequest,
  reminderQuestion,
} from "../src/lib/schedule-conversation.ts";
import { startActivity } from "../src/lib/timer.ts";
import { getDueReminders } from "../src/lib/reminders.ts";
import { defaultPreferences } from "../src/lib/storage.ts";

const now = dateAt("2026-11-11", "12:00");
function session(data = emptyData()) {
  let state = emptyConversation();
  return {
    get data() {
      return data;
    },
    get state() {
      return state;
    },
    send(text: string) {
      const result = resolveConversation(text, state, {
        data,
        now,
        assistantName: "Sobs",
      });
      state = result.state;
      if (result.command?.type === "schedule-apply")
        data = commitProposal(data, result.command.proposal);
      return result;
    },
  };
}
function question(result: ConversationResult, pattern: RegExp) {
  assert.match(result.question ?? "", pattern);
  assert.equal(result.command, null);
}

test("voice scheduling asks time and duration and saves only after final confirmation", () => {
  const s = session();
  question(s.send("Sobs, schedule Python tomorrow"), /At what time/);
  question(s.send("5 PM"), /For how long/);
  question(s.send("One hour"), /Should I save/);
  assert.equal(s.data.schedules.length, 0);
  assert.equal(s.send("yes").command?.type, "schedule-apply");
  assert.equal(s.data.schedules.length, 1);
  assert.equal(s.data.schedules[0].date, "2026-11-12");
  assert.equal(s.data.schedules[0].startTime, "17:00");
  assert.equal(s.data.schedules[0].durationMin, 60);
  s.send("yes");
  assert.equal(s.data.schedules.length, 1);
  assert.deepEqual(validateImport({ data: s.data }).data, s.data);
});

test("missed activities stay pending until actual completion is explicitly confirmed", () => {
  const data = emptyData();
  data.schedules = [
    makeSchedule({
      name: "Morning reading",
      date: "2026-11-11",
      startTime: "09:00",
      durationMin: 30,
    }),
  ];
  assert.equal(getDueReminders(data, defaultPreferences, now).length, 1);
  assert.equal(data.activities.length, 0);
  assert.equal(data.overrides.length, 0);
  const s = session(data);
  question(
    s.send("Mark Morning reading done"),
    /actually completed Morning reading/,
  );
  assert.equal(s.data.overrides.length, 0);
  s.send("yes");
  assert.equal(s.data.overrides[0].completed, true);
  assert.equal(s.data.activities.length, 0);
  assert.equal(getDueReminders(s.data, defaultPreferences, now).length, 0);
});

test("unsupported recurrence and unrelated timer commands do not accidentally become schedule answers", () => {
  const s = session();
  const unsupported = s.send(
    "Schedule Reading every two weeks at 5 PM for one hour",
  );
  assert.match(unsupported.reply ?? "", /recurrence/);
  assert.equal(s.data.schedules.length, 0);
  s.send("Schedule Reading tomorrow");
  assert.equal(s.send("Start Python for 30 minutes").command?.type, "start");
  assert.equal(s.state.pending, null);
});

test("recurring voice requests support weekdays, weekends, daily, weekly, chosen days and end dates", () => {
  const request = parseScheduleRequest(
    "Schedule Python practice every Monday to Friday from 5 to 6 PM",
    now,
  )!;
  assert.equal(request.repeat, "weekdays");
  assert.equal(request.startTime, "17:00");
  assert.equal(request.durationMin, 60);
  for (const [text, repeat] of [
    ["Every weekday, study Arabic at 8 PM", "weekdays"],
    ["Schedule Rest every weekend at 2 PM", "weekends"],
    ["Schedule Reading daily at 9 PM", "daily"],
    ["Schedule Family weekly at 7 PM", "weekly"],
    ["Schedule Revision every Monday and Thursday at 5 PM", "custom"],
  ] as const) {
    const s = session();
    question(s.send(text), /For how long/);
    question(s.send("30 minutes"), /Should I save/);
    s.send("yes");
    assert.equal(s.data.schedules[0].repeat, repeat, text);
  }
  const s = session();
  question(
    s.send("Schedule Study every day from 10 PM to 6 AM until 2026-11-30"),
    /Should I save/,
  );
  s.send("yes");
  assert.equal(s.data.schedules[0].endDate, "2026-11-30");
  assert.equal(s.data.schedules[0].durationMin, 480);
  assert.equal(getDailyPlan(s.data, "2026-11-12").occurrences.length, 2);
});

test("fixed/flexible voice conflicts move or skip only the explicitly confirmed occurrence", () => {
  const data = emptyData();
  data.schedules = [
    {
      ...makeSchedule({
        name: "Doctor appointment",
        date: "2026-11-11",
        startTime: "17:00",
        durationMin: 30,
      }),
      fixed: true,
    },
  ];
  const original = structuredClone(data.schedules[0]);
  const s = session(data);
  question(
    s.send("Schedule Python every weekday from 5 to 6 PM"),
    /fixed commitment stays/,
  );
  question(s.send("move it"), /What time/);
  question(s.send("5 PM"), /overlaps/);
  question(s.send("move it"), /What time/);
  question(s.send("7 PM"), /Should I save/);
  assert.equal(s.data.schedules.length, 1);
  s.send("yes");
  assert.deepEqual(s.data.schedules[0], original);
  assert.equal(
    occurrencesForDate(s.data, "2026-11-11").find((o) => o.name === "Python")
      ?.startTime,
    "19:00",
  );
  assert.equal(
    occurrencesForDate(s.data, "2026-11-12").find((o) => o.name === "Python")
      ?.startTime,
    "17:00",
  );
});

test("two fixed commitments require naming a target rather than assuming priority", () => {
  const data = emptyData();
  data.schedules = [
    {
      ...makeSchedule({
        name: "Class",
        date: "2026-11-11",
        startTime: "17:00",
        durationMin: 60,
      }),
      fixed: true,
    },
  ];
  const s = session(data);
  question(
    s.send("Schedule fixed Doctor today from 5 PM to 6 PM"),
    /both fixed/,
  );
  question(s.send("skip"), /Which activity/);
  assert.equal(s.data.overrides.length, 0);
  question(s.send("skip Doctor"), /Should I save/);
  s.send("yes");
  assert.equal(
    occurrencesForDate(s.data, "2026-11-11").some((o) => o.name === "Class"),
    true,
  );
  assert.equal(
    occurrencesForDate(s.data, "2026-11-11").some((o) => o.name === "Doctor"),
    false,
  );
});

test("voice move and cancel honor date and series scope while leaving timer history alone", () => {
  let data = emptyData();
  data.schedules = [
    {
      ...makeSchedule({
        name: "Python practice",
        date: "2026-11-09",
        startTime: "17:00",
        durationMin: 60,
      }),
      repeat: "daily",
    },
  ];
  data = startActivity(data, { name: "Reading", durationMin: 30 }, now);
  const history = structuredClone(data.activities);
  const s = session(data);
  question(s.send("Move today's Python session to 7 PM"), /Should I save/);
  s.send("yes");
  assert.equal(occurrencesForDate(s.data, "2026-11-11")[0].startTime, "19:00");
  assert.equal(occurrencesForDate(s.data, "2026-11-12")[0].startTime, "17:00");
  question(s.send("Cancel tomorrow's Python session"), /Should I save/);
  s.send("yes");
  assert.equal(occurrencesForDate(s.data, "2026-11-12").length, 0);
  question(s.send("Move Python to 8 PM"), /entire series/);
  question(s.send("entire series"), /Should I save/);
  s.send("yes");
  assert.equal(s.data.schedules[0].startTime, "20:00");
  assert.deepEqual(s.data.activities, history);
});

test("daily planning offers only saved activities, batches the preview, and confirms before saving", () => {
  const data = emptyData();
  data.activities = startActivity(
    data,
    { name: "Arabic revision", durationMin: 20 },
    now,
  ).activities;
  const s = session(data);
  question(s.send("Help me plan my evening"), /Arabic revision/);
  question(s.send("Arabic revision"), /At what time/);
  question(s.send("7 PM"), /For how long/);
  question(s.send("30 minutes"), /Nothing is saved/);
  question(s.send("Project work"), /At what time/);
  question(s.send("8 PM"), /For how long/);
  question(s.send("One hour"), /Nothing is saved/);
  assert.equal(s.data.schedules.length, 0);
  question(s.send("finish planning"), /Should I save/);
  s.send("yes");
  assert.equal(s.data.schedules.length, 2);
  const empty = session();
  question(empty.send("What should I do today?"), /What activity/);
  assert.doesNotMatch(empty.state.pending!.question, /Python|Arabic/);
});

test("unrelated commands, cancellation, and expired questions never save a partial plan", () => {
  const s = session();
  s.send("Schedule Python tomorrow");
  s.send("Pause it");
  assert.equal(s.state.pending, null);
  s.send("5 PM");
  assert.equal(s.data.schedules.length, 0);
  s.send("Schedule Python tomorrow at 5 PM for one hour");
  s.send("no");
  assert.equal(s.data.schedules.length, 0);
  const pending = resolveConversation(
    "Schedule Python tomorrow",
    emptyConversation(),
    { data: emptyData(), now, assistantName: "Sobs" },
  );
  assert.notEqual(
    resolveConversation("5 PM", pending.state, {
      data: emptyData(),
      now: now + 121000,
      assistantName: "Sobs",
    }).command?.type,
    "schedule-apply",
  );
});

test("voice reminder decisions target only their occurrence and cannot fabricate completion", () => {
  const data = emptyData(),
    context = reminderQuestion(
      emptyConversation(),
      "x:2026-11-11",
      "Exercise",
      now,
    ).state;
  for (const [text, type] of [
    ["yes", "scheduled-start"],
    ["snooze", "scheduled-reminder"],
    ["dismiss", "scheduled-reminder"],
  ] as const)
    assert.equal(
      resolveConversation(text, context, { data, now, assistantName: "Sobs" })
        .command?.type,
      type,
    );
  assert.equal(data.activities.length, 0);
  assert.equal(data.overrides.length, 0);
});

test("free-time questions and next-activity answers use only existing commitments", () => {
  const data = emptyData();
  data.schedules = [
    makeSchedule({
      name: "Salah",
      date: "2026-11-11",
      startTime: "17:00",
      durationMin: 30,
    }),
  ];
  const s = session(data);
  assert.match(s.send("What am I supposed to do next?").reply ?? "", /Salah/);
  assert.match(
    s.send("Do I have any free time this evening?").reply ?? "",
    /unplanned gaps/,
  );
  question(s.send("Plan my evening from 5"), /AM or PM/);
  question(s.send("5 PM"), /Which would you like/);
  assert.equal(s.data.schedules.length, 1);
});

test("ambiguous scheduled targets can be selected by their start time", () => {
  const data = emptyData();
  data.schedules = [
    makeSchedule({
      name: "Reading",
      date: "2026-11-11",
      startTime: "17:00",
      durationMin: 30,
    }),
    makeSchedule({
      name: "Reading",
      date: "2026-11-11",
      startTime: "19:00",
      durationMin: 30,
    }),
  ];
  const s = session(data);
  question(s.send("Cancel today reading"), /Which activity/);
  question(s.send("7 PM"), /Should I save/);
  s.send("yes");
  assert.equal(occurrencesForDate(s.data, "2026-11-11").length, 1);
  assert.equal(occurrencesForDate(s.data, "2026-11-11")[0].startTime, "17:00");
});

test("a recurrence with no occurrence before its end date is rejected", () => {
  const s = session();
  const result = s.send(
    "Schedule Reading every Monday from 5 PM to 6 PM until 2026-11-12",
  );
  assert.match(result.reply ?? "", /no occurrence/);
  assert.equal(s.data.schedules.length, 0);
});

test("planning acknowledgments do not become invented activities and supplied timing is retained", () => {
  const s = session();
  s.send("Plan my day");
  question(s.send("yes"), /Which activity/);
  question(s.send("Reading at 7 PM for one hour"), /Nothing is saved/);
  assert.equal(s.data.schedules.length, 0);
  question(s.send("finish planning"), /Should I save/);
  s.send("yes");
  assert.equal(s.data.schedules[0].name, "Reading");
  assert.equal(s.data.schedules[0].startTime, "19:00");
  assert.equal(s.data.schedules[0].durationMin, 60);
});
