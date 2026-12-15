import { recommend, type Task, type Intent } from "./adaptive-planning.ts";
import {
  planningIntent,
  planningText,
  routineCommand,
} from "./planning-language.ts";
import {
  days as DAYS,
  extractDate,
  scheduleLanguage,
} from "./schedule-language.ts";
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
  updateOverride,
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
  preferences?: import("../types").Preferences;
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
  remindBeforeMin?: number;
}
interface Planning {
  date: string;
  items: ScheduleItem[];
  fromTime?: string;
}
type Operation =
  | "move"
  | "cancel"
  | "complete"
  | { kind: "shift"; minutes: number }
  | { kind: "relocate"; date: string }
  | {
      kind: "edit";
      patch: { durationMin?: number; name?: string; remindBeforeMin?: number };
    };
export type ScheduleContext =
  | {
      step: "adaptive";
      task?: Task;
      needsTask?: boolean;
      preview?: { proposal: ScheduleProposal; snapshot: string; date: string };
    }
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
  | {
      step: "conflict";
      proposal: ScheduleProposal;
      conflict: PlanConflict;
      suggestion?: string;
    }
  | { step: "conflict-time"; proposal: ScheduleProposal; target: Occurrence }
  | { step: "reminder"; key: string };

const DAY_TOKEN =
  "(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)";
const yes =
  /^(?:ہاں|جی ہاں|yes|yeah|yep|sure|confirm|save|save it|save the plan|yes please|do it|okay|ok)$/i;
