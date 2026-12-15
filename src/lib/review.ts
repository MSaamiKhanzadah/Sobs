import type { AppData, Occurrence, ReviewEntry, Preferences } from "../types";
import { formatDuration as duration } from "./history.ts";
import {
  dateAt,
  formatTime,
  getDailyPlan,
  localDate,
  shiftDate,
  timeOf,
  occurrencesForDate,
} from "./schedule.ts";
import { getConfirmedDay } from "./tracking.ts";
import { parseClock } from "./commands.ts";

export function reviewDue(prefs: Preferences, now: number) {
  const date = localDate(now);
  return (
    prefs.reviewEnabled &&
    prefs.lastReviewDate !== date &&
    prefs.dndUntil <= now &&
    now >= dateAt(date, prefs.reviewTime)
  );
}

export type Language = "en" | "roman" | "ur";
export interface ReviewRequest {
  weekly: boolean;
  detailed: boolean;
  language: Language;
  yesterday?: boolean;
}
export function reviewRequest(raw: string): ReviewRequest | null {
  const text = raw
    .toLowerCase()
    .trim()
    .replace(/[?؟.!]+$/, "")
    .replace(/^how did (?:my )?(day|week) go$/, "review my $1")
    .replace(/^review (?:my )?last (?:7|seven) days$/, "weekly review");
  const detailed =
    /\b(?:detailed|full|detail mein|detail me|tafseeli)\b|تفصیلی/.test(text);
  const key = text
    .replace(/\b(?:detailed|full|detail mein|detail me|tafseeli)\b|تفصیلی/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const weekly = /\b(?:week|weekly|hafta|hafte|haftay|haftaawar)\b|ہفت/.test(
    key,
  );
  if (
    /^(?:(?:give me|show me|show|read|start) (?:a |my |the )?)?(?:(?:daily|weekly|day|week|today's|yesterday's) review|review (?:my |this |the )?(?:week|day|today|yesterday)|how (?:was|is|did) (?:my |this )?(?:week|day|today|yesterday)(?: go)?)$/.test(
      key,
    )
  )
    return {
      weekly,
      detailed,
      language: "en",
      yesterday: key.includes("yesterday"),
    };
  if (
    /^(?:(?:mera|meri|mujhe|is|iss|aaj|aj|kal|ka|ki|din|hafte|haftay|hafta|weekly|daily|aajka|pichhle|pichle) )+(?:review|jaiza|jayza|hisaab|kaisa raha|kaisa gaya)(?: do| batao| sunao| dikhao)?$/.test(
      key,
    )
  )
    return {
      weekly,
      detailed,
      language: "roman",
      yesterday: /^kal /.test(key),
    };
  if (
    /^(?:(?:میرا|مجھے|آج|کل|کا|کی|دن|اس|ہفتے|ہفتہ|روزانہ|ہفتہ وار) )+(?:جائزہ|ریویو|کیسا رہا|کیسا گزرا)(?: دو| بتاؤ| سناؤ)?$/.test(
      key,
    )
  )
    return {
      weekly,
      detailed,
      language: "ur",
      yesterday: key.startsWith("کل "),
    };
  return null;
}
export function words(
  language: Language,
  en: string,
  roman: string,
  ur: string,
) {
  return language === "ur" ? ur : language === "roman" ? roman : en;
}
function totals(map: Map<string, number>) {
  return [...map.entries()].sort((a, b) => b[1] - a[1]);
}
export function buildReview(
  data: AppData,
  end: string,
  weekly: boolean,
  now: number,
) {
  const dates = Array.from({ length: weekly ? 7 : 1 }, (_, i) =>
    shiftDate(end, i - (weekly ? 6 : 0)),
  );
  const activities = new Map<string, number>(),
    categories = new Map<string, number>(),
    days = new Map<string, Set<string>>();
  const commitments = new Map<string, Occurrence>();
  const gaps: string[] = [];
  const linkedTime = new Map<string, number>();
  let reported = 0,
    outside = 0,
    estimated = 0,
    unknown = 0,
    planned = 0;
  for (const date of dates) {
    const day = getConfirmedDay(data, date, now);
    const plan = getDailyPlan(data, date);
    planned += plan.scheduledMs;
    for (const o of plan.occurrences) commitments.set(o.key, o);
    reported += day.totalMs;
    outside += day.unplannedMs;
    estimated += day.unconfirmedMs;
    unknown += day.untrackedMs;
    for (const { record, durationMs } of day.records) {
      if (record.scheduleKey)
        linkedTime.set(
          record.scheduleKey,
          (linkedTime.get(record.scheduleKey) ?? 0) + durationMs,
        );
      activities.set(
        record.name,
        (activities.get(record.name) ?? 0) + durationMs,
      );
      const seen = days.get(record.name) ?? new Set<string>();
      seen.add(date);
      days.set(record.name, seen);
    }
    for (const c of day.categories)
      if (c.durationMs)
        categories.set(c.name, (categories.get(c.name) ?? 0) + c.durationMs);
    for (const gap of day.gaps)
      gaps.push(
        date +
          " " +
          timeOf(gap.start) +
          "–" +
          (gap.end === day.dayEnd ? "24:00" : timeOf(gap.end)),
      );
  }
  const items = [...commitments.values()];
  const overdue = items.filter((o) => !o.completed && o.end <= now);
  const complete = items.filter((o) => o.completed).length;
  const linked = new Set(linkedTime.keys());
  const firstStart = new Map<string, number>();
  for (const activity of data.activities) {
    if (activity.scheduleKey && activity.startedAt <= now) {
      const key = activity.scheduleKey;
      firstStart.set(key, Math.min(firstStart.get(key) ?? Infinity, activity.startedAt));
    }
  }
  const delays: string[] = [];
  for (const o of items) {
    const started = firstStart.get(o.key);
    if (started !== undefined) {
      linked.add(o.key);
      const difference = started - o.start;
      if (difference >= 60000)
        delays.push(o.name + " (" + o.date + ") +" + duration(difference));
    }
  }
  const comparisons = items.map((o) => {
    const start = Math.max(o.start, dateAt(dates[0], "00:00"));
    const stop = Math.min(o.end, dateAt(shiftDate(end, 1), "00:00"));
    return {
      name: o.name,
      date: o.date,
      planned: stop - start,
      reported: linkedTime.get(o.key),
    };
  });
  const missed = overdue.filter((o) => !linked.has(o.key));
  const repeated = [...days]
    .filter(([, d]) => d.size >= 2)
    .map(([name, d]) => ({ name, count: d.size }));
  const check = data.accountability;
  const dismissed =
    check && dates.includes(check.day) ? check.dismissedGaps.length : 0;
  return {
    comparisons,
    start: dates[0],
    end,
    weekly,
    reported,
    outside,
    estimated,
    unknown,
    planned,
    activities: totals(activities),
    categories: totals(categories),
    gaps,
    items,
    complete,
    overdue,
    missed,
    delays,
    repeated,
    dismissed,
  };
}
export type Review = ReturnType<typeof buildReview>;
export function describe(r: Review, language: Language) {
  const t = words.bind(null, language);
  const lead = r.activities[0];
  const period = t(
    r.weekly ? "Across seven days" : "For " + r.end,
    r.weekly ? "Saat din mein" : r.end + " ko",
    r.weekly ? "سات دن میں" : r.end + " کو",
  );
  const summary =
    [
      t(
        `${period}, you reported ${duration(r.reported)}`,
        `${period} aapne ${duration(r.reported)} report kiya`,
        `${period} آپ نے ${duration(r.reported)} درج کیا`,
      ),
      lead
        ? t(
            `including ${duration(lead[1])} on ${lead[0]}`,
            `jis mein ${lead[0]} par ${duration(lead[1])}`,
            `جس میں ${lead[0]} کے لیے ${duration(lead[1])}`,
          )
        : "",
    ]
      .filter(Boolean)
      .join(", ") + ". ";
  const counts = r.complete + "/" + r.items.length;
  const status = r.items.length
    ? t(
        `${counts} commitments marked complete. ${r.overdue.length} past due without completion.`,
        `${counts} kaam complete mark hue. ${r.overdue.length} ka waqt guzar gaya aur completion baaki hai.`,
        `${counts} کام مکمل درج ہوئے۔ ${r.overdue.length} کا وقت گزر گیا مگر تکمیل درج نہیں۔`,
      )
    : t(
        "No commitments planned.",
        "Koi kaam plan nahin tha.",
        "کوئی کام طے نہیں تھا۔",
      );
  const facts = [
    [t("Planned time", "Plan ka waqt", "طے شدہ وقت"), duration(r.planned)],
    [
      t("Reported outside the plan", "Plan ke bahar", "منصوبے سے باہر"),
      duration(r.outside),
    ],
    [
      t("Unconfirmed timer estimate", "Timer ka andaza", "ٹائمر کا تخمینہ"),
      duration(r.estimated),
    ],
    [
      t("Unknown time", "Jiska record nahin", "نامعلوم وقت"),
      duration(r.unknown),
    ],
    [
      t("Reported activities", "Darj kaam", "درج کام"),
      r.activities.map(([n, v]) => n + " " + duration(v)).join(", "),
    ],
    [
      t("Categories", "Qismein", "زمرے"),
      r.categories.map(([n, v]) => n + " " + duration(v)).join(", "),
    ],
    [
      t("Plan → linked reports", "Plan → darj waqt", "منصوبہ ← درج وقت"),
      r.comparisons
        .map(
          (c) =>
            c.name +
            " (" +
            c.date +
            ") " +
            duration(c.planned) +
            " → " +
            (c.reported === undefined
              ? t("unknown", "maloom nahin", "نامعلوم")
              : duration(c.reported)),
        )
        .join(", "),
    ],
    [
      t("Marked complete", "Mukammal", "مکمل"),
      r.items
        .filter((o) => o.completed)
        .map((o) => o.name)
        .join(", "),
    ],
    [
      t(
        "Past due, completion unknown",
        "Waqt guzar gaya, takmeel maloom nahin",
        "وقت گزر گیا، تکمیل نامعلوم",
      ),
      r.overdue.map((o) => o.name + " (" + o.date + ")").join(", "),
    ],
    [
      t(
        "Possible misses without linked records",
        "Koi record nahin mila",
        "متعلقہ ریکارڈ نہیں ملا",
      ),
      r.missed.map((o) => o.name).join(", "),
    ],
    [
      t(
        "Measured timer start delays",
        "Timer der se shuru hua",
        "ٹائمر کی تاخیر",
      ),
      r.delays.join(", "),
    ],
    [
      t("Reported on multiple days", "Kai din darj hua", "متعدد دن درج ہوا"),
      r.repeated.map((x) => x.name + " × " + x.count).join(", "),
    ],
    [
      t("Dismissed check-in gaps", "Chhode hue check-in", "چھوڑے گئے وقفے"),
      r.dismissed ? String(r.dismissed) : "",
    ],
    [
      t("Unknown intervals", "Bina record ke waqt", "نامعلوم وقفے"),
      r.gaps.join(", "),
    ],
  ].filter(([, v]) => v);
  const question = r.overdue.length
    ? t(
        `What happened with ${r.overdue[0].name}?`,
        `${r.overdue[0].name} ka kya hua?`,
        `${r.overdue[0].name} کا کیا ہوا؟`,
      )
    : lead
      ? t(
          `What helped with ${lead[0]}?`,
          `${lead[0]} mein kya madad mili?`,
          `${lead[0]} میں کیا مدد ملی؟`,
        )
      : t(
          "What would you like to remember?",
          "Kya yaad rakhna chahenge?",
          "آپ کیا یاد رکھنا چاہتے ہیں؟",
        );
  const pattern = r.repeated[0];
  const observation = pattern
    ? t(
        ` You logged ${pattern.name} on ${pattern.count} days.`,
        ` ${pattern.name} ${pattern.count} din darj hua.`,
        ` ${pattern.name} کا اندراج ${pattern.count} دن ہوا۔`,
      )
    : "";
  const brief =
    summary +
    status +
    observation +
    " " +
    t("Unknown time", "Jiska record nahin", "نامعلوم وقت") +
    " " +
    duration(r.unknown) +
    ".";
  return {
    brief,
    question,
    facts,
    detail: facts.map(([label, value]) => label + " — " + value).join(". "),
  };
}

export function tomorrowSlot(data: AppData, now: number, minutes: number) {
  const date = shiftDate(localDate(now), 1);
  const plan = getDailyPlan(data, date);
  // Prefer a daytime opening and never assume that an unscheduled gap means availability.
  for (const gap of plan.gaps) {
    const start = Math.max(gap.start, dateAt(date, "08:00"));
    if (start + minutes * 60000 <= Math.min(gap.end, dateAt(date, "21:00")))
      return timeOf(start);
  }
}
export function carryDraft(
  data: AppData,
  key: string,
  now: number,
  time?: string,
) {
  const item = occurrencesForDate(data, key.slice(-10)).find(
    (o) => o.key === key,
  );
  if (!item || item.completed || item.end > now) return null;
  const date = shiftDate(localDate(now), 1);
  const startTime = time
    ? parseClock(time)
    : tomorrowSlot(data, now, item.durationMin);
  if (!startTime || timeOf(dateAt(date, startTime)) !== startTime) return null;
  if (
    occurrencesForDate(data, date).some(
      (o) =>
        o.name.toLowerCase() === item.name.toLowerCase() &&
        o.startTime === startTime,
    )
  )
    return null;
  return { name: item.name, date, startTime, durationMin: item.durationMin };
}
export function saveReview(data: AppData, entry: ReviewEntry): AppData {
  return {
    ...data,
    reviews: [entry, ...(data.reviews ?? []).filter((r) => r.id !== entry.id)],
  };
}
function suggestion(item: Occurrence, slot: string, language: Language) {
  const t = words.bind(null, language);
  return t(
    `Would ${formatTime(slot)} tomorrow work for ${item.name}?`,
    `Kal ${formatTime(slot)} par ${item.name} rakhna hai?`,
    `کل ${formatTime(slot)} پر ${item.name} رکھیں؟`,
  );
}

export type ReviewSession = {
  entry: ReviewEntry;
  report: Review;
  language: Language;
  detailed: boolean;
  offeredTime?: string;
  stage: "reflect" | "offer" | "priority" | "idle";
  prompt: string;
  expires: number;
};
export function openReview(
  data: AppData,
  end: string,
  request: ReviewRequest,
  now: number,
): ReviewSession {
  const report = buildReview(data, end, request.weekly, now);
  const { brief, detail, question } = describe(report, request.language);
  const id = (request.weekly ? "week/" : "day/") + end;
  const prior = data.reviews?.find((r) => r.id === id);
  const entry: ReviewEntry = {
    id,
    end,
    weekly: request.weekly,
    at: now,
    brief,
    detail,
    notes: prior?.notes ?? [],
    priorities: prior?.priorities ?? [],
    asked: true,
  };
  return {
    entry,
    report,
    language: request.language,
    detailed: request.detailed,
    stage: prior?.asked ? "idle" : "reflect",
    prompt: prior?.asked ? "" : question,
    expires: now + 120000,
  };
}
export function reviewAnswer(
  session: ReviewSession,
  input: string,
  data: AppData,
  now: number,
  typed = false,
) {
  const { language, entry, report } = session;
  const text = input.trim().replace(/[.?!؟]+$/, "");
  const t = words.bind(null, language);
  const update = (
    prompt: string,
    stage: ReviewSession["stage"] = "idle",
    changes: Partial<ReviewSession> = {},
  ) => ({ ...session, stage, prompt, expires: now + 120000, ...changes });
  if (!typed && now > session.expires) return null;
  if (!text || text.length > 500)
    return update(
      t(
        "Use up to 500 characters.",
        "500 akshar tak likhein.",
        "۵۰۰ حروف تک لکھیں۔",
      ),
      session.stage,
    );
  if (
    /^(?:details?|more details|tell me more|detail mein|tafseel|تفصیل|تفصیل بتاؤ)$/i.test(
      text,
    )
  )
    return update("", session.stage, { detailed: true });
  if (/^(?:skip|no|no thanks|nahi|nahin|rehne do|نہیں|چھوڑ دو)$/i.test(text))
    return update("");
  const priority = text.match(
    /^(?:set (?:my )?priority (?:for tomorrow )?to|set tomorrow's priority to|priority|prioritize|tomorrow(?:'s)? priority(?: is)?|kal (?:ki )?priority|کل کی ترجیح)\s+(.+)/i,
  );
  if (
    /^(?:set priority|set priorities|kal ki priority|کل کی ترجیح)$/i.test(text)
  )
    return update(
      t(
        "What's your priority for tomorrow?",
        "Kal kis kaam ko pehle rakhna hai?",
        "کل کس کام کو ترجیح دیں؟",
      ),
      "priority",
    );
  const carry = text.match(
    /^(?:reschedule|move it|carry it over|kal rakh do|کل رکھ دو|yes|haan|جی ہاں|ہاں)(?: (?:it )?(?:for )?tomorrow)?(?: at (.+))?$/i,
  );
  if (carry) {
    const generic = /^(yes|haan|جی ہاں|ہاں)($| )/i.test(text);
    if (generic && (session.stage !== "offer" || now > session.expires))
      return update(
        t(
          "Which activity or priority do you mean?",
          "Kaunsa kaam?",
          "کون سا کام؟",
        ),
        session.stage,
      );
    const item = report.overdue[0];
    const draft =
      item && carryDraft(data, item.key, now, carry[1] ?? session.offeredTime);
    if (draft) return { draft };
    return update(
      t(
        "Choose an unfinished item and an available time.",
        "Adhoora kaam aur khaali waqt chunein.",
        "نامکمل کام اور خالی وقت منتخب کریں۔",
      ),
    );
  }
  if (
    session.stage === "offer" &&
    !/^(?:priority|prioritize|note|reflection|kal ki priority|کل کی ترجیح) /i.test(
      text,
    )
  ) {
    const time = parseClock(text.replace(/^(?:at |kal |کل )/i, ""));
    if (time && report.overdue.length)
      return { draft: carryDraft(data, report.overdue[0].key, now, time) };
  }
  const explicitNote = text.match(/^(?:note|reflection|yaad rakho|نوٹ) (.+)$/i);
  if (
    !typed &&
    !priority &&
    !explicitNote &&
    (session.stage === "idle" ||
      /^(?:start|stop|pause|schedule|remind|cancel|log|record|resume|what|how|show|review)\b/i.test(
        text,
      ))
  )
    return null;
  const isPriority =
    !!priority || (!explicitNote && session.stage === "priority");
  const value = priority?.[1] ?? explicitNote?.[1] ?? text;
  if (isPriority) {
    const date = shiftDate(localDate(now), 1);
    const priorities = entry.priorities.some(
      (p) => p.date === date && p.text === value,
    )
      ? entry.priorities
      : [...entry.priorities, { date, text: value }];
    const slot = tomorrowSlot(data, now, 15);
    const idea = slot
      ? t(
          ` Your plan has a 15-minute opening at ${formatTime(slot)} to get started.`,
          ` ${formatTime(slot)} par shuru karne ke liye 15 minute khaali hain.`,
          ` ${formatTime(slot)} پر شروع کرنے کے لیے ۱۵ منٹ خالی ہیں۔`,
        )
      : "";
    return update(
      t(
        "Priority saved for " + date + ".",
        "Kal ki priority save ho gayi.",
        "کل کی ترجیح محفوظ ہو گئی۔",
      ) + idea,
      "idle",
      { entry: { ...entry, priorities } },
    );
  }
  const notes = [...new Set([...entry.notes, value])];
  const finished =
    /^(?:i (?:did|finished|completed) it|done|ho gaya|kar liya|ہو گیا|کر لیا)$/i.test(
      value,
    );
  const offer =
    !finished && report.overdue.length > 0
      ? tomorrowSlot(data, now, report.overdue[0].durationMin)
      : undefined;
  if (session.stage === "idle" || explicitNote)
    return update(
      t("Reflection saved.", "Note save ho gaya.", "نوٹ محفوظ ہے۔"),
      "idle",
      { entry: { ...entry, notes } },
    );
  const prompt = offer
    ? suggestion(report.overdue[0], offer, language)
    : t(
        "Which one thing would you prioritize tomorrow?",
        "Kal sabse zaroori kaam kya hai?",
        "کل سب سے اہم کام کیا ہے؟",
      );
  return update(prompt, offer ? "offer" : "priority", {
    entry: { ...entry, notes },
    offeredTime: offer,
  });
}
