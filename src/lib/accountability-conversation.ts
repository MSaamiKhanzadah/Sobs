import type { Segment } from "../types";
import type { ConversationResult, ConversationState } from "./conversation";
import {
  parseCommand,
  parseDuration,
  parseTimerAdjustment,
} from "./commands.ts";
import { formatTime, localDate } from "./schedule.ts";

export type AccountabilityContext =
  | { stage: "check-in" | "dnd-duration" }
  | ({ stage: "gap-activity" } & Segment)
  | ({ stage: "gap-confirm"; name: string } & Segment);

export type AccountabilityCommand =
  | { type: "accountability-dnd"; minutes: number }
  | { type: "accountability-resume" }
  | { type: "accountability-decline"; gap?: Segment }
  | ({ type: "accountability-record"; name: string; manual?: true } & Segment);

export function resolveAccountability(
  text: string,
  previous: ConversationState,
  now: number,
  timeout: number,
): ConversationResult | null {
  const state = { ...previous, pending: null };
  const pending =
    previous.pending?.kind === "accountability" ? previous.pending : null;
  const context = pending?.context;
  const ask = (
    context: AccountabilityContext,
    question: string,
  ): ConversationResult => ({
    state: {
      ...state,
      pending: {
        kind: "accountability",
        context,
        question,
        expiresAt: now + timeout,
      },
    },
    command: null,
    question,
  });
  if (
    /^(?:resume reminders|turn (?:my )?reminders back on|(?:disable|turn off) (?:do not disturb|dnd))$/i.test(
      text,
    )
  )
    return { state, command: { type: "accountability-resume" } };
  const dnd = text.match(
    /^(?:(?:don't|do not) disturb me|stop reminding me|pause (?:proactive )?reminders|(?:enable|turn on) (?:do not disturb|dnd))(?: for (.+))?$/i,
  );
  if (dnd || context?.stage === "dnd-duration") {
    const minutes = parseDuration(
      dnd ? (dnd[1] ?? "") : text.replace(/^for\s+/i, ""),
    );
    if (minutes !== null)
      return { state, command: { type: "accountability-dnd", minutes } };
    if (dnd)
      return ask(
        { stage: "dnd-duration" },
        "How long should I pause proactive reminders?",
      );
  }
  if (!context) return null;
  const gap =
    "start" in context ? { start: context.start, end: context.end } : undefined;
  if (
    /^(?:no|nope|no thanks|cancel|skip(?: it)?|not now|later|dismiss|never mind|i (?:don't|do not) (?:know|remember)|(?:i'm )?not sure)$/i.test(
      text,
    )
  )
    return { state, command: { type: "accountability-decline", gap } };
  const yes =
    /^(?:yes|yes please|yeah|sure|ok(?:ay)?|confirm|record (?:it|that)|save it)$/i.test(
      text,
    );
  if (context.stage === "gap-confirm" && yes) {
    const { name, start, end } = context;
    return {
      state,
      command: { type: "accountability-record", name, start, end },
    };
  }
  if (context.stage === "gap-confirm") {
    const correction = text.match(/^(?:i meant|actually(?: i was)?|change (?:that|it) to)\s+(.+)$/i);
    if (correction) {
      const name = correction[1].trim();
      if (name.length > 0 && name.length <= 200 && /\p{L}/u.test(name) && !parseDuration(name))
        return ask(
          { ...context, name },
          `Should I record ${name} from ${formatTime(context.start)} to ${formatTime(context.end)} on ${localDate(context.start)}?`,
        );
    }
  }
  if (!gap) return null;
  // Recognizable commands still belong to the normal timer and scheduling conversation.
  if (
    parseCommand(text, new Date(now)).type !== "clarify" ||
    parseTimerAdjustment(text) ||
    /^(?:start|begin|resume|pause|finish|stop|continue|schedule|plan|move|cancel|remind|help me plan|add|set|give me|what|when|how|do i|every|i'm|i am|i will|i'll)\b/i.test(
      text,
    )
  )
    return null;
  if (context.stage === "gap-activity" && !yes) {
    const name = text
      .replace(/^(?:i was\s+(?:having\s+)?|i (?:had|did)\s+)/i, "")
      .trim();
    if (
      name.length > 0 &&
      name.length <= 200 &&
      /\p{L}/u.test(name) &&
      !parseDuration(name)
    ) {
      return ask(
        { stage: "gap-confirm", ...gap, name },
        `Should I record ${name} from ${formatTime(gap.start)} to ${formatTime(gap.end)} on ${localDate(gap.start)}?`,
      );
    }
  }
  return ask(context, pending!.question);
}
