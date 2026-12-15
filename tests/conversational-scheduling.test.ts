import test from "node:test";
import assert from "node:assert/strict";
import {
  emptyConversation,
  resolveConversation,
} from "../src/lib/conversation.ts";
import {
  dateAt,
  occurrencesForDate,
  getDailyPlan,
  makeSchedule,
} from "../src/lib/schedule.ts";
import {
  emptyData,
  defaultPreferences,
  validateImport,
} from "../src/lib/storage.ts";
import { commitProposal } from "../src/lib/schedule-changes.ts";
import {
  getDueReminders,
  markRemindersDelivered,
} from "../src/lib/reminders.ts";
const day = "2026-12-31",
  next = "2027-01-01";
function chat(now = dateAt(day, "12:00")) {
  let state = emptyConversation();
  const env = { data: emptyData(), now, assistantName: "Sobs" };
  function send(text: string) {
    const result = resolveConversation(text, state, env);
    state = result.state;
    if (result.command?.type === "schedule-apply")
      env.data = commitProposal(env.data, result.command.proposal);
    return result;
  }
  return {
    send,
    env,
    plan: (date = day) => occurrencesForDate(env.data, date),
  };
}

test("Hindi and Urdu follow-ups edit only the confirmed plan", () => {
  const { send, env, plan } = chat();
  assert.match(
    send("kal shaam paanch baje gym schedule kar do").question!,
    /how long/,
  );
  send("aadha ghanta");
  send("make it 6 PM");
  assert.equal(plan(next).length, 0);
  send("haan");
  assert.equal(plan(next)[0].startTime, "18:00");
  assert.equal(plan(next)[0].durationMin, 30);
  send("rename it to Yoga");
  send("yes");
  send("change it to 45 minutes");
  send("yes");
  assert.equal(plan(next)[0].durationMin, 45);
  assert.match(send("kal ka schedule batao").reply!, /Yoga/);
  send("isko cancel kar do");
  send("nahi");
  assert.equal(plan(next).length, 1);
  send("cancel it");
  send("haan");
  assert.equal(plan(next).length, 0);
  assert.deepEqual(env.data.activities, []);
});

test("relative times, explicit dates, and overnight moves cross the year correctly", () => {
  const { send, plan } = chat(dateAt(day, "23:50"));
  send("schedule Call in 20 minutes for 10 minutes");
  send("yes");
  assert.equal(plan(next)[0].startTime, "00:10");
  assert.equal(plan(next)[0].name, "Call");
  send("move it to January 2 at 11:50 PM");
  send("yes");
  assert.equal(plan(next).length, 0);
  send("postpone it by 30 minutes");
  send("yes");
  assert.equal(plan("2027-01-03")[0].startTime, "00:20");
  assert.match(send("what is coming up").reply!, /Call.*2027-01-03/);
  assert.match(
    send("schedule Work on February 30 at noon for 1 hour").reply!,
    /valid calendar/,
  );
});

test("advance and at-start reminders persist across midnight and reload", () => {
  const { env, send, plan } = chat();
  send("schedule Call tomorrow at 00:05 for 20 minutes");
  send("yes");
  send("remind me 10 minutes before");
  send("yes");
  const occurrence = plan(next)[0];
  assert.equal(occurrence.remindBeforeMin, 10);
  const ahead = occurrence.start - 600000;
  const due = (at: number) =>
    getDueReminders(
      env.data,
      { ...defaultPreferences, upcomingMinutes: 0 },
      at,
    );
  assert.equal(due(ahead - 1).length, 0);
  assert.equal(due(ahead).length, 1);
  env.data = validateImport({
    data: markRemindersDelivered(env.data, due(ahead), ahead),
  }).data;
  assert.equal(due(ahead + 300000).length, 0);
  assert.equal(due(occurrence.start).length, 1);
  env.data = markRemindersDelivered(
    env.data,
    due(occurrence.start),
    occurrence.start,
  );
  assert.equal(due(occurrence.start).length, 0);
  assert.deepEqual(env.data.activities, []);
});

test("explicit start-only plans occupy no tracked or scheduled minutes", () => {
  const { send, env, plan } = chat();
  send("schedule medicine tomorrow at midnight");
  send("no duration");
  send("yes");
  assert.equal(plan(next)[0].durationMin, 0);
  assert.equal(getDailyPlan(env.data, next).scheduledMs, 0);
  assert.equal(getDailyPlan(env.data, next).occurrences.length, 1);
  assert.equal(
    getDueReminders(env.data, defaultPreferences, dateAt(next, "00:00")).length,
    1,
  );
  assert.equal(env.data.activities.length, 0);
});

