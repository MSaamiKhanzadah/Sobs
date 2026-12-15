import assert from "node:assert/strict";
import test from "node:test";
import {
  defaultPreferences,
  emptyData,
  exportPayload,
  validateImport,
} from "../src/lib/storage.ts";
import { pauseActivity, startActivity } from "../src/lib/timer.ts";

const timestamp = new Date(2026, 10, 10, 10).getTime();

test("JSON export and import preserve actual intervals, paused state, categories, preferences", () => {
  let data = startActivity(
    emptyData(),
    { name: "Python", durationMin: 30 },
    timestamp,
  );
  data = pauseActivity(data, data.activities[0].id, timestamp + 600_000);
  data.activities[0].correctedMs = 420_000;
  const preferences = {
    ...defaultPreferences,
    assistantName: "My Sobs",
    theme: "dark" as const,
  };
  const imported = validateImport(
    JSON.parse(JSON.stringify(exportPayload(data, preferences))),
  );
  assert.deepEqual(imported.data, data);
  assert.deepEqual(imported.preferences, preferences);
});

test("validation rejects malformed, unsupported and inconsistent backups without mutation", () => {
  assert.throws(() => validateImport({ data: { version: 2 } }), /version/);
  assert.throws(() => validateImport({ data: [] }), /object/);
  const data = startActivity(
    emptyData(),
    { name: "Python", durationMin: 30 },
    timestamp,
  );
  const duplicate = {
    ...data,
    activities: [...data.activities, { ...data.activities[0], id: "second" }],
  };
  assert.throws(() => validateImport({ data: duplicate }), /only one timer/);
  assert.throws(
    () =>
      validateImport({
        data: {
          ...data,
          activities: [{ ...data.activities[0], elapsedMs: -1 }],
        },
      }),
    /range/,
  );
  assert.throws(
    () =>
      validateImport({
        data: {
          ...data,
          activities: [{ ...data.activities[0], elapsedMs: 10 }],
        },
      }),
    /intervals/,
  );
  assert.throws(
    () =>
      validateImport({
        data: emptyData(),
        preferences: { ...defaultPreferences, speechRate: 900 },
      }),
    /speech rate/,
  );
  assert.equal(data.activities[0].elapsedMs, 0);
});

test("validation rejects duplicate IDs and invalid recurrence dates and weekdays", () => {
  const data = emptyData();
  assert.throws(
    () =>
      validateImport({
        data: { ...data, categories: [data.categories[0], data.categories[0]] },
      }),
    /duplicate/,
  );
  const item = {
    id: "study",
    name: "Study",
    date: "2026-11-10",
    startTime: "17:00",
    durationMin: 60,
    repeat: "weekdays",
    weekdays: [],
    categoryId: "learning",
    fixed: false,
  };
  assert.equal(
    validateImport({ data: { ...data, schedules: [item] } }).data.schedules
      .length,
    1,
  );
  assert.throws(
    () =>
      validateImport({
        data: { ...data, schedules: [{ ...item, date: "2026-02-30" }] },
      }),
    /real date/,
  );
  assert.throws(
    () =>
      validateImport({
        data: { ...data, schedules: [{ ...item, startTime: "25:00" }] },
      }),
    /HH:MM/,
  );
  assert.throws(
    () =>
      validateImport({
        data: {
          ...data,
          schedules: [{ ...item, repeat: "custom", weekdays: [] }],
        },
      }),
    /weekdays/,
  );
});

test("running snapshots preserve saved intervals and reject impossible finish timestamps", () => {
  let data = startActivity(
    emptyData(),
    { name: "Python", durationMin: 30 },
    timestamp,
  );
  data = pauseActivity(data, data.activities[0].id, timestamp + 600_000);
  data.activities[0] = {
    ...data.activities[0],
    status: "running",
    runningSince: timestamp + 900_000,
  };
  assert.deepEqual(
    validateImport(exportPayload(data, defaultPreferences)).data,
    data,
  );
  const impossible = {
    ...data.activities[0],
    status: "finished",
    runningSince: null,
    endedAt: timestamp + 100_000,
  };
  assert.throws(
    () => validateImport({ data: { ...data, activities: [impossible] } }),
    /beyond/,
  );
  assert.throws(
    () => validateImport({ data: { ...data, categories: [] } }),
    /fallback/,
  );
  assert.throws(
    () =>
      validateImport({
        data: {
          ...data,
          activities: [{ ...data.activities[0], categoryId: "" }],
        },
      }),
    /category/,
  );
});

test("category preferences safely round-trip activity names that match object prototype keys", () => {
  const data = emptyData();
  data.categoryMemory = Object.fromEntries([
    ["constructor", "work"],
    ["__proto__", "learning"],
    ["prototype", "other"],
  ]);
  const restored = validateImport(
    JSON.parse(JSON.stringify(exportPayload(data, defaultPreferences))),
  ).data;
  assert.equal(restored.categoryMemory.constructor, "work");
  assert.equal(restored.categoryMemory.__proto__, "learning");
  assert.equal(
    Object.getPrototypeOf(restored.categoryMemory),
    Object.prototype,
  );
  assert.deepEqual(restored.categoryMemory, data.categoryMemory);
});