const no = /^(?:نہیں|no|nope|cancel|never mind|nevermind|no thanks)$/i;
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
  const startOnly =
    /\b(?:without (?:a )?duration|no duration|open[- ]ended|reminder only)\b/i;
  const point = startOnly.test(input);
  input = input.replace(startOnly, "").trim();
  const reminder = input.match(
    /(?:,?\s+(?:and )?remind me )(?:(.+?) (?:before|early)(?: and at (?:the )?start)?|at (?:the )?start)$/i,
  );
  const lead = reminder?.[1] ? parseDuration(reminder[1]) : 0;
  if (lead === null) throw new Error("How many minutes before the activity?");
  if (reminder) input = input.replace(reminder[0], "");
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
  text = " " + dated.text;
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
    text = text.replace(at[0], " ");
  }
  const duration = text.match(/\s+for\s+(.+)$/i);
  if (duration) {
    durationMin = parseDuration(duration[1]) ?? undefined;
    text = text.replace(duration[0], "");
  }
  const fixed = /\bfixed\b/i.test(text);
  const name = text
    .replace(/^\s*(?:a|an)\s+/i, "")
    .replace(/\b(?:fixed|flexible)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (
    /\b(?:at|from|to)\s+\d|\d{4}-\d{2}-\d{2}|\b(?:tomorrow|today)\b/i.test(name)
  )
    throw new Error("Please specify one date and start time per activity.");
  if (/\buntil\b/i.test(name))
    throw new Error("Use YYYY-MM-DD for an optional recurrence end date.");
  return {
    name,
    date: dated.date,
    startTime,
    endTime,
    durationMin: point ? 0 : durationMin,
    ...(reminder ? { remindBeforeMin: lead } : {}),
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
    ...(request.durationMin === 0 ? { startOnly: true } : {}),
    ...(request.remindBeforeMin !== undefined
      ? { remindBeforeMin: request.remindBeforeMin }
      : {}),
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
    const timing =
      item.durationMin === 0
        ? `at ${formatTime(start)} (start only)`
        : `from ${formatTime(start)} to ${formatTime(end)}`;
    const alert =
      item.remindBeforeMin === undefined
        ? ""
        : item.remindBeforeMin === 0
          ? ", remind at start"
          : `, remind ${item.remindBeforeMin} minutes before and at start`;
    return `${item.name}${item.priority ? " (" + item.priority + " priority)" : ""}${item.deadline ? " due by " + formatTime(item.deadline) : ""}${item.fixed ? " (fixed)" : ""} ${timing}${alert}${localDate(end) !== localDate(start) ? " next day" : ""} on ${localDate(start)}${item.repeat !== "none" ? `, repeating ${item.repeat === "custom" ? item.weekdays.map((d) => DAYS[d]).join(", ") : item.repeat}` : ""}${item.endDate ? ` until ${item.endDate}` : ""}`;
  };
  const nameFor = (key: string) =>
    onDay(data, key)?.name ??
    data.schedules.find((s) => key.startsWith(s.id + ":"))?.name ??
    proposal.actions
      .flatMap((a) => (a.kind === "add" ? [a.item] : []))
      .find((s) => key.startsWith(s.id + ":"))?.name ??
    "activity";
  return proposal.actions
    .map((action) => {
      if (action.kind === "add") return "Schedule " + describe(action.item);
      if (action.kind === "update-series")
        return "Update series " + describe(action.item);
      if (action.kind === "delete-series") {
        const item = data.schedules.find((s) => s.id === action.id);
        return `Delete the entire ${item?.name ?? "selected"} series`;
      }
      const { key, patch } = action;
      const label = `${nameFor(key)} on ${key.slice(-10)}`;
      if (patch.skipped) return "Skip " + label;
      if (patch.completed) return "Confirm actually completed " + label;
      if (patch.name) return `Rename ${label} to ${patch.name}`;
      if (patch.durationMin)
        return `Resize ${label} to ${patch.durationMin} minutes`;
      if (patch.remindBeforeMin !== undefined) {
        const timing = patch.remindBeforeMin
          ? `${patch.remindBeforeMin} minutes before and at start`
          : "at start";
        return `Set reminder for ${label} ${timing}`;
      }
      return `Move ${label} to ${formatTime(patch.startTime!)}`;
    })
    .join("; ");
}
function ready(
  state: ConversationState,
  proposal: ScheduleProposal,
  env: Environment,
): ConversationResult {
  try {
    const check = inspectProposal(env.data, proposal);
    for (const action of proposal.actions) {
      if (
        action.kind === "occurrence" &&
        action.patch.startTime &&
        timeOf(dateAt(action.key.slice(-10), action.patch.startTime)) !==
          action.patch.startTime
      )
        return reply(
          state,
          "That local time does not exist. Choose another time.",
        );
    }
    if (check.conflicts.length) {
      const conflict = check.conflicts[0],
        both = conflict.a.fixed && conflict.b.fixed;
      const target = conflict.target;
      const other = target.key === conflict.a.key ? conflict.b : conflict.a;
      const available = updateOverride(check.data, target.key, {
        skipped: true,
      });
      const earliest = Math.max(other.end, Math.ceil(env.now / 60000) * 60000);
      const gap = getDailyPlan(available, target.date).gaps.find(
        (g) =>
          g.end - Math.max(g.start, earliest) >= target.durationMin * 60000,
      );
      const suggestion =
        gap && !both
          ? ` ${target.name} could move to ${formatTime(Math.max(gap.start, earliest))}. Say “use that time” to preview.`
          : "";
      return ask(
        state,
        {
          step: "conflict",
          proposal,
          conflict,
          suggestion:
            suggestion && gap
              ? timeOf(Math.max(gap.start, earliest))
              : undefined,
        },
        both
          ? `${conflict.a.name} and ${conflict.b.name} are both fixed and overlap on ${conflict.a.date}. Say which activity to move or skip, or say keep both.`
          : `${conflict.a.name} overlaps ${conflict.b.name} on ${conflict.target.date}. ${conflict.a.fixed || conflict.b.fixed ? "The fixed commitment stays in place. " : ""}Would you like to skip ${conflict.target.name} for that day, move it, or keep both?${suggestion}`,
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
  if (!request.name || request.name.toLowerCase() === "schedule")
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
  if (request.durationMin === undefined)
    return ask(
      state,
      { step: "draft", request, field: "duration", planning },
      `For how long should ${request.name} last? You can also say “no duration”.`,
      env.now,
    );
  if (request.durationMin === 0 && request.endTime)
    return reply(state, "Choose a time range or a start-only reminder.");
  const start = dateAt(request.date, request.startTime);
  if (localDate(start) !== request.date || timeOf(start) !== request.startTime)
    return reply(
      state,
      "That local time does not exist. Please choose another time.",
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
  if (typeof operation === "object") {
    if (operation.kind === "edit") {
      if (series) {
        const original = env.data.schedules.find((s) => s.id === target.id)!;
        const item = { ...original, ...operation.patch };
        if (operation.patch.durationMin) {
          delete item.endTime;
          delete item.startOnly;
        }
        proposal.actions.push({ kind: "update-series", item });
      } else
        proposal.actions.push({
          kind: "occurrence",
          key: target.key,
          patch: operation.patch,
        });
      return ready(state, proposal, env);
    }
    const shifted =
      operation.kind === "shift"
        ? target.start + operation.minutes * 60000
        : dateAt(operation.date, time ?? target.startTime);
    if (dateAt(localDate(shifted), timeOf(shifted)) !== shifted)
      return reply(
        state,
        "That clock time occurs twice. Choose a different local time.",
      );
    const date = localDate(shifted);
    if (
      operation.kind === "relocate" &&
      (date !== operation.date ||
        timeOf(shifted) !== (time ?? target.startTime))
    )
      return reply(
        state,
        "That local time does not exist. Choose another time.",
      );
    if (date !== target.date) {
      if (series)
        return reply(
          state,
          "Specify a single occurrence to move across dates.",
        );
      if (
        target.completed ||
        env.data.activities.some((a) => a.scheduleKey === target.key)
      )
        return reply(
          state,
          "That occurrence has already been tracked or completed.",
        );
      const item = makeSchedule(
        {
          name: target.name,
          date,
          startTime: timeOf(shifted),
          durationMin: target.durationMin,
        },
        target.categoryId,
      );
      item.fixed = target.fixed;
      if (target.durationMin === 0) item.startOnly = true;
      if (target.remindBeforeMin !== undefined)
        item.remindBeforeMin = target.remindBeforeMin;
      proposal.actions.push(
        { kind: "occurrence", key: target.key, patch: { skipped: true } },
        { kind: "add", item },
      );
      return ready(state, proposal, env);
    }
    time = timeOf(shifted);
    operation = "move";
  }
  if (operation === "move") {
    if (time && timeOf(dateAt(target.date, time)) !== time)
      return reply(state, "That local time does not exist.");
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

// Each skipped or completed occurrence can push a weekly series out by one week.
function upcoming(env: Environment) {
  const today = localDate(env.now);
  return env.data.schedules
    .flatMap((item) => {
      const from = item.date > today ? item.date : today;
      const horizon =
        7 *
        (env.data.overrides.filter((o) => o.key.startsWith(item.id + ":"))
          .length +
          2);
      for (let i = 0; i < horizon; i++) {
        const date = shiftDate(from, i);
        if (item.endDate && date > item.endDate) break;
        const o = occurrencesForDate(
          { ...env.data, schedules: [item] },
          date,
        )[0];
        if (
          o &&
          !o.completed &&
          o.start >= env.now &&
          !env.data.activities.some((a) => a.scheduleKey === o.key)
        )
          return [o];
        if (item.repeat === "none") break;
      }
      return [];
    })
    .sort((a, b) => a.start - b.start);
}

function adaptiveTurn(
  text: string,
  state: ConversationState,
  env: Environment,
): ConversationResult | null {
  const pending =
    state.pending?.kind === "schedule" ? state.pending.context : undefined;
  const clean = { ...state, pending: null };
  let intent: Intent | undefined;
  if (pending?.step === "adaptive") {
    if (
      /^(?:no|reject|skip|cancel|nahi|nahin|rehne do|نہیں|رہنے دو|no thanks|nope)$/i.test(
        text,
      )
    )
      return reply(clean, "Okay, no schedule changes were saved.");
    if (
      pending.preview &&
      (yes.test(text) ||
        /^(?:haan|han|ji haan|theek hai|kar do|save karo|ہاں|جی ہاں)$/i.test(
          text,
        ))
    ) {
      const { proposal, snapshot, date } = pending.preview;
      if (
        date !== localDate(env.now) ||
        snapshot !== planningSnapshot(env) ||
        proposal.stamp !== scheduleStamp(env.data)
      )
        return reply(
          clean,
          "Your day or settings changed. Ask me for a fresh suggestion.",
        );
      return { state: clean, command: { type: "schedule-apply", proposal } };
    }
    if (pending.task) {
      const durationMin = parseDuration(
        planningText(text).replace(/^for /i, ""),
        true,
      );
      if (durationMin)
        intent = { kind: "task", task: { ...pending.task, durationMin } };
    }
  }
  const routine = routineCommand(text, env.now);
  if (routine) {
    const req = parseScheduleRequest(routine, env.now);
    if (!req || req.repeat === "none")
      return reply(
        clean,
        "Choose daily, weekly, weekdays, weekends or specific days like every Monday and Friday.",
      );
    return advanceDraft(clean, req, env);
  }
  intent ??= planningIntent(
    text,
    env.now,
    pending?.step === "adaptive" && pending.needsTask,
  );
  if (!intent) return null;
  const rec = recommend(intent, env);
  if (rec.needsTask || rec.needsDuration)
    return ask(
      clean,
      { step: "adaptive", needsTask: rec.needsTask, task: rec.needsDuration },
      rec.reason,
      env.now,
    );
  if (!rec.action) return reply(clean, rec.reason);
  const proposal = {
    stamp: scheduleStamp(env.data),
    actions: [rec.action],
    keep: [],
  };
  if (inspectProposal(env.data, proposal).conflicts.length)
    return reply(
      clean,
      "This would conflict with an existing commitment. Choose another time.",
    );
  const preview = {
    proposal,
    snapshot: planningSnapshot(env),
    date: localDate(env.now),
  };
  return ask(
    clean,
    { step: "adaptive", preview },
    rec.reason.trim() +
      " " +
      summary(proposal, env.data) +
      ". Should I save this change?",
    env.now,
  );
}
function planningSnapshot({ data, preferences }: Environment) {
  return JSON.stringify([
    preferences?.adaptiveEnabled,
    preferences?.planningStart,
    preferences?.planningEnd,
    data.activities,
    data.timeRecords,
    data.reminders,
    data.reviews,
    data.categoryMemory,
  ]);
}

/** Bounded scheduling conversations, dispatched before the timer conversation's generic yes/no handling. */
export function resolveScheduling(
  text: string,
  state: ConversationState,
  env: Environment,
): ConversationResult | null {
  try {
    return (
      adaptiveTurn(text, state, env) ??
      schedulingTurn(scheduleLanguage(text, env.now), state, env)
    );
  } catch (error) {
    return reply(state, (error as Error).message);
  }
}
function schedulingTurn(
  text: string,
  state: ConversationState,
  env: Environment,
): ConversationResult | null {
  const pending =
    state.pending?.kind === "schedule" ? state.pending.context : undefined;
  const clean: ConversationState = { ...state, pending: null };
  const recent = state.recentSchedule;
  const focus =
    pending?.step === "reminder"
      ? onDay(env.data, pending.key)
      : recent && env.now >= recent.at && env.now - recent.at < 120000
        ? onDay(env.data, recent.key)
        : undefined;
  if (pending) {
    // A reminder lead can be amended before the first save.
    const before = text.match(
      /^(?:and )?remind me (.+?) (?:before|early)(?: and at (?:the )?start)?$/i,
    );
    if (before && (pending.step === "confirm" || pending.step === "draft")) {
      const lead = parseDuration(before[1]);
      if (lead === null)
        return ask(
          clean,
          pending,
          "How many minutes before the activity?",
          env.now,
        );
      if (pending.step === "draft")
        return advanceDraft(
          clean,
          { ...pending.request, remindBeforeMin: lead },
          env,
          pending.planning,
        );
      const [only] = pending.proposal.actions;
      if (pending.proposal.actions.length === 1 && only.kind === "add")
        return ready(
          clean,
          {
            ...pending.proposal,
            actions: [
              { ...only, item: { ...only.item, remindBeforeMin: lead } },
            ],
          },
          env,
        );
    }
    if (/^(?:haan|han|ji haan|theek hai|kar do|save karo)$/i.test(text))
      text = "yes";
    if (/^(?:nahi|nahin|rehne do)$/i.test(text)) text = "no";
    if (
      pending.step === "draft" &&
      pending.field === "duration" &&
      /^(?:no duration|without duration|open[- ]ended|start only|reminder only|pata nahi)$/i.test(
        text,
      )
    )
      return advanceDraft(
        clean,
        { ...pending.request, durationMin: 0 },
        env,
        pending.planning,
      );
    const correction = text.match(
      /^(?:no,? )?(?:make it|change it to|i meant|move it to|actually,?) (.+)$/i,
    );
    if (
      correction &&
      (pending.step === "confirm" || pending.step === "draft")
    ) {
      const action =
        pending.step === "confirm" && pending.proposal.actions.length === 1
          ? pending.proposal.actions[0]
          : undefined;
      const base =
        pending.step === "draft"
          ? pending.request
          : action?.kind === "add"
            ? action.item
            : undefined;
      if (base) {
        const date = extractDate(correction[1], env.now);
        const time = parseClock(date.text.replace(/^at /i, ""));
        const duration = parseDuration(date.text.replace(/^for /i, ""));
        if (time || duration || (!date.text && date.explicit)) {
          const updated = {
            ...base,
            date: date.explicit ? date.date : base.date,
            startTime: time ?? base.startTime,
            durationMin: duration ?? base.durationMin,
            endTime: undefined,
          };
          return advanceDraft(
            clean,
            updated,
            env,
            pending.step === "draft" ? pending.planning : undefined,
          );
        }
      }
    }
  }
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
      if (
        onDay(env.data, pending.key)?.durationMin === 0 &&
        (yes.test(text) || /^start( it)?$/i.test(text))
      )
        return ask(
          clean,
          pending,
          "Say snooze or dismiss for this reminder.",
          env.now,
        );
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
      if (yes.test(text)) {
        const last = pending.proposal.actions.at(-1);
        const key =
          last?.kind === "add"
            ? firstOccurrenceForSeries(
                { ...env.data, schedules: [last.item], overrides: [] },
                last.item.id,
              )?.key
            : last?.kind === "occurrence"
              ? last.key
              : undefined;
        return {
          state: {
            ...clean,
            recentSchedule: key ? { key, at: env.now } : undefined,
          },
          command: { type: "schedule-apply", proposal: pending.proposal },
        };
      }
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
        const answer = extractDate(text, env.now);
        const time = parseClock(answer.text.replace(/^at\s+/i, ""));
        if (time)
          return advanceDraft(
            clean,
            {
              ...pending.request,
              date: answer.explicit ? answer.date : pending.request.date,
              startTime: time,
            },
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
      const dateChoice = extractDate(at?.[1] ?? text, env.now);
      const chosenTime = parseClock(at?.[2] ?? dateChoice.text);
      const name = !at && chosenTime ? "" : dateChoice.text;
      const matches = pending.keys
        .map((k) => onDay(env.data, k))
        .filter(
          (o): o is Occurrence =>
            !!o &&
            (!dateChoice.explicit || o.date === dateChoice.date) &&
            (!chosenTime || timeOf(o.start) === chosenTime) &&
            (!name || matching(o.name, name)),
        );
      if (
        matches.length === 1 &&
        matches[0].repeat !== "none" &&
        !pending.explicitDate &&
        !pending.series &&
        pending.operation !== "complete"
      )
        return ask(
          clean,
          {
            step: "scope",
            target: matches[0],
            operation: pending.operation,
            time: pending.time,
          },
          "Only this occurrence, or the entire series?",
          env.now,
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
      const answer = extractDate(text.replace(/^to /i, ""), env.now);
      const time = parseClock(answer.text.replace(/^at\s+/i, ""));
      if (
        pending.step === "move" &&
        answer.explicit &&
        (time || !answer.text)
      ) {
        return targetChange(
          clean,
          pending.target,
          { kind: "relocate", date: answer.date },
          time ?? undefined,
          pending.series,
          env,
        );
      }
      if (
        pending.step === "conflict-time" &&
        answer.explicit &&
        answer.date !== pending.target.date
      )
        return ask(
          clean,
          pending,
          "Choose a time on " +
            pending.target.date +
            " or cancel and reschedule separately.",
          env.now,
        );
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
      if (
        pending.suggestion &&
        /^(use that time|move it there|accept suggestion)$/i.test(text)
      )
        text = "move it to " + pending.suggestion;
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
  if (
    /^(?:today|tomorrow|day after tomorrow)(?:'s)? (?:schedule|plan)$/i.test(
      text,
    )
  )
    text = "show my schedule " + text.split(/(?:'s)? (?:schedule|plan)$/i)[0];
  const query = text.match(
    /^(?:show(?: me)? (?:my )?(?:schedule|plan)|what(?:'s| is) (?:on )?my (?:schedule|plan)|what do i have|what have i got planned|what am i doing)(?: for)? (.+)$/i,
  );
  if (
    query &&
    (!/^today$/i.test(query[1]) ||
      !/schedule/i.test(text) ||
      /^show my schedule today$/i.test(text))
  ) {
    const day = extractDate(query[1], env.now);
    if (day.explicit && !day.text) {
      const list = getDailyPlan(env.data, day.date).occurrences;
      return reply(
        clean,
        list.length
          ? `Planned for ${day.date}: ` +
              list
                .map(
                  (o) =>
                    o.name +
                    " at " +
                    formatTime(o.start) +
                    (o.completed ? " (completed)" : ""),
                )
                .join(", ")
          : "Nothing planned for " + day.date + ".",
      );
    }
  }
  if (
    /^(?:what(?:'s| is) (?:coming up|next on my schedule|next)|show (?:my )?upcoming activities|what do i have next)$/i.test(
      text,
    )
  ) {
    const next = upcoming(env)[0];
    return next
      ? reply(
          { ...clean, recentSchedule: { key: next.key, at: env.now } },
          `${next.name} is planned for ${next.date} at ${formatTime(next.start)}.`,
        )
      : reply(clean, "No upcoming activities.");
  }
  const late = text.match(/^(?:i'm|i am|im) (?:running )?(.+) late$/i);
  if (late && parseDuration(late[1])) {
    const next = nextScheduledOccurrence(env.data, env.now) ?? upcoming(env)[0];
    if (!next) return reply(clean, "Which activity is delayed?");
    return targetChange(
      clean,
      next,
      { kind: "shift", minutes: parseDuration(late[1])! },
      undefined,
      false,
      env,
    );
  }
  if (focus && /^make it /i.test(text) && !state.recentTimer)
    text = "change it to " + text.slice(8);
  const alert = text.match(
    /^remind me (?:about |for )?(?:(.+?) )?(?:(\w+ (?:minutes?|mins?|hours?|ghant[ae])) (?:before|early)(?: and at (?:the )?start)?|at (?:the )?start)$/i,
  );
  const modification = alert
    ? [text, "reminder", alert[1] ?? "it"]
    : text.match(
        /^(move|reschedule|cancel|skip|delete|mark|postpone|delay|push back|edit|change|rename)\s+(.+)$/i,
      );
  if (modification) {
    const verb = modification[1].toLowerCase();
    let operation: Operation =
      /^(move|reschedule|edit|change|postpone|delay|push back)$/.test(verb)
        ? "move"
        : verb === "mark"
          ? "complete"
          : "cancel";
    let rest = modification[2];
    if (
      /^(?:change|edit)$/i.test(verb) &&
      /^it to /i.test(rest) &&
      !focus &&
      parseDuration(rest.slice(6))
    )
      return null;
    if (alert) {
      const lead = alert[2] ? parseDuration(alert[2]) : 0;
      if (lead === null)
        return reply(clean, "How many minutes before the activity?");
      operation = { kind: "edit", patch: { remindBeforeMin: lead } };
    }
    let destination: string | undefined;
    if (
      ["postpone", "delay", "push back"].includes(verb) &&
      !/\bto\b/i.test(rest)
    ) {
      const amount = rest.match(
        /\s+(?:by |for )?((?:\d+|\w+) (?:minutes?|mins?|hours?|ghant[ae])|half an hour)(?: later)?$/i,
      );
      const minutes = amount && parseDuration(amount[1]);
      if (minutes && amount) {
        rest = rest.replace(amount[0], "");
        operation = { kind: "shift", minutes };
      } else if (/\bby\b/i.test(rest))
        return reply(clean, "Please specify the delay in minutes or hours.");
    }
    const edit = rest.match(/^(.+?) (?:to|for) (.+)$/i);
    if (
      edit &&
      /^(?:rename|edit|change|move|reschedule|postpone|delay|push back)$/.test(
        verb,
      )
    ) {
      rest = edit[1];
      const duration = parseDuration(edit[2]);
      if (verb === "rename")
        operation = { kind: "edit", patch: { name: edit[2] } };
      else if (duration && /^(edit|change)$/.test(verb))
        operation = { kind: "edit", patch: { durationMin: duration } };
      else {
        const dest = extractDate(edit[2], env.now);
        destination = parseClock(dest.text.replace(/^at /i, "")) ?? undefined;
        if (dest.text && !destination)
          return reply(
            clean,
            "Please specify a valid destination time with AM or PM.",
          );
        if (dest.explicit) operation = { kind: "relocate", date: dest.date };
      }
    } else if (verb === "rename")
      return reply(clean, "What should the new name be?");
    const series = /\b(?:entire series|whole series|all occurrences)\b/i.test(
      rest,
    );
    rest = rest.replace(
      /\b(?:entire series|whole series|all occurrences)\b/gi,
      "",
    );
    rest = rest.replace(/\s+from\s+/i, " ");
    const dated = extractDate(rest, env.now);
    const name = dated.text
      .replace(
        /\b(?:as )?(?:completed|complete|done)\b|\b(?:session|activity)\b/gi,
        "",
      )
      .replace(/\s+/g, " ")
      .replace(/^(?:my|the)\s+/i, "")
      .trim();

    const pronoun = /^(it|that|this|that one)$/i.test(name);
    if (pronoun && !focus)
      return reply(clean, "Which scheduled activity do you mean?");
    if (!name) return reply(clean, "Which activity do you mean?");
    let matches =
      pronoun && focus
        ? dated.explicit
          ? occurrencesForDate(env.data, dated.date).filter(
              (o) => o.id === focus.id,
            )
          : [focus]
        : getDailyPlan(env.data, dated.date).occurrences.filter((o) =>
            matching(o.name, name),
          );
    if (!matches.length && !dated.explicit && !pronoun) {
      matches = upcoming(env).filter((o) => matching(o.name, name));
    }
    const exact = matches.filter(
      (o) => o.name.toLowerCase() === name.toLowerCase(),
    );
    if (exact.length) matches = exact;
    if (!matches.length)
      return reply(
        clean,
        `I couldn't find ${name || "that activity"} on ${dated.date}. Include its name and date.`,
      );
    const time = destination;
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
        `Which activity: ${matches.map((o) => `${o.name} on ${o.date} at ${formatTime(o.start)}`).join(" or ")}?`,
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
  startOnly = false,
): ConversationResult {
  return ask(
    state,
    { step: "reminder", key },
    startOnly
      ? `${name} at ${formatTime(start!)}. Say snooze or dismiss.`
      : start !== undefined && start > now
        ? `${name} is scheduled at ${formatTime(start)}. Would you like to start then? Say yes, snooze, or dismiss.`
        : `${name} is scheduled. Would you like to start? Say yes, snooze, or dismiss.`,
    now,
  );
}
