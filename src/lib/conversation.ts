import { reviewRequest, type ReviewRequest } from "./review.ts";
import type { Activity, AppData } from "../types";
import { normalizeCasualCommand } from "./casual-commands.ts";
import { resolveRetrospective } from "./retrospective.ts";
import {
  resolveScheduling,
  type ScheduleContext,
} from "./schedule-conversation.ts";
import type { ScheduleProposal } from "./schedule-changes.ts";
import {
  resolveAccountability,
  type AccountabilityContext,
  type AccountabilityCommand,
} from "./accountability-conversation.ts";
import {
  parseActivityRequest,
  parseCommand,
  parseDuration,
  parseTimerAdjustment,
  type Command,
} from "./commands.ts";

export const CONVERSATION_TIMEOUT_MS = 2 * 60_000;

interface PendingBase {
  question: string;
  expiresAt: number;
}
export type PendingQuestion =
  | (PendingBase & { kind: "retrospective"; name: string; start?: number; end: number })
  | (PendingBase & { kind: "accountability"; context: AccountabilityContext })
  | (PendingBase & { kind: "schedule"; context: ScheduleContext })
  | (PendingBase & { kind: "duration"; name: string })
  | (PendingBase & { kind: "finish"; activityId: string })
  | (PendingBase & { kind: "resume-choice" | "finish-choice"; activityIds: string[] })
  | (PendingBase & { kind: "correction-duration"; activityId: string })
  | (PendingBase & {
      kind: "adjustment-duration";
      activityId: string;
      mode: "extend" | "set";
    })
  | (PendingBase & {
      kind: "adjustment-target";
      activityIds: string[];
      mode: "extend" | "set";
      duration: string;
    });

export interface ConversationState {
  recentSchedule?: { key: string; at: number };
  pending: PendingQuestion | null;
  recentTimer: { activityId: string; at: number } | null;
}
export type ConversationCommand =
  | Command
  | {type:"period-review"; request:ReviewRequest}
  | AccountabilityCommand
  | { type: "schedule-apply"; proposal: ScheduleProposal }
  | { type: "scheduled-start"; key: string }
  | { type: "scheduled-reminder"; key: string; dismiss: boolean }
  | { type: "correct-duration"; activityId: string; durationMin: number }
  | { type: "finish-confirmed"; activityId: string }
  | { type: "resume-id"; activityId: string }
  | { type: "extend-id"; activityId: string; minutes: number };

export interface ConversationResult {
  state: ConversationState;
  command: ConversationCommand | null;
  reply?: string;
  question?: string;
}
interface Environment {
  preferences?: import("../types").Preferences;
  data: AppData;
  now: number;
  assistantName: string;
}

/** Conversation context is deliberately in memory only; it must not survive a refresh. */
export function emptyConversation(): ConversationState {
  return { pending: null, recentTimer: null };
}

export function expireConversation(
  state: ConversationState,
  now = Date.now(),
): ConversationState {
  const pending =
    state.pending && now < state.pending.expiresAt ? state.pending : null;
  const recentTimer =
    state.recentTimer &&
    now >= state.recentTimer.at &&
    now - state.recentTimer.at <= CONVERSATION_TIMEOUT_MS
      ? state.recentTimer
      : null;
  return pending === state.pending && recentTimer === state.recentTimer
    ? state
    : { pending, recentTimer };
}

/** Call after a timer command succeeds, with the activity ID it actually affected. */
export function rememberTimer(
  state: ConversationState,
  activityId: string,
  now = Date.now(),
): ConversationState {
  return { ...state, pending: null, recentTimer: { activityId, at: now } };
}

