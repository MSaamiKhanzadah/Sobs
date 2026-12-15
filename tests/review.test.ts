import test from "node:test";
import assert from "node:assert/strict";
import {
  buildReview,
  describe,
  openReview,
  reviewAnswer,
  reviewDue,
  saveReview,
  carryDraft,
  reviewRequest,
} from "../src/lib/review.ts";
import {
  dateAt,
  makeSchedule,
  occurrencesForDate,
  shiftDate,
  updateOverride,
} from "../src/lib/schedule.ts";
import {
  defaultPreferences,
  emptyData,
  validateImport,
} from "../src/lib/storage.ts";
import { saveTimeRecord } from "../src/lib/tracking.ts";
import { startScheduledActivity } from "../src/lib/timer.ts";
import {
  emptyConversation,
  resolveConversation,
} from "../src/lib/conversation.ts";

const end = "2026-12-15",
  now = dateAt(end, "19:00"),
  minute = 60000;
const req = reviewRequest("review my day")!;
function seed() {
  const data = emptyData();
  data.schedules = [
    makeSchedule({
      date: end,
      name: "Reading",
      startTime: "09:00",
      durationMin: 60,
    }),
    makeSchedule({
      date: end,
      name: "Prayer",
      startTime: "20:00",
      durationMin: 15,
    }),
  ];
  return data;
}
test("daily reviews distinguish missing evidence, future plans and timer starts", () => {
  const data = seed();
  const first = occurrencesForDate(data, end)[0];
  const tracked = startScheduledActivity(
    data,
    first,
    first.start + 10 * minute,
  );
  const r = buildReview(tracked, end, false, first.start + 20 * minute);
  assert.equal(r.reported, 0);
  assert.equal(r.estimated, 10 * minute);
  assert.equal(r.unknown, 550 * minute);
  assert.deepEqual(r.delays, ["Reading (2026-12-15) +10m"]);
  assert.equal(r.overdue.length, 0);
  const past = buildReview(data, end, false, now);
  assert.equal(past.missed.length, 1);
  assert.equal(past.complete, 0);
  assert.equal(
    buildReview(
      updateOverride(data, first.key, { completed: true }),
      end,
      false,
      now,
    ).complete,
    1,
  );
});
test("weekly review clips overlap, counts distinct dates, and deduplicates overnight plans", () => {
  let data = emptyData();
  data.schedules = [
    makeSchedule({
      name: "Study",
      date: "2026-12-14",
      startTime: "23:30",
      durationMin: 90,
    }),
  ];
  const at = dateAt(end, "00:00");
  for (const [name, start, finish] of [
    ["Sleep", -60, 60],
    ["Prayer", 10, 20],
    ["Rest", 20, 30],
    ["Leisure", 30, 40],
  ] as const) {
    data = saveTimeRecord(
      data,
      {
        name,
        categoryId: "personal",
        kind: "unplanned",
        classification: "wasted",
        start: at + start * minute,
        end: at + finish * minute,
      },
      now,
    );
  }
  const r = buildReview(data, end, true, now);
  assert.equal(r.start, "2026-12-09");
  assert.equal(r.reported, 120 * minute);
  assert.equal(r.categories[0][1], 120 * minute);
  assert.equal(r.planned, 90 * minute);
  assert.equal(r.items.length, 1);
  assert.deepEqual(r.repeated, [{ name: "Sleep", count: 2 }]);
  assert.doesNotMatch(describe(r, "en").detail, /wast|lazy|unproductive/i);
});
test("review command routing supports English, Hinglish, Roman Urdu and Urdu script", () => {
  for (const [phrase, weekly, language] of [
    ["How was my week?", true, "en"],
    ["Aaj ka review do", false, "roman"],
    ["Is haftay ka jaiza sunao", true, "roman"],
    ["آج کا جائزہ دو", false, "ur"],
    ["اس ہفتے کا جائزہ", true, "ur"],
  ] as const) {
    const result = resolveConversation(phrase, emptyConversation(), {
      data: emptyData(),
      now,
      assistantName: "Sobs",
    });
    assert.ok(result.command?.type === "period-review", phrase);
    assert.equal(result.command.request.weekly, weekly);
    assert.equal(result.command.request.language, language);
  }
  assert.equal(reviewRequest("schedule weekly review at 6 PM"), null);
});
test("scheduled reviews respect local time, opt-out, DND and prior delivery", () => {
  const prefs = {
    ...defaultPreferences,
    reviewEnabled: true,
    reviewTime: "19:00",
  };
  assert.equal(reviewDue(prefs, now - 1), false);
  assert.ok(reviewDue(prefs, now));
  assert.equal(reviewDue({ ...prefs, lastReviewDate: end }, now), false);
  assert.equal(reviewDue({ ...prefs, dndUntil: now + 1 }, now), false);
  assert.equal(reviewDue(defaultPreferences, now), false);
  assert.ok(
    reviewDue(
      { ...prefs, lastReviewDate: end },
      dateAt(shiftDate(end, 1), "19:00"),
    ),
  );
});
test("review answers persist with backups without replaying the same question", () => {
  const data = emptyData();
  const session = openReview(data, end, req, now);
  const answer = reviewAnswer(session, "I had a quiet day", data, now);
  assert.ok(answer && "entry" in answer);
  const priority = reviewAnswer(answer, "Call my parents", data, now);
  assert.ok(priority && "entry" in priority);
  const saved = saveReview(data, priority.entry);
  const restored = validateImport({
    data: JSON.parse(JSON.stringify(saved)),
  }).data;
  assert.deepEqual(restored.reviews?.[0].priorities, [
    { date: "2026-12-16", text: "Call my parents" },
  ]);
  assert.deepEqual(restored.reviews?.[0].notes, ["I had a quiet day"]);
  assert.equal(openReview(restored, end, req, now).prompt, "");
  assert.equal(reviewAnswer(session, "random", data, now + 121000), null);
  assert.equal(reviewAnswer(session, "start a timer", data, now), null);
  assert.throws(() =>
    validateImport({
      data: { ...saved, reviews: [{ ...priority.entry, notes: [{}] }] },
    }),
  );
  assert.equal(validateImport({ data }).data.reviews, undefined);
});
test("rescheduling offers a free slot, keeps the original, and cannot silently commit", () => {
  const data = seed();
  data.schedules.push(
    makeSchedule({
      date: "2026-12-16",
      name: "Class",
      startTime: "08:00",
      durationMin: 90,
    }),
  );
  const before = structuredClone(data);
  const session = openReview(data, end, req, now);
  const offer = reviewAnswer(session, "I ran out of time", data, now);
  assert.ok(offer && "entry" in offer && offer.stage === "offer");
  const result = reviewAnswer(offer, "yes", data, now);
  assert.ok(result && "draft" in result);
  assert.equal(result.draft?.startTime, "09:30");
  assert.deepEqual(data, before);
  const expired = reviewAnswer(offer, "yes", data, now + 121000);
  assert.equal(expired, null);
  const expiredTyped = reviewAnswer(offer, "yes", data, now + 121000, true);
  assert.ok(expiredTyped && !("draft" in expiredTyped));
  const key = session.report.overdue[0].key;
  assert.equal(
    carryDraft(updateOverride(data, key, { completed: true }), key, now),
    null,
  );
});
test("accountability dismissals stay unknown and reports stay linked by occurrence", () => {
  let data = seed();
  const o = occurrencesForDate(data, end)[0];
  data.accountability = {
    day: end,
    attempts: 2,
    nextAt: now + minute,
    idleToken: "token",
    dismissedGaps: [{ start: now - minute, end: now }],
  };
  data = saveTimeRecord(
    data,
    {
      name: "Reading",
      categoryId: "learning",
      kind: "planned",
      scheduleKey: o.key,
      start: o.start,
      end: o.end - minute,
    },
    now,
  );
  const review = buildReview(data, end, false, now);
  assert.equal(review.comparisons[0].reported, 59 * minute);
  assert.equal(review.complete, 0);
  assert.equal(review.dismissed, 1);
  assert.equal(review.unknown, now - dateAt(end, "00:00") - 59 * minute);
});
