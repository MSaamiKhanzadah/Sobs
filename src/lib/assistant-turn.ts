import type { AppData, Preferences } from "../types";
import {
  expireConversation,
  resolveConversation,
  type ConversationState,
} from "./conversation";

// One decision for typed and spoken input. The caller owns all writes and speech.
export function prepareAssistantTurn(
  text: string,
  byVoice: boolean,
  state: ConversationState,
  data: AppData,
  preferences: Preferences,
  now: number,
) {
  const previous = expireConversation(state, now);
  const answeringCheckIn = previous.pending?.kind === "accountability";
  const result = resolveConversation(text, state, {
    data,
    now,
    preferences,
    assistantName: preferences.assistantName,
  });
  const resetCheckIn = Boolean(
    (result.command?.type === "accountability-resume" ||
      (preferences.proactiveEnabled &&
        (answeringCheckIn || data.accountability?.attempts))) &&
      (result.question || (result.command && result.command.type !== "clarify")),
  );
  const preserveQuestion = Boolean(
    previous.pending &&
      !answeringCheckIn &&
      (result.command?.type === "accountability-dnd" ||
        result.command?.type === "accountability-resume"),
  );

  return {
    result,
    resetCheckIn,
    preserveQuestion,
    nextConversation: preserveQuestion ? previous : result.state,
    listenForQuestion:
      byVoice ||
      !(answeringCheckIn ||
        result.state.pending?.kind === "accountability" ||
        result.state.pending?.kind === "retrospective"),
  };
}
