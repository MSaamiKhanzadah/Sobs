import type { AppData, Occurrence, Repeat, ScheduleItem } from "../types";
import type { ConversationResult, ConversationState } from "./conversation.ts";
import {
  clockToken,
  parseClock,
  parseCommand,
  parseDuration,
} from "./commands.ts";
import {
  dateAt,
  durationFromTimes,
  formatTime,
  getDailyPlan,
  localDate,
  makeSchedule,
  occurrencesForDate,
  shiftDate,
  timeOf,
  firstOccurrenceForSeries,
  nextScheduledOccurrence,
} from "./schedule.ts";
import {
  inspectProposal,
  scheduleStamp,
  type ScheduleProposal,
  type PlanConflict,
} from "./schedule-changes.ts";
import { suggestCategory } from "./timer.ts";

interface Environment {
  data: AppData;
  now: number;
  assistantName: string;
}
interface Request {
  name: string;
  date: string;
  startTime?: string;
  endTime?: string;
  durationMin?: number;
  repeat: Repeat;
  weekdays: number[];
  endDate?: string;
  fixed: boolean;
}
interface Planning {
  date: string;
  items: ScheduleItem[];
  fromTime?: string;
}
type Operation = "move" | "cancel" | "complete";
export type ScheduleContext =
  | {
      step: "draft";
      request: Request;
      field: "name" | "time" | "duration";
      planning?: Planning;
    }
  | { step: "plan-choice" | "plan-next"; plan: Planning }
  | { step: "plan-from"; plan: Planning }
  | {
      step: "target";
      keys: string[];
      operation: Operation;
      time?: string;
      series: boolean;
      explicitDate: boolean;
    }
  | { step: "scope"; target: Occurrence; operation: Operation; time?: string }
  | { step: "move"; target: Occurrence; series: boolean }
  | { step: "confirm"; proposal: ScheduleProposal }
  | { step: "conflict"; proposal: ScheduleProposal; conflict: PlanConflict }
  | { step: "conflict-time"; proposal: ScheduleProposal; target: Occurrence }
  | { step: "reminder"; key: string };

const DAYS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
];
const DAY_TOKEN =
  "(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)";
const yes =
  /^(?:yes|yeah|yep|sure|confirm|save|save it|save the plan|yes please|do it|okay|ok)$/i;
const no = /^(?:no|nope|cancel|never mind|nevermind|no thanks)$/i;
function ask(
  state: ConversationState,
  context: ScheduleContext,
  question: string,
  now: number,
): ConversationResult {
  return {
    state: {
      ...state,
      pending: { kind: "schedule", context, question, expiresAt: now + 120000 },
    },
    command: null,
    question,
  };
}
const reply = (state: ConversationState, text: string): ConversationResult => ({
  state: { ...state, pending: null },
  command: null,
  reply: text,
});
function onDay(data: AppData, key: string) {
  return occurrencesForDate(data, key.slice(-10)).find((o) => o.key === key);
}
const matching = (name: string, query: string) =>
  query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => name.toLowerCase().includes(w));

