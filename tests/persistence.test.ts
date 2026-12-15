import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import {
  emptyData,
  loadData,
  saveData,
  exportPayload,
  defaultPreferences,
  validateImport,
} from "../src/lib/storage.ts";
import {
  finishActivity,
  pauseActivity,
  reconcileTimers,
  remainingMs,
  resumeActivity,
  startActivity,
  startScheduledActivity,
} from "../src/lib/timer.ts";
import { getDailySummary, localDateKey } from "../src/lib/history.ts";
import {
  confirmScheduledStart,
  reconcileScheduledStarts,
} from "../src/lib/reminders.ts";
import {
  dateAt,
  makeSchedule,
  occurrencesForDate,
} from "../src/lib/schedule.ts";

const minute = 60_000;
const startedAt = new Date(2026, 10, 10, 10).getTime();

test("new recurrence fields and exceptions survive IndexedDB without rewriting legacy schedules", async () => {
  const data = emptyData();
  const legacy = makeSchedule({
    name: "Legacy task",
    date: "2026-11-10",
    startTime: "10:00",
    durationMin: 30,
  });
  const weekend = {
    ...makeSchedule({
      name: "Sleep",
      date: "2026-11-10",
      startTime: "22:00",
      durationMin: 480,
    }),
    repeat: "weekends" as const,
    endDate: "2026-11-30",
    endTime: "06:00",
  };
  data.schedules = [legacy, weekend];
  data.overrides = [{ key: `${weekend.id}:2026-11-14`, skipped: true }];
  await saveData(data);
  const restored = await loadData();
  assert.deepEqual(restored, data);
  assert.equal(occurrencesForDate(restored, "2026-11-14").length, 0);
  assert.equal(
    occurrencesForDate(restored, "2026-11-15")[0].end,
    new Date(2026, 10, 16, 6).getTime(),
  );
});

beforeEach(async () => {
  await saveData(emptyData());
});

test("an approved future start survives IndexedDB and is consumed exactly once on reopening", async () => {
  const date = "2026-11-12";
  const at = (time: string) => dateAt(date, time);
  const data = emptyData();
  data.schedules = [
    makeSchedule({ name: "Rest", date, startTime: "11:00", durationMin: 30 }),
  ];
  const occurrence = occurrencesForDate(data, date)[0];
  await saveData(confirmScheduledStart(data, occurrence, at("10:55")));
  const restored = await loadData();
  assert.equal(restored.activities.length, 0);
  assert.equal(restored.reminders[0].confirmedStartAt, at("11:00"));
  const started = reconcileScheduledStarts(restored, at("11:10"));
  await saveData(started);
  const reopened = reconcileScheduledStarts(await loadData(), at("11:15"));
  assert.equal(reopened.activities.length, 1);
  assert.equal(reopened.activities[0].startedAt, at("11:10"));
  assert.equal(reopened.activities[0].scheduledEndAt, at("11:30"));
  assert.equal(remainingMs(reopened.activities[0], at("11:15")), 15 * minute);
  assert.equal(reopened.reminders[0].confirmedStartAt, undefined);
});

test("scheduled deadlines and paused tracking survive IndexedDB reloads without moving the end", async () => {
  const date = "2026-11-12";
  const at = (time: string) => dateAt(date, time);
  let state = emptyData();
  state.schedules = [
    makeSchedule({
      name: "College",
      date,
      startTime: "09:00",
      durationMin: 240,
    }),
  ];
  const occurrence = occurrencesForDate(state, date)[0];
  state = startScheduledActivity(state, occurrence, at("10:20"));
  const id = state.activities[0].id;
  await saveData(state);
  state = await loadData();
  assert.equal(state.activities[0].scheduledEndAt, at("13:00"));
  assert.equal(remainingMs(state.activities[0], at("10:50")), 130 * minute);
  state = pauseActivity(state, id, at("10:50"));
  await saveData(state);
  state = await loadData();
  assert.equal(state.activities[0].status, "paused");
  assert.equal(remainingMs(state.activities[0], at("12:30")), 30 * minute);
  state = resumeActivity(state, id, at("12:30"));
  await saveData(state);
  state = reconcileTimers(await loadData(), at("14:00"));
  await saveData(state);
  state = await loadData();
  assert.equal(state.activities.length, 1);
  assert.equal(state.activities[0].status, "expired");
  assert.equal(state.activities[0].elapsedMs, 60 * minute);
  assert.equal(remainingMs(state.activities[0], at("14:00")), 0);
  assert.equal(state.overrides.length, 0);
  assert.equal(getDailySummary(state, date, at("14:00")).totalMs, 60 * minute);
});

test("IndexedDB transactions restore a running timer with the exact timestamp-derived remainder", async () => {
  const state = startActivity(
    emptyData(),
    { name: "Study Python", durationMin: 30 },
    startedAt,
  );
  await saveData(state);
  const restored = await loadData();
  assert.deepEqual(restored, state);
  assert.equal(restored.activities[0].runningSince, startedAt);
  assert.equal(
    remainingMs(restored.activities[0], startedAt + 10 * minute),
    20 * minute,
  );
  // Reading a snapshot and calculating display time does not create duplicate records.
  assert.equal((await loadData()).activities.length, 1);
  assert.equal((await loadData()).activities[0].segments.length, 0);
});

