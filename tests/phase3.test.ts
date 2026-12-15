import assert from "node:assert/strict";
import test from "node:test";
import { emptyData, validateImport } from "../src/lib/storage.ts";
import {
  occurrencesForDate,
  makeSchedule,
  updateOverride,
  editScheduleOccurrence,
} from "../src/lib/schedule.ts";
import {
  inspectProposal,
  commitProposal,
  scheduleStamp,
  type ScheduleProposal,
} from "../src/lib/schedule-changes.ts";
import { dateAt, getDailyPlan } from "../src/lib/schedule.ts";

test("weekly/weekend recurrence and inclusive end dates round-trip without changing old data", () => {
  const data = emptyData();
  const item = {
    ...makeSchedule({
      name: "Study",
      date: "2026-11-09",
      startTime: "22:00",
      durationMin: 480,
    }),
    repeat: "weekly" as const,
    endDate: "2026-11-23",
  };
  data.schedules = [item];
  assert.equal(occurrencesForDate(data, "2026-11-09").length, 1);
  assert.equal(occurrencesForDate(data, "2026-11-10").length, 0);
  assert.equal(occurrencesForDate(data, "2026-11-23").length, 1);
  assert.equal(occurrencesForDate(data, "2026-11-30").length, 0);
  assert.deepEqual(validateImport({ data }).data, data);
  data.schedules = [{ ...item, repeat: "weekends" }];
  assert.equal(occurrencesForDate(data, "2026-11-14").length, 1);
  assert.equal(occurrencesForDate(data, "2026-11-15").length, 1);
  assert.equal(occurrencesForDate(data, "2026-11-16").length, 0);
  assert.throws(
    () =>
      validateImport({
        data: { ...data, schedules: [{ ...item, endDate: "2026-11-08" }] },
      }),
    /before/,
  );
  delete data.schedules[0].endDate;
  assert.deepEqual(validateImport({ data }).data, data);
});

test("explicit recurring clock ranges retain their local overnight end across daylight saving", () => {
  const data = emptyData();
  data.schedules = [
    {
      ...makeSchedule({
        name: "Sleep",
        date: "2026-10-30",
        startTime: "22:00",
        durationMin: 480,
      }),
      repeat: "daily",
      endTime: "06:00",
      endDate: "2026-11-02",
    },
  ];
  const night = occurrencesForDate(data, "2026-10-31")[0];
  assert.equal(night.end, dateAt("2026-11-01", "06:00"));
  assert.equal(night.durationMin, (night.end - night.start) / 60000);
  const plan = getDailyPlan(data, "2026-11-01");
  assert.equal(plan.scheduledMs + plan.unscheduledMs, plan.end - plan.start);
  assert.deepEqual(validateImport({ data }).data, data);
  delete data.schedules[0].endTime;
  assert.equal(
    occurrencesForDate(data, "2026-10-31")[0].end,
    dateAt("2026-10-31", "22:00") + 480 * 60000,
  );
});

test("fixed commitments survive conflict resolution and stale confirmations are rejected", () => {
  const data = emptyData();
  const doctor = {
    ...makeSchedule({
      name: "Doctor",
      date: "2026-11-11",
      startTime: "17:00",
      durationMin: 30,
    }),
    fixed: true,
  };
  const python = {
    ...makeSchedule({
      name: "Python",
      date: "2026-11-11",
      startTime: "17:00",
      durationMin: 60,
    }),
    repeat: "weekdays" as const,
  };
  data.schedules = [doctor];
  const proposal: ScheduleProposal = {
    stamp: scheduleStamp(data),
    actions: [{ kind: "add", item: python }],
    keep: [],
  };
  const conflict = inspectProposal(data, proposal).conflicts[0];
  assert.equal(conflict.target.id, python.id);
  assert.throws(() => commitProposal(data, proposal), /overlapping/);
  proposal.actions.push({
    kind: "occurrence",
    key: conflict.target.key,
    patch: { startTime: "18:00" },
  });
  const saved = commitProposal(data, proposal);
  assert.deepEqual(
    saved.schedules.find((s) => s.id === doctor.id),
    doctor,
  );
  assert.equal(
    occurrencesForDate(saved, "2026-11-11").find((o) => o.id === python.id)
      ?.startTime,
    "18:00",
  );
  assert.equal(
    occurrencesForDate(saved, "2026-11-12").find((o) => o.id === python.id)
      ?.startTime,
    "17:00",
  );
  assert.throws(
    () =>
      commitProposal(
        { ...data, schedules: [{ ...doctor, startTime: "16:00" }] },
        proposal,
      ),
    /changed/,
  );
});

test("single occurrence changes, whole series changes, and skips preserve their scopes", () => {
  let data = emptyData();
  data.schedules = [
    {
      ...makeSchedule({
        name: "Read",
        date: "2026-11-09",
        startTime: "17:00",
        durationMin: 60,
      }),
      repeat: "daily",
      endDate: "2026-11-30",
    },
  ];
  const original = structuredClone(data.schedules[0]);
  const occurrence = occurrencesForDate(data, "2026-11-10")[0];
  data = editScheduleOccurrence(data, occurrence, {
    name: "Read",
    date: occurrence.date,
    startTime: "19:00",
    durationMin: 30,
  }).data;
  assert.deepEqual(data.schedules[0], original);
  assert.equal(occurrencesForDate(data, "2026-11-11")[0].startTime, "17:00");
  data = updateOverride(data, occurrence.key, { skipped: true });
  assert.equal(occurrencesForDate(data, occurrence.date).length, 0);
  data = {
    ...data,
    schedules: data.schedules.map((s) => ({ ...s, startTime: "20:00" })),
  };
  assert.equal(occurrencesForDate(data, "2026-11-11")[0].startTime, "20:00");
  assert.equal(occurrencesForDate(data, occurrence.date).length, 0);
});