function extractDate(text: string, now: number) {
  const match = text.match(
    /\b(?:on\s+)?(\d{4}-\d{2}-\d{2}|today|tomorrow)(?:'s)?\b/i,
  );
  const date = match
    ? /tomorrow/i.test(match[1])
      ? shiftDate(localDate(now), 1)
      : /today/i.test(match[1])
        ? localDate(now)
        : match[1]
    : localDate(now);
  return {
    date,
    text: match ? text.replace(match[0], " ").trim() : text,
    explicit: !!match,
  };
}
function extractRecurrence(text: string): {
  text: string;
  repeat: Repeat;
  weekdays: number[];
} {
  const simple = text.match(
    /\b(?:every\s+(weekday|weekend|day|week)|daily|weekly|weekdays|weekends)\b/i,
  );
  if (simple) {
    const s = simple[0].toLowerCase();
    const rest = text.replace(simple[0], " ");
    const on = rest.match(new RegExp(`\\bon\\s+(${DAY_TOKEN})\\b`, "i"));
    if ((s === "weekly" || s === "every week") && on)
      return {
        text: rest.replace(on[0], ""),
        repeat: "custom",
        weekdays: [DAYS.indexOf(on[1].toLowerCase())],
      };
    return {
      text: rest,
      repeat: s.includes("weekday")
        ? "weekdays"
        : s.includes("weekend")
          ? "weekends"
          : s === "weekly" || s.includes("week")
            ? "weekly"
            : "daily",
      weekdays: [],
    };
  }
  const days = text.match(
    new RegExp(
      `\\bevery\\s+(${DAY_TOKEN}(?:\\s*(?:to|through|and|,|-)\\s*${DAY_TOKEN})*)`,
      "i",
    ),
  );
  if (days) {
    const names = [
      ...days[1].toLowerCase().matchAll(new RegExp(DAY_TOKEN, "g")),
    ].map((m) => DAYS.indexOf(m[0]));
    let weekdays = names;
    if (/\b(?:to|through)\b|-/.test(days[1])) {
      weekdays = [];
      for (let day = names[0], n = 0; n < 7; n++, day = (day + 1) % 7) {
        weekdays.push(day);
        if (day === names.at(-1)) break;
      }
    }
    return {
      text: text.replace(days[0], " "),
      repeat: weekdays.join(",") === "1,2,3,4,5" ? "weekdays" : "custom",
      weekdays: [...new Set(weekdays)],
    };
  }
  return { text, repeat: "none", weekdays: [] };
}

export function parseScheduleRequest(
  input: string,
  now: number,
): Request | null {
  if (!/^(?:schedule\b|every\b|daily\b|weekly\b)/i.test(input)) return null;
  const recurrence = extractRecurrence(input);
  if (/\bevery\b/i.test(recurrence.text))
    throw new Error(
      "Use daily, weekdays, weekends, weekly, or selected weekday names for recurrence.",
    );
  let text = recurrence.text
    .replace(/^schedule\s+/i, "")
    .replace(/^[,\s]+|[,\s]+$/g, "");
  const ending = text.match(/\buntil\s+(\d{4}-\d{2}-\d{2})\b/i);
  if (ending) text = text.replace(ending[0], "");
  const dated = extractDate(text, now);
  text = dated.text;
  const range = text.match(
    new RegExp(
      `\\s+from\\s+(${clockToken})\\s+(?:to|until)\\s+(${clockToken})`,
      "i",
    ),
  );
  const at = text.match(new RegExp(`\\s+at\\s+(${clockToken})`, "i"));
  let startTime: string | undefined,
    endTime: string | undefined,
    durationMin: number | undefined;
  if (range) {
    const period = range[2]
      .replace(/\./g, "")
      .match(/(am|pm)$/i)?.[1]
      ?.toLowerCase();
    startTime = parseClock(range[1], period) ?? undefined;
    const end = parseClock(
      range[2],
      range[1]
        .replace(/\./g, "")
        .match(/(am|pm)$/i)?.[1]
        ?.toLowerCase(),
    );
    if (startTime && end) {
      try {
        durationMin = durationFromTimes(dated.date, startTime, end);
        endTime = end;
      } catch {
        /* Ask for a duration instead of guessing. */
      }
    }
    text = text.replace(range[0], "");
  } else if (at) {
    startTime = parseClock(at[1]) ?? undefined;
    text = text.replace(at[0], "");
  }
  const duration = text.match(/\s+for\s+(.+)$/i);
  if (duration) {
    durationMin = parseDuration(duration[1]) ?? undefined;
    text = text.replace(duration[0], "");
  }
  const fixed = /\bfixed\b/i.test(text);
  const name = text
    .replace(/\b(?:fixed|flexible)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (/\buntil\b/i.test(name))
    throw new Error("Use YYYY-MM-DD for an optional recurrence end date.");
  return {
    name,
    date: dated.date,
    startTime,
    endTime,
    durationMin,
    repeat: recurrence.repeat,
    weekdays: recurrence.weekdays,
    fixed,
    ...(ending ? { endDate: ending[1] } : {}),
  };
}
function itemFrom(request: Request, data: AppData): ScheduleItem {
  return {
    ...makeSchedule(
      {
        name: request.name,
        date: request.date,
        startTime: request.startTime!,
        durationMin: request.durationMin!,
      },
      suggestCategory(data, request.name),
    ),
    repeat: request.repeat,
    weekdays: request.weekdays,
    fixed: request.fixed,
    ...(request.endDate ? { endDate: request.endDate } : {}),
    ...(request.endTime ? { endTime: request.endTime } : {}),
  };
}
function summary(proposal: ScheduleProposal, data: AppData): string {
  const describe = (item: ScheduleItem) => {
    const first = firstOccurrenceForSeries(
      { ...data, schedules: [item], overrides: [] },
      item.id,
    );
    const start = first?.start ?? dateAt(item.date, item.startTime),
      end = first?.end ?? start + item.durationMin * 60000;
    return `${item.name}${item.fixed ? " (fixed)" : ""} from ${formatTime(start)} to ${formatTime(end)}${localDate(end) !== localDate(start) ? " next day" : ""} on ${localDate(start)}${item.repeat !== "none" ? `, repeating ${item.repeat === "custom" ? item.weekdays.map((d) => DAYS[d]).join(", ") : item.repeat}` : ""}${item.endDate ? ` until ${item.endDate}` : ""}`;
  };
  const nameFor = (key: string) =>
    data.schedules.find((s) => key.startsWith(s.id + ":"))?.name ??
    proposal.actions
      .flatMap((a) => (a.kind === "add" ? [a.item] : []))
      .find((s) => key.startsWith(s.id + ":"))?.name ??
    "activity";
  return proposal.actions
    .map((a) =>
      a.kind === "add" || a.kind === "update-series"
        ? `${a.kind === "add" ? "Schedule" : "Update series"} ${describe(a.item)}`
        : a.kind === "delete-series"
          ? `Delete the entire ${data.schedules.find((s) => s.id === a.id)?.name ?? "selected"} series`
          : `${a.patch.skipped ? "Skip" : a.patch.completed ? "Confirm actually completed" : "Move"} ${nameFor(a.key)} on ${a.key.slice(-10)}${a.patch.startTime ? " to " + formatTime(a.patch.startTime) : ""}`,
    )
    .join("; ");
}
function ready(
  state: ConversationState,
  proposal: ScheduleProposal,
  env: Environment,
): ConversationResult {
  try {
    const check = inspectProposal(env.data, proposal);
    if (check.conflicts.length) {
      const conflict = check.conflicts[0],
        both = conflict.a.fixed && conflict.b.fixed;
      return ask(
        state,
        { step: "conflict", proposal, conflict },
        both
          ? `${conflict.a.name} and ${conflict.b.name} are both fixed and overlap on ${conflict.a.date}. Say which activity to move or skip, or say keep both.`
          : `${conflict.a.name} overlaps ${conflict.b.name} on ${conflict.target.date}. ${conflict.a.fixed || conflict.b.fixed ? "The fixed commitment stays in place. " : ""}Would you like to skip ${conflict.target.name} for that day, move it, or keep both?`,
        env.now,
      );
    }
    const exceptions = proposal.actions.some(
      (a) => a.kind === "occurrence" && (a.patch.skipped || a.patch.startTime),
    );
    return ask(
      state,
      { step: "confirm", proposal },
      `${summary(proposal, env.data)}. ${exceptions ? "Occurrence changes apply only to the named dates. Recurring series may overlap again on other dates. " : ""}Should I save ${proposal.actions.length > 1 ? "these changes" : "this change"}?`,
      env.now,
    );
  } catch (e) {
    return reply(state, (e as Error).message);
  }
}
function advanceDraft(
  state: ConversationState,
  request: Request,
  env: Environment,
  planning?: Planning,
): ConversationResult {
  if (!request.name)
    return ask(
      state,
      { step: "draft", request, field: "name", planning },
      "What activity would you like to schedule?",
      env.now,
    );
  if (!request.startTime)
    return ask(
      state,
      { step: "draft", request, field: "time", planning },
      `At what time should I schedule ${request.name} on ${request.date}? Include AM or PM.`,
      env.now,
    );
  if (!request.durationMin)
    return ask(
      state,
      { step: "draft", request, field: "duration", planning },
      `For how long should ${request.name} last?`,
      env.now,
    );
  const item = itemFrom(request, env.data);
  if (planning) {
    const plan = {
      ...planning,
      items: [...planning.items, item],
      fromTime: undefined,
    };
    return ask(
      state,
      { step: "plan-next", plan },
      `${item.name} is in your preview at ${formatTime(item.startTime)} for ${item.durationMin} minutes. Nothing is saved yet. What would you like to add next? Say finish planning when ready.`,
      env.now,
    );
  }
  return ready(
    state,
    {
      stamp: scheduleStamp(env.data),
      actions: [{ kind: "add", item }],
      keep: [],
    },
    env,
  );
}
function savedNames(data: AppData) {
  return [
    ...new Map(
      [...data.schedules, ...data.activities].map((a) => [
        a.name.toLowerCase(),
        a.name,
      ]),
    ).values(),
  ];
}
function choosePlanItem(
  text: string,
  state: ConversationState,
  plan: Planning,
  env: Environment,
): ConversationResult | null {
  if (parseDuration(text) !== null)
    return ask(
      state,
      { step: "plan-choice", plan },
      "What activity would you like to plan?",
      env.now,
    );
  const base = parseCommand(text, new Date(env.now));
  if (base.type !== "clarify" && base.type !== "start") return null;
  let supplied: Request;
  try {
    supplied = parseScheduleRequest(
      `Schedule ${text.replace(/^then\s+/i, "")}`,
      env.now,
    )!;
  } catch (e) {
    return reply(state, (e as Error).message);
  }
  const requestedName = base.type === "start" ? base.name : supplied.name;
  const names = savedNames(env.data),
    matches = names.filter((n) => matching(n, requestedName));
  if (matches.length > 1)
    return ask(
      state,
      { step: "plan-choice", plan },
      `Which one: ${matches.join(" or ")}?`,
      env.now,
    );
  const name = matches[0] ?? requestedName;
  if (!name.trim() || name.length > 200)
    return ask(
      state,
      { step: "plan-choice", plan },
      "What activity would you like to plan?",
      env.now,
    );
  return advanceDraft(
    state,
    {
      ...supplied,
      name,
      date: supplied.date || plan.date,
      startTime: supplied.startTime ?? plan.fromTime,
      durationMin:
        base.type === "start" ? base.durationMin : supplied.durationMin,
    },
    env,
    plan,
  );
}
function targetChange(
  state: ConversationState,
  target: Occurrence,
  operation: Operation,
  time: string | undefined,
  series: boolean,
  env: Environment,
): ConversationResult {
  const proposal: ScheduleProposal = {
    stamp: scheduleStamp(env.data),
    actions: [],
    keep: [],
  };
  if (operation === "move") {
    if (!time)
      return ask(
        state,
        { step: "move", target, series },
        `What time would you like to move ${target.name} to? Include AM or PM.`,
        env.now,
      );
    if (series) {
      const item = env.data.schedules.find((s) => s.id === target.id)!;
      proposal.actions.push({
        kind: "update-series",
        item: {
          ...item,
          startTime: time,
          ...(item.endTime
            ? {
                endTime: timeOf(
                  dateAt(item.date, time) + item.durationMin * 60000,
                ),
              }
            : {}),
        },
      });
    } else
      proposal.actions.push({
        kind: "occurrence",
        key: target.key,
        patch: { startTime: time },
      });
  } else if (operation === "cancel" && series)
    proposal.actions.push({ kind: "delete-series", id: target.id });
  else
    proposal.actions.push({
      kind: "occurrence",
      key: target.key,
      patch: operation === "cancel" ? { skipped: true } : { completed: true },
    });
  return ready(state, proposal, env);
}

/** Bounded scheduling conversations, dispatched before the timer conversation's generic yes/no handling. */
export function resolveScheduling(
  text: string,
  state: ConversationState,
  env: Environment,
): ConversationResult | null {
  const pending =
    state.pending?.kind === "schedule" ? state.pending.context : undefined;
  const clean: ConversationState = { ...state, pending: null };
  if (pending) {
    if (/^(?:no[, ]+)?(?:i meant|i mean|make it|change it to)\b/i.test(text))
      return reply(
        clean,
        "Your timer is unchanged. Please restate the scheduling request with the corrected details; the unsaved preview was cancelled.",
      );
    if (pending.step === "reminder" && no.test(text))
      return {
        state: clean,
        command: {
          type: "scheduled-reminder",
          key: pending.key,
          dismiss: false,
        },
      };
    if (no.test(text))
      return reply(clean, "Okay, no schedule changes were saved.");
    if (pending.step === "reminder") {
      if (yes.test(text) || /^(?:start|start it)$/i.test(text))
        return {
          state: clean,
          command: { type: "scheduled-start", key: pending.key },
        };
      if (/^(?:snooze|later|not now)(?:.*)?$/i.test(text))
        return {
          state: clean,
          command: {
            type: "scheduled-reminder",
            key: pending.key,
            dismiss: false,
          },
        };
      if (/^(?:dismiss|skip reminder)$/i.test(text))
        return {
          state: clean,
          command: {
            type: "scheduled-reminder",
            key: pending.key,
            dismiss: true,
          },
        };
    } else if (pending.step === "confirm") {
      if (yes.test(text))
        return {
          state: clean,
          command: { type: "schedule-apply", proposal: pending.proposal },
        };
    } else if (pending.step === "draft") {
      if (
        pending.field === "name" &&
        !yes.test(text) &&
        parseDuration(text) === null &&
        text.trim() &&
        text.length <= 200 &&
        parseCommand(text).type === "clarify"
      )
        return advanceDraft(
          clean,
          { ...pending.request, name: text },
          env,
          pending.planning,
        );
      if (pending.field === "time") {
        const time = parseClock(text.replace(/^at\s+/i, ""));
        if (time)
          return advanceDraft(
            clean,
            { ...pending.request, startTime: time },
            env,
            pending.planning,
          );
      } else {
        const duration = parseDuration(text.replace(/^for\s+/i, ""));
        if (duration)
          return advanceDraft(
            clean,
            { ...pending.request, durationMin: duration },
            env,
            pending.planning,
          );
      }
      if (
        parseCommand(text).type === "clarify" &&
        /^[\d\s:apm.]+$|\b(?:minutes?|hours?)\b/i.test(text)
      )
        return ask(
          clean,
          pending,
          pending.field === "time"
            ? "What time? Include AM or PM, such as 5 PM."
            : "How long? Say minutes or hours, such as one hour.",
          env.now,
        );
    } else if (pending.step === "plan-choice" || pending.step === "plan-next") {
      if (yes.test(text))
        return ask(
          clean,
          pending,
          "Which activity would you like to plan? Say finish planning to review the current preview.",
          env.now,
        );
      if (
        /^(?:done|finish(?: planning)?|that'?s all|save(?: the)? plan)$/i.test(
          text,
        )
      )
        return pending.plan.items.length
          ? ready(
              clean,
              {
                stamp: scheduleStamp(env.data),
                actions: pending.plan.items.map((item) => ({
                  kind: "add",
                  item,
                })),
                keep: [],
              },
              env,
            )
          : reply(clean, "There are no proposed activities to save.");
      const next = choosePlanItem(text, clean, pending.plan, env);
      if (next) return next;
    } else if (pending.step === "plan-from") {
      const time = parseClock(text);
      if (time)
        return resolveScheduling(`Plan my day from ${time}`, clean, env);
      if (/^[\d\s:apm.]+$/i.test(text))
        return ask(
          clean,
          pending,
          "Include AM or PM for the planning start time.",
          env.now,
        );
    } else if (pending.step === "target") {
      const at = text.match(
        new RegExp(`^(.*?)\\s+at\\s+(${clockToken})$`, "i"),
      );
      const chosenTime = parseClock(at?.[2] ?? text);
      const name = at?.[1] ?? (chosenTime ? "" : text);
      const matches = pending.keys
        .map((k) => onDay(env.data, k))
        .filter(
          (o): o is Occurrence =>
            !!o &&
            (!chosenTime || timeOf(o.start) === chosenTime) &&
            (!name || matching(o.name, name)),
        );
      if (matches.length === 1)
        return targetChange(
          clean,
          matches[0],
          pending.operation,
          pending.time,
          pending.series,
          env,
        );
    } else if (pending.step === "scope") {
      if (
        /^(?:only (?:this|today)|this occurrence|today|one occurrence)$/i.test(
          text,
        )
      )
        return targetChange(
          clean,
          pending.target,
          pending.operation,
          pending.time,
          false,
          env,
        );
      if (
        /^(?:the )?(?:entire series|whole series|all occurrences)$/i.test(text)
      )
        return targetChange(
          clean,
          pending.target,
          pending.operation,
          pending.time,
          true,
          env,
        );
    } else if (pending.step === "move" || pending.step === "conflict-time") {
      const time = parseClock(text.replace(/^(?:at|to)\s+/i, ""));
      if (time) {
        if (pending.step === "move")
          return targetChange(
            clean,
            pending.target,
            "move",
            time,
            pending.series,
            env,
          );
        return ready(
          clean,
          {
            ...pending.proposal,
            actions: [
              ...pending.proposal.actions,
              {
                kind: "occurrence",
                key: pending.target.key,
                patch: { startTime: time },
              },
            ],
          },
          env,
        );
      }
      if (/^[\d\s:apm.]+$/i.test(text))
        return ask(clean, pending, "What time? Include AM or PM.", env.now);
    } else if (pending.step === "conflict") {
      const { conflict, proposal } = pending;
      if (/^(?:keep both|keep both activities|keep)$/i.test(text))
        return ready(
          clean,
          { ...proposal, keep: [...proposal.keep, conflict.pair] },
          env,
        );
      const decision = text.match(/^(skip|move)(?:\s+(.+))?$/i);
      if (decision) {
        const both = conflict.a.fixed && conflict.b.fixed;
        const inline = decision[2]?.match(
          new RegExp(`\\s+to\\s+(${clockToken})$`, "i"),
        );
        const named = decision[2]
          ?.replace(inline?.[0] ?? "\u0000", "")
          .replace(/\s+(?:today|for (?:today|that day))$/i, "");
        if (
          !both &&
          named &&
          !/^(?:it|this activity|that activity)$/i.test(named) &&
          !matching(conflict.target.name, named)
        )
          return ask(
            clean,
            pending,
            `I was asking about ${conflict.target.name}. Say move it, skip it, or keep both.`,
            env.now,
          );
        const matches = both
          ? [conflict.a, conflict.b].filter(
              (o) =>
                named &&
                !/^(?:it|this activity|that activity)$/i.test(named) &&
                matching(o.name, named),
            )
          : [conflict.target];
        if (matches.length !== 1)
          return ask(
            clean,
            pending,
            `Both are fixed. Which activity should I ${decision[1]}: ${conflict.a.name} or ${conflict.b.name}?`,
            env.now,
          );
        const target = matches[0];
        if (decision[1].toLowerCase() === "skip")
          return ready(
            clean,
            {
              ...proposal,
              actions: [
                ...proposal.actions,
                {
                  kind: "occurrence",
                  key: target.key,
                  patch: { skipped: true },
                },
              ],
            },
            env,
          );
        const time = inline ? parseClock(inline[1]) : null;
        if (time)
          return ready(
            clean,
            {
              ...proposal,
              actions: [
                ...proposal.actions,
                {
                  kind: "occurrence",
                  key: target.key,
                  patch: { startTime: time },
                },
              ],
            },
            env,
          );
        return ask(
          clean,
          { step: "conflict-time", proposal, target },
          `What time would you like to move ${target.name} to?`,
          env.now,
        );
      }
    }
    if (yes.test(text))
      return ask(clean, pending, state.pending!.question, env.now);
  }
  if (
    /^(?:help me )?plan my (?:day|evening|morning|afternoon)(?: from .+)?$|^what should i do today$/i.test(
      text,
    )
  ) {
    const from = text.match(/\s+from\s+(.+)$/i),
      evening = /evening/i.test(text);
    const plan: Planning = {
      date: localDate(env.now),
      items: [],
      ...(from && parseClock(from[1])
        ? { fromTime: parseClock(from[1])! }
        : {}),
    };
    if (from && !parseClock(from[1]))
      return ask(
        clean,
        { step: "plan-from", plan },
        "From what time should we plan? Include AM or PM.",
        env.now,
      );
    const names = savedNames(env.data);
    const commitments = getDailyPlan(env.data, plan.date).occurrences.filter(
      (o) =>
        !o.completed &&
        o.end > env.now &&
        (!evening || o.end > dateAt(plan.date, "17:00")),
    );
    return ask(
      clean,
      { step: "plan-choice", plan },
      `${
        commitments.length
          ? `You have ${commitments
              .map((o) => `${o.name} at ${formatTime(o.start)}`)
              .slice(0, 4)
              .join(", ")} planned. `
          : ""
      }${names.length ? `Available activities include ${names.slice(0, 6).join(", ")}. Which would you like to schedule first?` : "What activity would you like to plan first?"}`,
      env.now,
    );
  }
  if (/^what am i supposed to do next$/i.test(text)) {
    const next = nextScheduledOccurrence(env.data, env.now);
    return reply(
      clean,
      next
        ? `${next.name} is next at ${formatTime(next.start)}.`
        : "There are no remaining activities scheduled today.",
    );
  }
  if (
    /^(?:do i have any|how much|show(?: me)?) free time(?: (?:this )?(?:evening|today))?$/i.test(
      text,
    )
  ) {
    const plan = getDailyPlan(env.data, localDate(env.now)),
      from = Math.max(
        env.now,
        /evening/i.test(text)
          ? dateAt(localDate(env.now), "17:00")
          : plan.start,
      );
    const gaps = plan.gaps
      .map((g) => ({ ...g, start: Math.max(g.start, from) }))
      .filter((g) => g.end > g.start);
    return reply(
      clean,
      gaps.length
        ? `Your unplanned gaps are ${gaps.map((g) => `${formatTime(g.start)} to ${g.end === plan.end ? "midnight" : formatTime(g.end)}`).join(", ")}.`
        : "There are no unplanned gaps in that part of your schedule.",
    );
  }
  const modification = text.match(
    /^(move|reschedule|cancel|skip|delete|mark)\s+(.+)$/i,
  );
  if (modification) {
    const operation: Operation = /move|reschedule/i.test(modification[1])
      ? "move"
      : modification[1].toLowerCase() === "mark"
        ? "complete"
        : "cancel";
    let rest = modification[2];
    const series = /\b(?:entire series|whole series|all occurrences)\b/i.test(
      rest,
    );
    rest = rest.replace(
      /\b(?:entire series|whole series|all occurrences)\b/gi,
      "",
    );
    const to = rest.match(new RegExp(`\\s+to\\s+(${clockToken})$`, "i"));
    if (to) rest = rest.replace(to[0], "");
    const dated = extractDate(rest, env.now);
    const name = dated.text
      .replace(
        /\b(?:as )?(?:completed|complete|done)\b|\b(?:session|activity)\b/gi,
        "",
      )
      .replace(/\s+/g, " ")
      .replace(/^(?:my|the)\s+/i, "")
      .trim();
    const matches = getDailyPlan(env.data, dated.date).occurrences.filter((o) =>
      matching(o.name, name),
    );
    if (!matches.length)
      return reply(
        clean,
        `I couldn't find ${name || "that activity"} on ${dated.date}. Include its name and date.`,
      );
    const time = to ? (parseClock(to[1]) ?? undefined) : undefined;
    if (matches.length > 1)
      return ask(
        clean,
        {
          step: "target",
          keys: matches.map((o) => o.key),
          operation,
          time,
          series,
          explicitDate: dated.explicit,
        },
        `Which activity: ${matches.map((o) => `${o.name} at ${formatTime(o.start)}`).join(" or ")}?`,
        env.now,
      );
    if (
      matches[0].repeat !== "none" &&
      !dated.explicit &&
      !series &&
      operation !== "complete"
    )
      return ask(
        clean,
        { step: "scope", target: matches[0], operation, time },
        "Only this occurrence, or the entire series?",
        env.now,
      );
    return targetChange(clean, matches[0], operation, time, series, env);
  }
  try {
    const request = parseScheduleRequest(text, env.now);
    return request ? advanceDraft(clean, request, env) : null;
  } catch (e) {
    return reply(clean, (e as Error).message);
  }
}

export function reminderQuestion(
  state: ConversationState,
  key: string,
  name: string,
  now: number,
  start?: number,
): ConversationResult {
  return ask(
    state,
    { step: "reminder", key },
    start !== undefined && start > now
      ? `${name} is scheduled at ${formatTime(start)}. Would you like to start then? Say yes, snooze, or dismiss.`
      : `${name} is scheduled. Would you like to start? Say yes, snooze, or dismiss.`,
    now,
  );
}
