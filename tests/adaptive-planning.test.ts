import test from "node:test";
import assert from "node:assert/strict";
import {
  emptyData,
  defaultPreferences,
  validateImport,
} from "../src/lib/storage.ts";
import {
  resolveConversation,
  emptyConversation,
} from "../src/lib/conversation.ts";
import { commitProposal } from "../src/lib/schedule-changes.ts";
import {
  dateAt,
  shiftDate,
  makeSchedule,
  occurrencesForDate,
} from "../src/lib/schedule.ts";
import { learnPatterns, recommend } from "../src/lib/adaptive-planning.ts";

const date = "2026-12-15",
  now = dateAt(date, "10:00"),
  minute = 60000;
const turn = (
  text,
  state = emptyConversation(),
  data = emptyData(),
  preferences = defaultPreferences,
) =>
  resolveConversation(text, state, {
    now,
    data,
    preferences,
    assistantName: "Sobs",
  });
const scheduled = (name, startTime, durationMin = 30) =>
  makeSchedule({ name, date, startTime, durationMin });
function history(name = "Study", times = ["14:00", "14:10", "13:50"]) {
  const data = emptyData();
  data.timeRecords = times.map((time, i) => {
    const start = dateAt(shiftDate(date, -7 * (i + 1)), time),
      end = start + [30, 35, 180][i] * minute;
    return {
      id: String(i),
      name,
      categoryId: "work",
      kind: "unplanned",
      start,
      end,
      confirmedAt: end,
      updatedAt: end,
    };
  });
  return data;
}
function accept(result, data, response = "yes") {
  assert.equal(result.command, null);
  const yes = turn(response, result.state, data);
  assert.equal(
    yes.command?.type,
    "schedule-apply",
    yes.reply ?? result.question,
  );
  return commitProposal(data, yes.command.proposal);
}
test("routine commands reuse recurring schedules, including custom days and explicit fixed commitments", () => {
  for (const [cmd, repeat] of [
    ["create weekday routine fixed Study", "weekdays"],
    ["create weekend routine fixed Study", "weekends"],
    ["create weekly routine fixed Study", "weekly"],
    ["create routine fixed Study every Monday and Friday", "custom"],
    ["create daily routine fixed Study", "daily"],
  ]) {
    const data = emptyData();
    const r = turn(cmd + " at 2 pm for 30 minutes", undefined, data);
    assert.equal(data.schedules.length, 0);
    const item = accept(r, data).schedules[0];
    assert.equal(item.repeat, repeat);
    assert.equal(item.fixed, true);
    assert.equal(item.name, "Study");
    if (repeat === "custom") assert.deepEqual(item.weekdays, [1, 5]);
  }
});
test("only whole confirmed dates support estimates and consistent matching weekdays support inference", () => {
  const data = history();
  assert.deepEqual(learnPatterns(data, now), [
    { name: "Study", days: 3, minutes: 35, preferred: "14:00", weekdays: [2] },
  ]);
  const r = turn("suggest a routine", undefined, data);
  assert.match(r.question, /three similar/);
  assert.equal(turn("reject", r.state, data).command, null);
  const saved = accept(r, data);
  assert.deepEqual(saved.schedules[0].weekdays, [2]);
  assert.equal(saved.schedules[0].durationMin, 35);
  assert.equal(turn("suggest a routine", undefined, saved).question, undefined);
  data.timeRecords.push({
    ...data.timeRecords[0],
    id: "later",
    name: "Call",
    end: data.timeRecords[0].end + minute,
    start: data.timeRecords[0].end - minute,
    updatedAt: now,
  });
  assert.equal(learnPatterns(data, now).length, 0);
  assert.equal(
    turn(
      "suggest a routine",
      undefined,
      history("Study", ["08:00", "13:00", "16:00"]),
    ).question,
    undefined,
  );
});
test("history, category memory, preferences, priority and local deadline survive persistence", () => {
  const data = history();
  data.categoryMemory.study = "work";
  const ordinary = accept(turn("find time for Study", undefined, data), data)
    .schedules[0];
  assert.equal(ordinary.startTime, "14:00");
  assert.equal(ordinary.categoryId, "work");
  const preferences = { ...defaultPreferences, planningStart: "11:00" };
  const r = turn(
    "plan high priority Study by 12 pm",
    undefined,
    data,
    preferences,
  );
  const yes = turn("yes", r.state, data, preferences);
  const saved = commitProposal(data, yes.command.proposal);
  const imported = validateImport({ data: saved, preferences });
  assert.equal(imported.preferences.planningStart, "11:00");
  const item = imported.data.schedules[0];
  assert.equal(item.deadline, "12:00");
  assert.equal(item.startTime, "11:00");
  assert.equal(item.priority, "high");
  assert.throws(() => commitProposal(saved, yes.command.proposal));
  assert.equal(
    turn("plan Study by 10:25", undefined, data).question,
    undefined,
  );
});
test("planning never moves protected time or packs short gaps, including overnight and start-only plans", () => {
  const data = emptyData();
  data.schedules = [
    { ...scheduled("Sleep", "23:00", 690), date: shiftDate(date, -1) },
    scheduled("Prayer", "10:45"),
    { ...scheduled("Call", "11:30", 0), startOnly: true },
    scheduled("Lunch", "12:00", 60),
  ];
  const saved = accept(
    turn("plan Study for 30 minutes", undefined, data),
    data,
  );
  assert.equal(saved.schedules.at(-1).startTime, "13:10");
  assert.equal(
    turn("plan Study for 30 minutes by noon", undefined, data).question,
    undefined,
  );
  assert.equal(
    turn("plan Study for 30 minutes", undefined, data, {
      ...defaultPreferences,
      planningEnd: "13:15",
    }).question,
    undefined,
  );
});
test("remaining day ranks unfinished flexible tasks and leaves actuals, fixed plans and other days alone", () => {
  const data = emptyData();
  data.schedules = [
    scheduled("Namaz", "06:00"),
    scheduled("Rest", "06:30"),
    { ...scheduled("Doctor", "07:00"), fixed: true },
    { ...scheduled("Email", "08:00"), priority: "low" },
    { ...scheduled("Project", "09:00"), repeat: "daily", priority: "high" },
  ];
  const r = turn("plan the rest of my day", undefined, data);
  assert.match(r.question, /If Project is unfinished/);
  const saved = accept(r, data);
  assert.deepEqual(saved.schedules, data.schedules);
  assert.equal(saved.overrides.length, 1);
  assert.equal(occurrencesForDate(saved, date).at(-1).startTime, "10:10");
  assert.equal(
    occurrencesForDate(saved, shiftDate(date, 1))[0].startTime,
    "09:00",
  );
});
test("running over another task and finishing early both offer safe moves", () => {
  const data = emptyData();
  const a = scheduled("Focus", "09:30", 60);
  data.schedules = [a, scheduled("Email", "10:45")];
  data.activities = [
    {
      id: "1",
      name: "Focus",
      categoryId: "work",
      status: "running",
      startedAt: now - 30 * minute,
      runningSince: now - 30 * minute,
      plannedMs: 90 * minute,
      elapsedMs: 0,
      segments: [],
      scheduleKey: a.id + ":" + date,
    },
  ];
  const plan = () => recommend({ kind: "remaining" }, { data, now });
  assert.equal(plan().action.patch.startTime, "11:10");
  data.activities[0].mode = "elapsed";
  assert.equal(plan().action, undefined);
  Object.assign(data.activities[0], {
    status: "finished",
    runningSince: null,
    endedAt: now,
  });
  assert.match(plan().reason, /finished early/);
  assert.equal(plan().action.patch.startTime, "10:40");
});
test("review priorities and missing duration follow-ups, cancellation and stale previews", () => {
  const data = emptyData();
  data.reviews = [
    {
      id: "day/" + shiftDate(date, -1),
      end: shiftDate(date, -1),
      weekly: false,
      at: now,
      brief: "Review",
      detail: "Review",
      notes: [],
      priorities: [{ date, text: "Essay" }],
      asked: true,
    },
  ];
  const r = turn("replan my day", undefined, data);
  assert.match(r.question, /Essay/);
  const preview = turn("20 minutes", r.state, data);
  assert.match(preview.question, /high priority/, preview.reply);
  const disabled = { ...defaultPreferences, adaptiveEnabled: false };
  assert.equal(turn("yes", preview.state, data, disabled).command, null);
  assert.match(turn("plan Study", undefined, data, disabled).reply, /off/);
  data.schedules.push(scheduled("Lunch", "12:00"));
  assert.equal(turn("yes", preview.state, data).command, null);
  assert.equal(turn("نہیں", preview.state, data).command, null);
});
test("Roman Hindi, Hinglish and Urdu requests accept local numbers and confirmations", () => {
  for (const input of [
    "baaki din plan karo",
    "باقی دن کا پلان بناؤ",
    "ab kya karun",
  ]) {
    const r = turn(input);
    assert.match(r.question, /fit in/);
    assert.equal(
      accept(turn("Study for 20 minutes", r.state), emptyData(), "haan")
        .schedules[0].durationMin,
      20,
    );
  }
  for (const input of [
    "پڑھائی ۳۰ منٹ کے لیے پلان کرو",
    "study 30 minute ke liye time batao",
  ]) {
    const r = turn(input);
    assert.equal(accept(r, emptyData(), "ہاں").schedules[0].durationMin, 30);
  }
  assert.equal(
    accept(
      turn("roz subah 7 baje exercise 20 minute ke liye routine banao"),
      emptyData(),
    ).schedules[0].repeat,
    "daily",
  );
});
test("a requested start stays exact and repeated commands cannot add the same upcoming task", () => {
  const data = emptyData();
  const command = "plan fixed Study at 2 pm for 1 hour 30 minutes by 4 pm";
  const saved = accept(turn(command, undefined, data), data);
  assert.equal(saved.schedules[0].startTime, "14:00");
  assert.equal(saved.schedules[0].fixed, true);
  assert.equal(saved.schedules[0].durationMin, 90);
  assert.match(turn(command, undefined, saved).reply, /already scheduled/);
  assert.equal(
    turn("plan Essay at 2 pm for 20 minutes", undefined, saved).question,
    undefined,
  );
});
test("consistent prayer records protect time without silently adding a routine", () => {
  const data = history("Prayer");
  const r = turn("plan Essay at 2 pm for 30 minutes", undefined, data);
  assert.equal(r.question, undefined);
  assert.equal(data.schedules.length, 0);
  assert.equal(
    accept(turn("suggest a routine for Prayer", undefined, data), data)
      .schedules.length,
    1,
  );
});
