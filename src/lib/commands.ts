import type { ScheduleDraft } from "../types";
import { normalizeCasualCommand } from "./casual-commands.ts";

/** Language-specific parsing is isolated here so another locale can be added without changing timer behavior. */
export type Command =
  | { type: "start"; name: string; durationMin?: number }
  | { type: "pause" }
  | { type: "resume"; name?: string }
  | { type: "extend"; minutes: number }
  | { type: "set-duration"; durationMin: number }
  | { type: "finish"; name?: string }
  | { type: "current" }
  | { type: "next" }
  | { type: "schedule" }
  | { type: "review" }
  | { type: "plan"; startTime?: string }
  | { type: "schedule-preview"; drafts: ScheduleDraft[]; message?: string }
  | { type: "clarify"; message: string };

const smallNumbers: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

function numberValue(raw: string): number | null {
  const value = raw.trim().toLowerCase();
  const hinglish: Record<string, number> = {
    ek: 1, do: 2, teen: 3, chaar: 4, paanch: 5,
    das: 10, pandrah: 15, bees: 20, aadha: 0.5,
  };
  if (Object.hasOwn(hinglish, value)) return hinglish[value];
  if (/^\d+(?:\.\d+)?$/.test(value)) return Number(value);
  if (/^(?:a|an)$/.test(value)) return 1;
  const words = value.replace(/-/g, " ").split(/\s+/);
  if (words.length === 1 && Object.hasOwn(smallNumbers, words[0]))
    return smallNumbers[words[0]];
  if (
    words.length === 2 &&
    smallNumbers[words[0]] >= 20 &&
    smallNumbers[words[0]] % 10 === 0 &&
    smallNumbers[words[1]] > 0 &&
    smallNumbers[words[1]] < 10
  )
    return smallNumbers[words[0]] + smallNumbers[words[1]];
  return null;
}

/** Returns minutes only when the entire expression is understood. */
export function parseDuration(
  raw: string,
  allowUnitlessMinutes = false,
): number | null {
  if (/(?:^|\s)-\d/.test(raw.trim())) return null;
  const value = raw
    .toLowerCase()
    .trim()
    .replace(/-/g, " ")
    .replace(/\b(?:minut|minutein)\b/g, "minutes")
    .replace(/\bghant[ae]\b/g, "hours")
    .replace(/\s+/g, " ");
  if (/^(?:aadha ghanta|aadhe ghante)$/.test(raw.toLowerCase().trim())) return 30;
  if (/^(?:dedh ghanta|dedh ghante)$/.test(raw.toLowerCase().trim())) return 90;
  if (/^(?:paune ghanta|paune ghante)$/.test(raw.toLowerCase().trim())) return 45;
  if (/^(?:one and a half hours?|an? hour and a half)$/.test(value)) return 90;
  if (/^(?:half (?:an? )?hour|a half hour)$/.test(value)) return 30;
  if (/^(?:(?:a )?quarter (?:of )?(?:an? )?hour)$/.test(value)) return 15;
  if (/^(?:an?|one) and a half hours?$/.test(value)) return 90;
  if (allowUnitlessMinutes && !/^(?:a|an)$/.test(value)) {
    const minutes = numberValue(value);
    if (minutes !== null && minutes > 0 && minutes <= 1440) return minutes;
  }
  const parts = [...value.matchAll(/(.+?)\s+(hours?|hrs?|minutes?|mins?)\b/g)];
  if (!parts.length) return null;
  let total = 0;
  let consumed = "";
  for (const part of parts) {
    const amount = numberValue(part[1].trim().replace(/^and /, ""));
    if (amount === null) return null;
    total += amount * (/^(?:hour|hr)/.test(part[2]) ? 60 : 1);
    consumed += part[0];
  }
  const residual = value
    .replace(/(.+?)\s+(hours?|hrs?|minutes?|mins?)\b/g, "")
    .replace(/\band\b/g, "")
    .trim();
  return consumed && !residual && total > 0 && total <= 1440 ? total : null;
}

const clockPattern =
  "(?:\\d{1,2}(?::\\d{2})?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\\s*(?:a\\.?m\\.?|p\\.?m\\.?)?|noon|midnight";
