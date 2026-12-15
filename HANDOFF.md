# Sobs Assistant — Assistant intelligence handoff

## Change

`src/lib/assistant-turn.ts` now prepares a single assistant turn for typed and spoken input. It calls the existing conversation resolver and returns its result together with the pending-question decision, accountability reset decision and whether a spoken follow-up should listen. `src/App.tsx` delegates those decisions to this module. The app still owns command execution, persistence, speech, reminders and UI state. No data schema or storage format changed.

## Interface

`prepareAssistantTurn(text, byVoice, state, data, preferences, now)` returns `{ result, resetCheckIn, preserveQuestion, nextConversation, listenForQuestion }`. The function is synchronous and does not write state or speak. Its caller must apply `nextConversation` before handling the result and perform the reset when `resetCheckIn` is true. The caller retains the existing `say` behavior, including clearing a pending question for unrelated replies.

`ConversationState`, `AppData` and `Preferences` remain the shared contracts. Changes to pending-question kinds, assistant command results or accountability policy require coordinated updates to this module and the App command executor. A00 recommends retaining one owner for App integration.

## Validation

On Node 24.24.0, `npm ci` installed the existing lockfile dependencies without changing package manifests. `npm test` passed all 185 tests. `npm run build` passed TypeScript and Vite compilation and generated the offline app shell. No browser or device microphone checks were performed.

## Coordination and blockers

On the inspected `main` branch, AGENTS.md and COLLABORATION.md were absent, and docs/audits/A00.md existed only on the earlier `audit/a00-architecture` branch. That audit informed this change. The local A01 work has not been pushed. The extraction covers assistant routing only. App still contains the command executor and speech/reminder effects, which should be separated only with corresponding behavior checks and coordinated ownership.

## A02 — Natural commands

Added `src/lib/casual-commands.ts` for bounded English and Hinglish control phrases, used by the conversation resolver and direct parser. `commands.ts` now accepts a small set of spoken Hindi numbers and durations, longer English fractions, and casual timer commands. A duration-first expression must parse as a duration before it can take precedence over a named activity. Compound control commands clarify, while validated sequential schedules keep their existing preview flow. No core timer or stored representation changed. Added variation, ambiguity and no-mutation cases in `tests/natural-commands.test.ts`.

## A03 — Conversational intelligence

Added references such as “stop that” and “go back to Python” using the existing finish-confirmation and paused-activity lookup. During an unaccounted-time confirmation, “actually I was reading” replaces the proposed description and requests confirmation again for the same interval. A stale question cannot execute. Existing voice recognition already detaches its listener after the first final transcript, preventing repeated callbacks from acting twice within a recognition session. Separate user commands may intentionally repeat a permitted action; global deduplication by text would change that behavior.

## A04 and A05 — Wake word

Enable **Listen for “Sobs”** in the dashboard and grant browser microphone permission. The setting is off on each page load. While the tab is visible, `useSpeech` requests continuous browser recognition. Saying “Sobs” plays “Yes, boss?” and opens an eight-second command window. With spoken responses off, the prompt appears on screen. A direct request such as “Sobs, start a 30-minute timer” skips the prompt. Both paths use the existing command callback and confirmations.

`wakeEnabled`, `toggleWake` and `micStatus` expose the foreground control and status. The existing `listening` flag covers active commands and replies so standby keeps the manual mic and check-ins available. Recognition pauses for playback and hidden tabs. A visible tab resumes standby if still enabled. Permission, device and network failures or repeated rapid disconnects turn it off. The browser may process audio online, including speech before the wake word. See `docs/audits/A04-wake-word.md` for the dedicated local detector evaluation.

## A06 — Voice accountability

Existing gap prompts, retrospective recording, confirmation, overlap checks, voice scheduling, reminders and daily review remain active. A gap description can now be corrected before saving. `confirmAccountabilityGap` still creates the record only after explicit confirmation and checks for existing coverage. The existing `TimeClassification` schema distinguishes intentional rest and wasted time in records, but voice gap reporting does not assign that classification. Adding voice classification would need a coordinated core data/write contract so that it does not infer a category from a phrase or falsely label a user.