function normalizeInput(input: string, assistantName: string): string {
  const escapedName = assistantName
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return input
    .trim()
    .replace(/[’‘]/g, "'")
    .replace(
      new RegExp(
        `^(?:(?:hey|okay|ok)\\s+)?(?:${escapedName || "Sobs"}|sobs|boss)(?:[,!:]\\s*|\\s+)`,
        "i",
      ),
      "",
    )
    .replace(/^please\s+/i, "")
    .replace(/\s+please$/i, "")
    .replace(/[.!?]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function currentActivity(data: AppData): Activity | undefined {
  const latest = data.activities.slice().reverse();
  return (
    latest.find((a) => a.status === "running") ??
    latest.find((a) => a.status === "expired") ??
    latest.find((a) => a.status === "paused")
  );
}
function pausedActivities(data: AppData): Activity[] {
  return data.activities
    .slice()
    .reverse()
    .filter((a) => a.status === "paused")
    .sort(
      (a, b) =>
        (b.segments.at(-1)?.end ?? b.startedAt) -
        (a.segments.at(-1)?.end ?? a.startedAt),
    );
}
function tokens(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(
      (w) => w && !["my", "the", "activity", "timer", "session"].includes(w),
    )
    .map((w) => (w.endsWith("ing") && w.length > 5 ? w.slice(0, -3) : w));
}
function matchingActivities(activities: Activity[], name: string): Activity[] {
  const exact = activities.filter((a) => a.name.toLowerCase() === name.toLowerCase());
  if (exact.length) return exact;
  const requested = tokens(name);
  return requested.length
    ? activities.filter((a) => {
        const words = tokens(a.name);
        return requested.every((word) => words.includes(word));
      })
    : [];
}
function ask(
  state: ConversationState,
  pending: PendingQuestion,
): ConversationResult {
  return {
    state: { ...state, pending },
    command: null,
    question: pending.question,
  };
}
function reply(state: ConversationState, text: string): ConversationResult {
  return { state, command: null, reply: text };
}

function trackNow(state: ConversationState, data: AppData, name: string): ConversationResult {
  const matches = data.activities.filter((a) =>
    (a.status === "running" || a.status === "paused") &&
    a.name.toLowerCase() === name.toLowerCase(),
  );
  if (matches.some((a) => a.status === "running")) return reply(state, "Already tracking that.");
  if (matches.length > 1)
    return reply(state, "Several sessions match. Pick one in Saved for later.");
  return {
    state,
    command: matches.length
      ? { type: "resume-id", activityId: matches[0].id }
      : { type: "start", name },
  };
}

function durationAnswer(
  text: string,
  allowUnitlessMinutes = false,
): number | null {
  return parseDuration(
    text.replace(/^(?:for|about|just)\s+/i, ""),
    allowUnitlessMinutes,
  );
}
function looksLikeDuration(text: string): boolean {
  return (
    /\b(?:minutes?|mins?|hours?|hrs?)\b/i.test(text) ||
    /^(?:\d+(?:\.\d+)?|half|one|two|three|four|five|ten|fifteen|twenty|thirty|forty|fifty|sixty)(?:\s+(?:five|ten|fifteen))?$/i.test(
      text,
    )
  );
}
function missingDurationName(text: string): string | null {
  const name = parseActivityRequest(text)?.name;
  return name && name.length <= 200 ? name : null;
}

function resolveAdjustment(
  state: ConversationState,
  adjustment: NonNullable<ReturnType<typeof parseTimerAdjustment>>,
  env: Environment,
  selected?: Activity,
): ConversationResult {
  const available = env.data.activities.filter((a) => a.status !== "finished");
  const target =
    selected ??
    available.find((a) => a.status === "running") ??
    (available.length === 1 ? available[0] : undefined);
  const expiresAt = env.now + CONVERSATION_TIMEOUT_MS;
  if (!target)
    return ask(state, {
      kind: "adjustment-target",
      mode: adjustment.mode,
      duration: adjustment.duration,
      activityIds: available.map((a) => a.id),
      expiresAt,
      question: available.length
        ? `Which activity would you like to ${adjustment.mode === "extend" ? "extend" : "change"}: ${available.map((a) => a.name).join(" or ")}?`
        : `What activity would you like to ${adjustment.mode === "extend" ? "extend" : "change"}? Start a timer first.`,
    });
  const minutes = parseDuration(adjustment.duration, true);
  if (minutes !== null)
    return {
      state,
      command:
        adjustment.mode === "extend"
          ? { type: "extend-id", activityId: target.id, minutes }
          : {
              type: "correct-duration",
              activityId: target.id,
              durationMin: minutes,
            },
    };
  return ask(state, {
    kind: "adjustment-duration",
    activityId: target.id,
    mode: adjustment.mode,
    expiresAt,
    question:
      adjustment.mode === "extend"
        ? "How many minutes should I add?"
        : "What total duration should the timer have, in minutes?",
  });
}

/** Interpret a single utterance. This produces intents; timer mutations remain in the existing timer module. */
export function resolveConversation(
  input: string,
  previous: ConversationState,
  env: Environment,
): ConversationResult {
  const active = expireConversation(previous, env.now);
  const state: ConversationState = { ...active, pending: null };
  let text = normalizeCasualCommand(normalizeInput(input, env.assistantName));
  const request=reviewRequest(text);
  if(request)return {state,command:{type:"period-review",request}};
  const report = resolveRetrospective(text, active, env.data, env.now, CONVERSATION_TIMEOUT_MS);
  if (report) return report;
  const accountability = resolveAccountability(
    text,
    active,
    env.now,
    CONVERSATION_TIMEOUT_MS,
  );
  if (accountability) return accountability;
  const scheduling = resolveScheduling(text, active, env);
  if (scheduling) return scheduling;
  if (
    active.pending?.kind === "accountability" &&
    active.pending.context.stage === "check-in" &&
    /^[a-z]+ing\b/i.test(text)
  ) {
    text = "I'm " + text;
  }
  const value = text.toLowerCase();
  const pending = active.pending;
  const expiresAt = env.now + CONVERSATION_TIMEOUT_MS;
  const yes =
    /^(?:yes|yeah|yep|sure|okay|ok|please do|do it|confirm|yes please|finish it|stop it)$/i.test(
      text,
    );
  const no =
    /^(?:no|nope|cancel|never mind|nevermind|not now|no thanks|keep going)$/i.test(
      text,
    );

  if (no && pending) return reply(state, "Okay, left unchanged.");
  if (
    pending?.kind === "duration" &&
    /^(?:i (?:do not|don't) know|(?:i'm |i am )?(?:not sure|unsure)|open[- ]ended|no timer|just (?:start|track)(?: it)?|pata nahi)$/i.test(
      text,
    )
  ) {
    return trackNow(state, env.data, pending.name);
  }
  if (pending?.kind === "finish" && yes) {
    const target = env.data.activities.find(
      (a) => a.id === pending.activityId && a.status !== "finished",
    );
    return target
      ? {
          state: { ...state, recentTimer: null },
          command: { type: "finish-confirmed", activityId: target.id },
        }
      : reply(
          state,
          "That activity has already ended or is no longer available.",
        );
  }
  if (yes && pending) {
    return ask(state, { ...pending, expiresAt });
  }
  if (yes || (no && !/^keep going$/i.test(text)))
    return reply(
      state,
      "There isn't a pending confirmation. What would you like to do?",
    );

  // A short duration answers only an explicit, fresh duration question.
  const answer = durationAnswer(
    text.replace(/^make it\s+/i, ""),
    pending?.kind === "correction-duration" ||
      pending?.kind === "adjustment-duration",
  );
  if (pending?.kind === "duration" && answer !== null) {
    return {
      state,
      command: { type: "start", name: pending.name, durationMin: answer },
    };
  }
  if (pending?.kind === "correction-duration" && answer !== null) {
    const target = env.data.activities.find(
      (a) => a.id === pending.activityId && a.status !== "finished",
    );
    return target
      ? {
          state,
          command: {
            type: "correct-duration",
            activityId: target.id,
            durationMin: answer,
          },
        }
      : reply(
          { ...state, recentTimer: null },
          "That timer is no longer available to change.",
        );
  }
  if (pending?.kind === "adjustment-duration" && answer !== null) {
    const target = env.data.activities.find(
      (a) => a.id === pending.activityId && a.status !== "finished",
    );
    return target
      ? resolveAdjustment(
          state,
          { mode: pending.mode, duration: `${answer} minutes` },
          env,
          target,
        )
      : reply(state, "That timer is no longer available to change.");
  }

  const correction = text.match(
    /^(?:no[, ]+)?(?:i meant|change it to|make it|i mean)(?:\s+(.+))?$/i,
  );
  if (correction) {
    const recent = state.recentTimer;
    const target =
      recent &&
      env.data.activities.find(
        (a) => a.id === recent.activityId && a.status !== "finished",
      );
    if (!target)
      return reply(
        { ...state, recentTimer: null },
        "There isn't a recent timer to correct. Start the activity first, then tell me its duration.",
      );
    const durationMin = correction[1]
      ? durationAnswer(correction[1], true)
      : null;
    if (durationMin !== null)
      return {
        state,
        command: {
          type: "correct-duration",
          activityId: target.id,
          durationMin,
        },
      };
    return ask(state, {
      kind: "correction-duration",
      activityId: target.id,
      question:
        "What total duration did you mean? Say a duration such as 15 minutes.",
      expiresAt,
    });
  }

  const adjustment = parseTimerAdjustment(text);
  if (adjustment) return resolveAdjustment(state, adjustment, env);

  const parsed = parseCommand(text, new Date(env.now));
  const running = env.data.activities.find((a) => a.status === "running");
  // A short choice like “practice” can also be a verb. Resolve it against the offered IDs first.
  let selectedFinish: Activity | undefined;
  if (pending && "activityIds" in pending &&
      (parsed.type === "clarify" ||
        (parsed.type === "start" && !parsed.durationMin && parsed.name === text))) {
    const available = env.data.activities.filter((a) =>
      pending.activityIds.includes(a.id) &&
      (pending.kind === "resume-choice" ? a.status === "paused" : a.status !== "finished"),
    );
    const matches = matchingActivities(available, text);
    if (matches.length > 1)
      return ask(state, {
        ...pending,
        question: `Which one, ${matches.map((a) => a.name).join(" or ")}?`,
        activityIds: matches.map((a) => a.id),
        expiresAt,
      });
    if (matches.length === 1) {
      if (pending.kind === "adjustment-target")
        return resolveAdjustment(state, pending, env, matches[0]);
      if (pending.kind === "resume-choice")
        return { state, command: { type: "resume-id", activityId: matches[0].id } };
      selectedFinish = matches[0];
    }
  }
  if (!selectedFinish && parsed.type === "start" && parsed.durationMin === undefined)
    return trackNow(state, env.data, parsed.name);
  if (parsed.type === "finish" || selectedFinish) {
    const name = parsed.type === "finish" ? parsed.name : undefined;
    const available = env.data.activities.filter((a) => a.status !== "finished");
    const matches = name ? matchingActivities(available, name) : [];
    if (name && !matches.length) return reply(state, "I can't find that activity.");
    if (matches.length > 1)
      return ask(state, {
        kind: "finish-choice",
        activityIds: matches.map((a) => a.id),
        question: `Which did you finish, ${matches.map((a) => a.name).join(" or ")}?`,
        expiresAt,
      });
    const target = selectedFinish ?? matches[0] ?? currentActivity(env.data);
    if (target?.mode === "elapsed" && target === running)
      return {
        state: { ...state, recentTimer: null },
        command: { type: "finish-confirmed", activityId: target.id },
      };
    return target
      ? ask(state, {
          kind: "finish",
          activityId: target.id,
          question: `Would you like to finish ${target.name}?`,
          expiresAt,
        })
      : reply(state, "There isn't an activity to finish.");
  }
  if (parsed.type === "resume") {
    if (running && (!parsed.name || running.name.toLowerCase() === parsed.name.toLowerCase()))
      return reply(state, "Already tracking that.");
    const available = pausedActivities(env.data);
    const previousActivity =
      !!parsed.name &&
      /^(?:(?:my|the) )?(?:previous|last|other)(?: activity| timer| session)?$/i.test(
        parsed.name,
      );
    const matches = previousActivity
      ? available.slice(0, 1)
      : parsed.name
        ? matchingActivities(available, parsed.name)
        : available;
    if (matches.length === 1)
      return {
        state,
        command: { type: "resume-id", activityId: matches[0].id },
      };
    if (matches.length > 1)
      return ask(state, {
        kind: "resume-choice",
        activityIds: matches.map((a) => a.id),
        question: `Which activity would you like to resume: ${matches.map((a) => a.name).join(" or ")}?`,
        expiresAt,
      });
    return reply(
      state,
      available.length
        ? "I couldn't find that paused activity. Say its name, such as “Resume Python”."
        : "There isn't a paused activity to resume.",
    );
  }
  if (
    /^(?:how much time (?:is )?(?:left|remaining)|how long (?:is left|do i have left)|time (?:left|remaining))$/.test(
      value,
    )
  ) {
    return { state, command: { type: "current" } };
  }
  if (parsed.type !== "clarify") return { state, command: parsed };

  const checkInName =
    pending?.kind === "accountability" &&
    pending.context.stage === "check-in" &&
    !/^(?:what|when|why|which|how|can|do|did|is|are|could|should|i was|i had|i did|i don't|i do not)\b/i.test(
      text,
    ) &&
    /^[\p{L}][\p{L}\p{N} '-]{0,99}$/u.test(text) &&
    !looksLikeDuration(text)
      ? text.replace(/^(?:i'm |i am )?(?:at |doing )/i, "")
      : null;
  const name = missingDurationName(text);
  if (!name && checkInName &&
      (/^(?:lunch|breakfast|dinner|rest|break|padhai|kaam|gym|school|college|office|work|homework|class|meeting|prayer|namaz)$/i.test(checkInName) ||
       env.data.activities.some((a) => a.name.toLowerCase() === checkInName.toLowerCase())))
    return trackNow(state, env.data, checkInName);
  if (name) {
    const description = name.replace(
      /^(studying|reading|watching|working|learning|writing|coding|practicing)\b/i,
      (word) =>
        ({
          studying: "study",
          reading: "read",
          watching: "watch",
          working: "work",
          learning: "learn",
          writing: "write",
          coding: "code",
          practicing: "practice",
        })[word.toLowerCase()]!,
    );
    return ask(state, {
      kind: "duration",
      name,
      question: `How long would you like to ${/^(?:study|learn|work|read|write|watch|exercise|practice|code|walk|meditate)\b/i.test(description) ? description : `do ${description}`}?`,
      expiresAt,
    });
  }
  if (
    (pending?.kind === "duration" ||
      pending?.kind === "correction-duration" ||
      pending?.kind === "adjustment-duration") &&
    looksLikeDuration(text)
  ) {
    return ask(state, {
      ...pending,
      question:
        "Please include minutes or hours, such as 30 minutes or half an hour.",
      expiresAt,
    });
  }
  // Unrelated utterances replace the previous context instead of silently consuming it later.
  return { state, command: parsed };
}