export const clockToken = `(?:${clockPattern})`;

/** Unsuffixed 1–12 is deliberately ambiguous; explicit 24-hour notation is supported. */
export function parseClock(
  raw: string,
  inheritedPeriod?: string,
): string | null {
  const value = raw.toLowerCase().trim().replace(/\./g, "");
  if (value === "noon") return "12:00";
  if (value === "midnight") return "00:00";
  const match = value.match(
    /^(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?::(\d{2}))?\s*(am|pm)?$/,
  );
  if (!match) return null;
  let hour = numberValue(match[1]);
  const minute = Number(match[2] ?? 0);
  const period = match[3] ?? inheritedPeriod;
  if (hour === null || minute > 59 || hour > 23 || hour < 0) return null;
  if (period) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (period === "pm" ? 12 : 0);
  } else if (!match[2] && hour > 0 && hour <= 12) {
    return null;
  }
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function localDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function cleanName(raw: string): string {
  return raw
    .trim()
    .replace(/[.!?]+$/, "")
    .replace(/^(?:to |take (?:a |an )?|do |start )/i, "")
    .trim();
}

const clarify = (message: string): Command => ({ type: "clarify", message });

/** Discover an adjustment intent; the conversation layer supplies the target and any implied minutes. */
export function parseTimerAdjustment(
  text: string,
): { mode: "extend" | "set"; duration: string } | null {
  const set = text.match(
    /^(?:set|change)\s+(?:(?:my|the|this|current)\s+)?timer\s+to(?:\s+(.+))?$/i,
  );
  if (set) return { mode: "set", duration: set[1] ?? "" };
  const extension = text.match(
    /^(?:add|give me|i need|(?:extend|increase)(?:\s+(?:it|(?:(?:my|the|this|current)\s+)?(?:timer|activity|session)))?(?:\s+by)?)(?:\s+(.+))?$/i,
  );
  if (extension)
    return {
      mode: "extend",
      duration: (extension[1] ?? "")
        .replace(/\s+to (?:my |the |this )?timer$/i, "")
        .replace(/\b(?:another|more|extra)\b/gi, "")
        .replace(/\s+/g, " ")
        .trim(),
    };
  const more = text.match(
    /^(.+?)\s+(?:more|extra)(?:\s+(minutes?|mins?|hours?|hrs?))?$/i,
  );
  if (more && parseDuration(more[1], true) !== null)
    return { mode: "extend", duration: `${more[1]} ${more[2] ?? ""}`.trim() };
  return null;
}