## A07 — Integration

The local branch is `feature/assistant-intelligence`, based on `8233d04eb1a660cc0dfd91629ba948e96d5be33a`. Remote heads inspected during this work were `main` and `audit/a00-architecture`; no collaborator feature branch was available to review. No remote branch was merged, pushed or overwritten. Shared contracts remain `ConversationState`, `ConversationResult`, `AppData`, `Preferences` and the speech transcript callback. The main branch lacks AGENTS.md, PRODUCT_VISION.md, COLLABORATION.md and ROADMAP.md. Changes to assistant command unions or voice classification require integration coordination.

## A08 — Validation and limits

On Node 24.24.0, `npm test` passed 194/194 tests and `npm run build` passed TypeScript, Vite and offline shell generation. The speech and app tests use simulated browser events to cover both wake paths, timer creation and confirmation, duplicate results, delayed mic release, silence, interruptions, visibility changes and errors. The browser could not load the local preview. Visual layout, real microphone permissions, recognition accuracy, latency and battery use still need device testing. Hinglish support covers explicit phrases and a small spoken-number set.

## Open-ended tracking

Branch `feature/open-ended-tracking` starts at `b8dcb13`. Voice, wake-word and text commands use the same timer engine. “Track reading” starts immediately. “Switch to lunch” pauses reading. “Go back to reading” resumes its saved intervals. A named countdown still takes a duration. Adding time to an open session sets a countdown from now, while setting a total duration preserves time already tracked.

- Omit `durationMin` on a manual `startActivity` or `start` command to count up. Version 1 storage keeps existing countdowns unchanged. Only `mode: "elapsed"` permits `plannedMs: 0`. Scheduled sessions retain their fixed deadlines. Older builds cannot read new elapsed entries.
- For the UI redesign, use `timerReading(activity, now)`. Render `displayMs`, rounding down for elapsed and up for countdown. Elapsed sessions have null `remainingMs` and `progress`. Countdown progress is a fraction from 0 to 1. Keep the approved clock and accessible labels in `Dashboard.tsx` when reconciling UI changes.
- Running intervals include time while the browser is closed. Pauses are excluded. These remain estimates pending the existing actual-time report. Voluntary past logs such as “I rested for 20 minutes” require confirmation and reject overlap with live, saved or confirmed time. Explicit rest is never labeled wasted.
- `npm test` passed 205/205 tests. `npm run build` passed TypeScript, Vite and offline shell generation. Tests cover simulated wake events, IndexedDB remounts, mixed timers, interruptions, clock rollback, schedules, English and Hinglish examples, and retrospective confirmation. Real-device speech recognition remains unverified. Use explicit past ranges within a local day or a recent duration up to 24 hours.

## Multilingual speech output

Branch `feature/multilingual-speech` starts at `d31a5b4`. The UI keeps the original response. `speak(displayText, { spokenText, language, followUp })` accepts optional speech-only wording and an optional `en`, `hi` or `ur` hint. The existing Settings voice preview explicitly auditions the selected voice. Recognition and command parsing are unchanged.

`src/lib/tts/provider.ts` plans spoken text and coordinates one cancellable reply. To integrate another engine, pass a stable `TtsProvider` as the third argument to `useSpeech`. The browser implementation uses built-in synthesis. Keep microphone ownership in the hook, including during pauses between sentences. An interrupted reply must never start another segment or a follow-up.

The planner prefers a language-compatible saved voice, then ranks matching voices by locality and quality hints. Browser voices may use a network connection. Roman conversion covers common phrases and names. Unknown words retain their spelling. Shared Hindi and Urdu vocabulary can be ambiguous. If neither voice is listed, Roman input stays Roman. Native scripts keep their locale for browser fallback. Text stays available on playback failure.

`npm test` passed 215/215 tests and `npm run build` passed. Automated checks cover speech input, display text, changing voice lists, fallback, interruptions, delayed callbacks and wake coordination. No listening test was performed. Compare the check-in, a prayer reminder and a timer reply on target devices before judging pronunciation, pacing or naturalness.