test("queued IndexedDB snapshots finish in call order and clone state before enqueueing", async () => {
  const first = startActivity(
    emptyData(),
    { name: "Python", durationMin: 30 },
    startedAt,
  );
  const second = pauseActivity(
    first,
    first.activities[0].id,
    startedAt + 10 * minute,
  );
  const third = startActivity(
    second,
    { name: "Reels", durationMin: 5 },
    startedAt + 10 * minute,
  );
  const writes = [saveData(first), saveData(second), saveData(third)];
  // Later caller mutation cannot alter an already queued snapshot.
  third.activities[1].name = "Changed after save";
  await Promise.all(writes);
  const restored = await loadData();
  assert.equal(restored.activities.length, 2);
  assert.equal(restored.activities[0].status, "paused");
  assert.equal(restored.activities[0].elapsedMs, 10 * minute);
  assert.equal(restored.activities[1].name, "Reels");
  assert.equal(restored.activities[1].status, "running");
});

test("pause, switch, finish, resume and expiration survive separate database saves without double-counting", async () => {
  let state = startActivity(
    emptyData(),
    { name: "Python", durationMin: 30 },
    startedAt,
  );
  const pythonId = state.activities[0].id;
  await saveData(state);
  state = startActivity(
    await loadData(),
    { name: "Reels", durationMin: 5 },
    startedAt + 10 * minute,
  );
  await saveData(state);
  assert.equal(
    remainingMs((await loadData()).activities[0], startedAt + 12 * minute),
    20 * minute,
  );
  state = finishActivity(
    await loadData(),
    state.activities[1].id,
    startedAt + 15 * minute,
  );
  state = resumeActivity(state, pythonId, startedAt + 15 * minute);
  await saveData(state);
  state = reconcileTimers(await loadData(), startedAt + 90 * minute);
  await saveData(state);
  const restored = await loadData();
  assert.equal(restored.activities[0].status, "expired");
  assert.equal(restored.activities[0].elapsedMs, 30 * minute);
  assert.equal(restored.activities[0].segments.length, 2);
  assert.equal(restored.activities[1].elapsedMs, 5 * minute);
  assert.equal(
    getDailySummary(restored, localDateKey(startedAt), startedAt + 90 * minute)
      .totalMs,
    35 * minute,
  );
  assert.equal(reconcileTimers(restored, startedAt + 120 * minute), restored);
});

test("validated JSON backups restore recurrence, corrections and preferences through IndexedDB", async () => {
  let state = startActivity(
    emptyData(),
    { name: "Python", durationMin: 30 },
    startedAt,
  );
  state = finishActivity(
    state,
    state.activities[0].id,
    startedAt + 10 * minute,
  );
  state.activities[0].correctedMs = 12 * minute;
  state.schedules.push({
    id: "weekday-study",
    name: "Python",
    date: "2026-11-10",
    startTime: "17:00",
    durationMin: 30,
    repeat: "weekdays",
    weekdays: [],
    categoryId: "learning",
    fixed: false,
  });
  state.overrides.push({
    key: "weekday-study:2026-11-10",
    startTime: "18:00",
    completed: true,
  });
  const preferences = {
    ...defaultPreferences,
    assistantName: "Sobs local",
    speechRate: 0.9,
  };
  const backup = JSON.stringify(exportPayload(state, preferences));
  await saveData(emptyData());
  const validated = validateImport(JSON.parse(backup));
  await saveData(validated.data);
  const restored = await loadData();
  assert.deepEqual(restored, state);
  assert.deepEqual(validated.preferences, preferences);
  assert.equal(getDailySummary(restored, "2026-11-10").totalMs, 12 * minute);
});

test("clearing local data atomically removes activities, schedules, reminders and custom categories", async () => {
  const state = startActivity(
    emptyData(),
    { name: "Python", durationMin: 30 },
    startedAt,
  );
  state.categories.push({ id: "custom", name: "Custom", color: "#abcdef" });
  state.reminders.push({ key: "task:2026-11-10", nextAt: startedAt });
  await saveData(state);
  await saveData(emptyData());
  assert.deepEqual(await loadData(), emptyData());
});

test("a second editable tab is blocked and can retry after the first tab closes", async () => {
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "navigator",
  );
  const windowDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "window",
  );
  let held = false;
  const locks = {
    request: async (
      _name: string,
      _options: object,
      callback: (lock: object | null) => Promise<void>,
    ) => {
      if (held) return callback(null);
      held = true;
      return callback({ name: "sobs-assistant-writer", mode: "exclusive" });
    },
  };
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {},
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { locks },
  });
  try {
    // Distinct module instances represent independently loaded browser tabs.
    const firstTab = await import("../src/lib/storage.ts?tab=first");
    const secondTab = await import("../src/lib/storage.ts?tab=second");
    await firstTab.loadData();
    await assert.rejects(secondTab.loadData(), /already open in another tab/);
    // Browser page teardown releases its lifetime lock.
    held = false;
    assert.deepEqual(await secondTab.loadData(), emptyData());
    await secondTab.saveData(emptyData());
  } finally {
    if (navigatorDescriptor)
      Object.defineProperty(globalThis, "navigator", navigatorDescriptor);
    else Reflect.deleteProperty(globalThis, "navigator");
    if (windowDescriptor)
      Object.defineProperty(globalThis, "window", windowDescriptor);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