/** Accept explicit starts and bounded imperative verbs, not activity keywords in arbitrary sentences. */
export function parseActivityRequest(
  text: string,
): { name: string; duration?: string; needsDuration?: boolean } | null {
  const future = /^i(?:'m| am) (?:going to|gonna|about to) |^i(?:'ll| will| want to| would like to) /i.test(text);
  const normalized = text
    .replace(/^(?:now[, ]+|let's |i (?:just )?started )/i, (prefix) =>
      /^i /i.test(prefix) ? "Start " : "")
    .replace(/\s+(?:right now|now|without (?:a )?(?:timer|duration)|open[- ]ended|until i (?:stop|finish))$/i, "")
    .replace(/^i(?:'m| am) (?:now |currently )/i, "I'm ")
    .replace(/^(?:i(?:'m| am) )?(?:switch(?:ing)? to|start(?:ing)? tracking|starting|track(?:ing)?)\s+/i, "Start ")
    .replace(/^i(?:'m| am) (?:taking|having|doing|on(?= a break)) (?:a )?/i, "Start ")
    .replace(/^i(?:'m| am)\s+(?:going to|gonna|about to)\s+/i, "Start ")
    .replace(/^i(?:'ll| will| want to| would like to)\s+/i, "Start ");
  if (
    /\b(?:then|later|tomorrow|yesterday|tonight|until|since|nahi|nahin|don't|not|never|nothing)\b|\b(?:and|but|or|aur)\s+(?:stop|pause|resume|finish|add|set|start|switch|extend|increase|delete|don't|do not|[a-z]+ing)\b/i.test(
      normalized,
    ) ||
    new RegExp("\\b(?:at|in|from|after) " + clockToken + "\\b", "i").test(normalized)
  )
    return null;
  const timer = normalized.match(
    /^(?:set|start|begin)(?:\s+(?:a|my|the))?\s+timer(?:\s+(?:for\s+)?(.*))?$/i,
  );
  if (timer) {
    const named = timer[1]?.match(/^(.+?) for (.+)$/i);
    const nameOnly = timer[1] && !/\d|\b(?:hours?|minutes?|mins?|hrs?|ghant[ae]|seconds?)\b/i.test(timer[1]);
    return {
      name: named?.[1] ?? (nameOnly ? timer[1] : "Focus session"),
      duration: named?.[2] ?? (nameOnly ? undefined : timer[1]),
      needsDuration: true,
    };
  }
  const durationFirst = normalized.match(
    /^(?:start|begin)\s+(?:an?\s+)?(.+?[ -](?:minutes?|mins?|hours?|hrs?))\s+(.+)$/i,
  );
  if (durationFirst && parseDuration(durationFirst[1]) !== null)
    return {
      name: cleanName(durationFirst[2].replace(/^timer for /i, "").replace(/\s+session$/i, "")),
      duration: durationFirst[1],
    };
  const explicit = normalized.match(
    /^(?:start\s+|begin\s+|i(?:'m| am)\s+)(.+)$/i,
  );
  const imperative =
    /^(?:study|learn|read|watch|work|practice|exercise|code|write|walk|meditate)\b/i.test(
      normalized,
    );
  if (!explicit && !imperative) return null;
  const activity = explicit?.[1] ?? normalized;
  if (/^(?:it|something|that|this|tracking|a timer|timer|for\b.*|going to .+|feeling\b.*|wondering\b.*|thinking about .+)$/i.test(activity))
    return null;
  if (
    explicit &&
    /^i(?:'m| am)\b/i.test(normalized) &&
    !/^(?:[a-z]+ing\b|study\b|work\b|read\b|watch\b|exercise\b|practice\b|code\b)/i.test(
      activity,
    )
  )
    return null;
  const parts = activity.match(/^(.+?)\s+for(?:\s+(.*))?$/i);
  const name = cleanName(parts?.[1] ?? activity);
  if (!name || !/\p{L}/u.test(name) || name.length > 200 ||
      /\b(?:minutes?|mins?|hours?|hrs?|ghant[ae]|timer|seconds?|phir|or|maybe|mat|kal)\b/i.test(name)) return null;
  return {
    name,
    duration: parts?.[2],
    needsDuration: !!parts || (future && !/\b(?:now|open[- ]ended|without (?:a )?(?:timer|duration))$/i.test(text)),
  };
}
const timeClarification = () =>
  clarify(
    "Is that AM or PM? Please include AM or PM, or use a 24-hour time such as 17:00.",
  );

function parseSchedule(text: string, now: Date): Command | null {
  const isTomorrow = /\btomorrow\b/i.test(text);
  const day = new Date(now);
  if (isTomorrow) day.setDate(day.getDate() + 1);
  const date = localDate(day);
  const value = text.replace(/\b(?:today|tomorrow)\b/gi, "").trim();
  const reminder = value.match(
    new RegExp(
      `^(?:remind me to|schedule)\\s+(.+?)\\s+at\\s+(${clockToken})(?:\\s+for\\s+(.+))?$`,
      "i",
    ),
  );
  if (reminder) {
    const startTime = parseClock(reminder[2]);
    if (!startTime) return timeClarification();
    const durationMin = reminder[3] ? parseDuration(reminder[3]) : 30;
    if (!durationMin)
      return clarify(
        "How long should this activity last? Include a duration such as 30 minutes.",
      );
    return {
      type: "schedule-preview",
      drafts: [{ name: cleanName(reminder[1]), date, startTime, durationMin }],
      ...(!reminder[3]
        ? {
            message:
              "I allowed 30 minutes for this reminder. You can edit the duration before saving.",
          }
        : {}),
    };
  }

  const clauses = value
    .split(/\s*,?\s*\bthen\b\s*/i)
    .map((clause) => clause.replace(/,\s*$/, "").trim())
    .filter(Boolean);
  const first = clauses[0]?.replace(/^(?:schedule|plan)\s+/i, "");
  const range =
    first?.match(
      new RegExp(
        `^from\\s+(${clockToken})\\s+(?:to|until)\\s+(${clockToken})\\s+(.+)$`,
        "i",
      ),
    ) ??
    first?.match(
      new RegExp(
        `^(.+?)\\s+from\\s+(${clockToken})\\s+(?:to|until)\\s+(${clockToken})$`,
        "i",
      ),
    );
  if (!range) return null;
  const nameFirst = !/^from\s/i.test(first);
  const rawStart = range[nameFirst ? 2 : 1];
  const rawEnd = range[nameFirst ? 3 : 2];
  const rawName = range[nameFirst ? 1 : 3];
  const periodStart = rawStart
    .toLowerCase()
    .replace(/\./g, "")
    .match(/(am|pm)$/)?.[1];
  const periodEnd = rawEnd
    .toLowerCase()
    .replace(/\./g, "")
    .match(/(am|pm)$/)?.[1];
  const startTime = parseClock(rawStart, periodEnd);
  const endTime = parseClock(rawEnd, periodStart);
  if (!startTime || !endTime) return timeClarification();
  const toMinutes = (time: string) =>
    Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  const start = toMinutes(startTime);
  let cursor = toMinutes(endTime);
  if (cursor <= start)
    return clarify(
      "The end must be later than the start. For an overnight plan, add each date separately.",
    );
  const drafts: ScheduleDraft[] = [
    { name: cleanName(rawName), date, startTime, durationMin: cursor - start },
  ];
  for (const clause of clauses.slice(1)) {
    const forDuration = clause.match(/^(.+?)\s+for\s+(.+)$/i);
    const breakDuration = clause.match(
      /^(?:take\s+)?(?:a\s+|an\s+)?(.+?)\s+break$/i,
    );
    let durationMin: number | null;
    let name: string;
    if (forDuration) {
      name = cleanName(forDuration[1]);
      durationMin = parseDuration(forDuration[2]);
    } else if (breakDuration) {
      name = "Break";
      durationMin = parseDuration(breakDuration[1]);
    } else
      return clarify(
        `How long should “${clause}” last? Try “then work on my project for an hour”.`,
      );
    if (!durationMin)
      return clarify(
        `I couldn't understand the duration for “${name}”. Try minutes or hours.`,
      );
    if (cursor + durationMin > 1440)
      return clarify(
        "This plan crosses midnight. Please create the next day’s activities separately.",
      );
    drafts.push({
      name,
      date,
      startTime: `${String(Math.floor(cursor / 60)).padStart(2, "0")}:${String(cursor % 60).padStart(2, "0")}`,
      durationMin,
    });
    cursor += durationMin;
  }
  return { type: "schedule-preview", drafts };
}

export function parseCommand(input: string, now = new Date()): Command {
  const text = normalizeCasualCommand(input
    .trim()
    .replace(/’/g, "'")
    .replace(/^[\s,]*(?:(?:hey|okay|ok)\s+)?(?:boss|sobs)[,\s]+/i, "")
    .replace(/^(?:please\s+)/i, "")
    .replace(/[.!?]+$/, "")
    .replace(/\s+please$/i, "")
    .replace(/\s+/g, " "));
  if (!text)
    return clarify(
      "What should I track?",
    );
  const value = text.toLowerCase().replace(/’/g, "'");

  if (
    /^(?:(?:pause|hold)(?:\s+(?:it|(?:my |the |this )?(?:timer|activity|session)))?|hold on|stop counting for now|take a break|pause for now)$/.test(
      value,
    )
  )
    return { type: "pause" };
  if (/^(?:carry on|start counting again|keep going|continue working)$/.test(value))
    return { type: "resume" };
  const resume = text.match(/^(?:resume|continue|restart)(?:\s+(.*))?$/i);
  if (resume) {
    const name = resume[1]?.replace(/^(?:my |the |this )/i, "").trim();
    return {
      type: "resume",
      ...(!name || /^(?:timer|activity|session)$/i.test(name) ? {} : { name }),
    };
  }
  if (
    /^(?:(?:stop|finish|end|complete)(?: (?:my|the|this))?(?: (?:current )?(?:timer|activity|session))?|i(?:'m| am) (?:done|finished)(?: now)?|i(?:'ve| have)? (?:just )?(?:finished|completed)|done|finished|stop tracking|end the timer)$/.test(
      value,
    )
  )
    return { type: "finish" };
  const done = text.match(/^(?:i(?:'m| am) (?:done|finished)(?: with)?|i(?:'ve| have)? (?:just )?(?:finished|completed)|done with|finish|stop(?: tracking)?)\s+(.+)$/i);
  if (done && !/\b(?:and|then|or|phir|aur|for|not|never)\b/i.test(done[1]))
    return { type: "finish", name: done[1] };
  if (/^(?:how (?:long|much time) (?:have i (?:been .+|spent.*)|has (?:it |the timer )?been)|time elapsed|kitna (?:time|waqt) hua(?: hai)?)$/.test(value))
    return { type: "current" };
  if (
    /^(?:what (?:am i|are we) doing(?: right now)?|what(?:'s| is) (?:my |the )?current (?:activity|timer)|current activity)$/.test(
      value,
    )
  )
    return { type: "current" };
  if (
    /^(?:what(?:'s| is) next|what(?:'s| is) (?:my |the )?next activity|next activity)$/.test(
      value,
    )
  )
    return { type: "next" };
  if (
    /^(?:(?:what(?:'s| is)(?: on)?|show(?: me)?|read(?: me)?) (?:my |the )?schedule(?: (?:for )?today)?|today(?:'s)? schedule)$/.test(
      value,
    )
  )
    return { type: "schedule" };
  if (
    /^(?:how (?:was|is) my day|(?:give me (?:a |my )?|show(?: me)? (?:my )?)?(?:daily review|day review|review my day))$/.test(
      value,
    )
  )
    return { type: "review" };

  const adjustment = parseTimerAdjustment(text);
  if (adjustment) {
    const minutes = parseDuration(adjustment.duration);
    return minutes
      ? adjustment.mode === "extend"
        ? { type: "extend", minutes }
        : { type: "set-duration", durationMin: minutes }
      : clarify(
          adjustment.mode === "extend"
            ? "How many minutes should I add?"
            : "What total duration should the timer have?",
        );
  }

  const plan = text.match(
    new RegExp(
      `^plan(?:\\s+my)?\\s+(?:evening|morning|afternoon|day|remaining day)(?:\\s+from\\s+(${clockToken}))?$`,
      "i",
    ),
  );
  if (plan) {
    if (!plan[1]) return { type: "plan" };
    const startTime = parseClock(plan[1]);
    return startTime ? { type: "plan", startTime } : timeClarification();
  }

  const scheduled = parseSchedule(text, now);
  if (scheduled) return scheduled;

  if (/\b(?:then|phir)\b|\b(?:and|aur)\s+(?:start|stop|pause|resume|finish|add|extend|shuru|rok|band)\b/i.test(text))
    return clarify("I heard more than one action. Tell me which action to do first.");

  const activity = parseActivityRequest(text);
  if (activity) {
    if (!activity.needsDuration && !activity.duration)
      return { type: "start", name: activity.name };
    const durationMin = activity.duration
      ? parseDuration(activity.duration)
      : null;
    if (!durationMin)
      return clarify(
        "What duration should I use? Try “30 minutes” or “an hour”, up to 24 hours.",
      );
    const name = activity.name;
    if (!name) return clarify("What activity would you like to start?");
    return { type: "start", name, durationMin };
  }
  if (/^(?:start|begin|i(?:'m| am))\b/i.test(text))
    return clarify(
      "What activity should I track now?",
    );
  if (/^(?:remind|schedule|from|plan)\b/i.test(text))
    return clarify(
      "Include an activity and a clear time, like “Remind me to exercise at 6 PM” or “From 5 PM to 6 PM study Python”.",
    );
  return clarify(
    "I can help with activities and timers. What would you like to do?",
  );
}
