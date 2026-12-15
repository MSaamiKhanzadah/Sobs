import type { AppData } from "../types";
import type { ConversationResult, ConversationState } from "./conversation";
import { checkGapReport } from "./accountability.ts";
import { clockToken, parseClock, parseDuration } from "./commands.ts";
import { dateAt, formatTime, localDate, shiftDate, timeOf } from "./schedule.ts";

const past = /^(?:log|record|i (?:was|had|did|took)|i(?:'ve| have) been) (.+)$/i;
const verbs: Record<string, string> = {
  studied: "studying", worked: "working", watched: "watching", exercised: "exercise",
  rested: "rest", slept: "sleep", walked: "walking", coded: "coding", read: "reading",
};

/** Require a past-tense statement or an explicit log request. Bare ranges belong to scheduling. */
function parseReport(text: string) {
  if (/^record (?:that|it)$/i.test(text)) return null;
  const spent = text.match(/^(?:(?:i spent|log|record) (?:the )?(?:last )?|for the last )(.+? (?:minutes?|mins?|hours?|hrs?|ghant[ae])) (?:i was |on |of |as )?(.+)$/i);
  if (spent) return { name: spent[2], time: spent[1] };
  const since = text.match(/^mai[n]? (.+? (?:minutes?|mins?|ghant[ae])) se (?:(.+?) )?(padh|kar) rah[ai](?: (?:hu|hoon|hun))?$/i);
  if (since && (since[2] || /^padh$/i.test(since[3])))
    return { name: since[2] ?? "padhai", time: since[1] };
  const hindi = text.match(/^(?:maine|main|mai) (?:pichh?le )?(.+? (?:minutes?|mins?|ghant[ae])) (.+?)(?: kar rah[ai] th[ai]| kiya| ki| padha| liya)$/i);
  if (hindi) return { name: hindi[2], time: hindi[1] };
  const clause = text.match(/^(.+?) (?:for (?:the )?(?:last |past )?|(?=(?:yesterday )?from ))(.+)$/i);
  const subject = clause?.[1] ?? text;
  const explicit = subject.match(past);
  const action = subject.match(/^i ([a-z]+)( .+)?$/i);
  const verb = action?.[1].toLowerCase();
  const name = explicit?.[1] ?? (verb && Object.hasOwn(verbs, verb)
    ? verbs[verb] + (action?.[2] ?? "")
    : undefined);
  if (!name) return null;
  return { name: name.replace(/^having /i, ""), time: clause?.[2] };
}

function intervalFor(time: string, end: number) {
  const minutes = parseDuration(time.replace(/^(?:for )?(?:the )?(?:last |past )?/i, ""));
  if (minutes !== null) return { start: end - minutes * 60_000, end };
  const range = time.match(new RegExp(
    `^(?:yesterday )?(?:from )?(${clockToken}) (?:to|until) (${clockToken})(?: (?:today|yesterday))?$`, "i",
  ));
  if (!range) return null;
  const period = (v: string) => v.toLowerCase().replace(/\./g, "").match(/(am|pm)$/)?.[1];
  const from = parseClock(range[1], period(range[2]));
  const to = parseClock(range[2], period(range[1]));
  if (!from || !to) return null;
  const day = shiftDate(localDate(end), /yesterday/i.test(time) ? -1 : 0);
  const start = dateAt(day, from), finish = dateAt(day, to);
  if (timeOf(start) !== from || timeOf(finish) !== to || finish <= start || finish > end)
    return null;
  return { start, end: finish };
}

/** Keep the spoken interval frozen across follow-ups. Nothing is saved until a fresh yes. */
export function resolveRetrospective(
  text: string,
  previous: ConversationState,
  data: AppData,
  now: number,
  timeout: number,
): ConversationResult | null {
  const pending = previous.pending?.kind === "retrospective" ? previous.pending : null;
  const state = { ...previous, pending: null };
  const reply = (reply: string) => ({ state, command: null, reply });
  if (pending && /^(?:no|cancel|nope|never mind|nahi|skip)$/i.test(text))
    return reply("Okay, nothing saved.");
  if (pending?.start !== undefined && /^(?:yes|confirm|save it|record (?:that|it)|ok(?:ay)?|haan|ha)$/i.test(text)) {
    const { name, start, end } = pending;
    return { state, command: { type: "accountability-record", manual: true, name, start, end } };
  }
  const correction = pending && text.match(/^(?:actually(?: i was)?|i meant) (.+)$/i)?.[1];
  const answer = pending && intervalFor(correction || text, pending.end);
  const report = parseReport(text);
  if (!report && !answer && !correction) return null;
  if (!report?.time && previous.pending?.kind === "accountability" &&
      previous.pending.context.stage === "gap-activity") return null;
  const name = (report?.name ?? (answer ? pending?.name : correction))?.trim();
  if (!name || name.length > 200 || !/\p{L}/u.test(name) ||
      /\b(?:not|never|nothing|then|tomorrow|yesterday|minutes?|hours?|from|until|at|since|nahi)\b/i.test(name))
    return reply("Tell me one activity and its past time range.");
  const interval = report?.time ? intervalFor(report.time, now) : answer ||
    (correction && pending?.start !== undefined ? { start: pending.start, end: pending.end } : null);
  if (interval) {
    try {
      if (checkGapReport(data, { ...interval, name, manual: true }, now) === "duplicate")
        return reply("Already recorded.");
    } catch {
      return reply("That time overlaps an existing record. Check History.");
    }
  }
  const question = interval
    ? `Record ${name} from ${formatTime(interval.start)} to ${formatTime(interval.end)}${localDate(interval.start) === localDate(now) ? "" : " on " + localDate(interval.start)}?`
    : "What past time range? Say “the last 20 minutes” or include AM or PM.";
  return {
    command: null, question,
    state: {
      ...state,
      pending: {
        kind: "retrospective", name, end: now, ...interval, question, expiresAt: now + timeout,
      },
    },
  };
}