test("delay proposes the first free slot and requires one atomic confirmation", () => {
  const { send, plan, env } = chat();
  for (const [name, startTime] of [
    ["Work", "14:00"],
    ["Walk", "15:00"],
  ])
    env.data.schedules.push(
      makeSchedule({ name, startTime, date: day, durationMin: 60 }),
    );
  assert.match(
    send("I am running 20 minutes late").question!,
    /Walk could move/,
  );
  assert.match(send("use that time").question!, /Should I save/);
  assert.deepEqual(
    plan().map((o) => o.startTime),
    ["14:00", "15:00"],
  );
  send("yes");
  assert.deepEqual(
    plan().map((o) => o.startTime),
    ["14:20", "15:20"],
  );
});

test("duplicate and stale commands cannot reapply a confirmed change", () => {
  const { send, plan, env } = chat();
  const request =
    "schedule Study daily at 8 PM for one hour and remind me 15 minutes before";
  send(request);
  const command = send("yes").command;
  assert.ok(command?.type === "schedule-apply");
  assert.throws(() => commitProposal(env.data, command.proposal), /changed/);
  assert.equal(send("yes").command, null);
  assert.match(send(request).reply!, /already scheduled/);
  assert.equal(plan().length, 1);
  assert.equal(plan(next)[0].remindBeforeMin, 15);
  env.now += 121000;
  assert.match(send("cancel it").reply!, /Which/);
  assert.equal(plan().length, 1);
});

test("recurring scope, explicit date cancellation and daily queries", () => {
  const { send, plan } = chat();
  send("roz subah 6 baje walk 30 minute ke liye schedule karo");
  send("haan");
  assert.equal(plan()[0].repeat, "daily");
  assert.match(send("cancel walk").question!, /entire series/);
  send("only today");
  send("yes");
  assert.equal(plan().length, 0);
  assert.match(send("what do I have tomorrow").reply!, /walk/);
  assert.equal(plan(next).length, 1);
});

test("an off-day series can be found, and scope stays explicit", () => {
  const { send, env } = chat();
  send("schedule Arabic every Monday at 6 PM for 45 minutes");
  send("yes");
  assert.match(send("move Arabic to 7 PM").question!, /entire series/);
  send("entire series");
  send("yes");
  assert.equal(env.data.schedules[0].startTime, "19:00");
  assert.match(
    send("cancel Arabic entire series").question!,
    /Delete the entire/,
  );
  send("no");
  assert.equal(env.data.schedules.length, 1);
});

test("ambiguous clocks and dates are resolved without resupplying the activity", () => {
  const { send, plan } = chat();
  assert.match(
    send("schedule Breakfast at 9 for 20 minutes").question!,
    /AM or PM/,
  );
  send("kal subah nau baje");
  send("haan");
  assert.equal(plan(next)[0].startTime, "09:00");
  assert.equal(plan(next)[0].name, "Breakfast");
});

test("calendar days and elapsed minutes across DST transitions", () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = "America/New_York";
    const { send, plan } = chat(dateAt("2026-03-08", "01:50"));
    assert.match(
      send("schedule Call at 02:30 for 10 minutes").reply!,
      /does not exist/,
    );
    send("schedule Call in 20 minutes for 10 minutes");
    send("yes");
    assert.equal(plan("2026-03-08")[0].startTime, "03:10");
    const fall = chat(dateAt("2026-11-01", "01:50"));
    assert.match(
      fall.send("schedule Call in 20 minutes for 10 minutes").reply!,
      /twice/,
    );
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test("a reminder follow-up amends the unsaved preview instead of the last saved activity", () => {
  const { send, plan } = chat();
  send("schedule Lunch at noon for 20 minutes");
  send("yes");
  send("schedule Meeting at 4 pm for 30 minutes");
  assert.match(
    send("remind me 15 minutes before").question!,
    /Meeting.*15 minutes before/,
  );
  assert.equal(plan().length, 1);
  send("yes");
  assert.equal(plan()[0].remindBeforeMin, undefined);
  assert.equal(plan()[1].remindBeforeMin, 15);
});
