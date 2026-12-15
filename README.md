# Sobs Assistant

A responsive, local-first personal time manager built with React, Vite, TypeScript, Tailwind CSS, and native browser speech APIs. No account, backend, paid API, external AI integration, analytics, or cloud database.

## Run locally

Install **Node.js 24 or newer**, then run from this directory:

```sh
npm install
npm run dev
```

Open the localhost URL printed by Vite (usually `http://127.0.0.1:5173`). On Windows PowerShell, use `npm.cmd` if the execution policy blocks `npm.ps1`.

Build and serve the production app:

```sh
npm run build
npm run preview
```

The production build generates a versioned service worker that precaches the complete app shell. After the first successful online visit and service worker installation, that same origin can load offline. The development server does not register the worker. Keep using the same hostname and port: browser storage belongs to the origin.

## Included functionality

- **Dashboard:** timestamp-based activity timer, pause/resume, add five minutes, finish, saved activities, next scheduled task, microphone and text commands.
- **Timers:** a new activity pauses the running one; paused and active sessions persist across reloads. Expired timers stop recording at their deadline. Separate timestamp intervals prevent double-counting. Ending a session does not automatically complete a scheduled task.
- **Voice:** English rule-based commands, clarification for ambiguous times, native speech recognition, selected speech voice/rate, and visible responses. No LLM is used. Add another language in `src/lib/commands.ts` without changing timer behavior.
- **Schedule:** daily timetable, week/date navigation, one-time/daily/weekday/custom-weekday recurrence, individual occurrence or entire-series edits, deletion, category selection, fixed commitments, and reviewed time moves. Conflicts offer move for that day, skip for that day, or explicitly keep both. Recurring series are never silently shifted.
- **Voice plans:** sequential activities open an editable preview and require confirmation. Edited drafts are validated again; overlapping preview rows must be adjusted. Conflicts with existing tasks require an explicit decision.
- **Reminders:** in-app Start, Snooze, and Dismiss; optional system notifications; configurable advance warning; persisted delivery state and five-minute repetition. A future start only switches activities after your approval. Shorter scheduled interruptions can return to the original scheduled activity.
- **Completion/rescheduling:** explicitly mark a scheduled task complete, continue, leave it pending, or choose a new time. Cross-date rescheduling skips only the original occurrence and creates a one-time replacement; the recurring series remains intact.
- **History:** separate planned, confirmed actual, unplanned, unconfirmed, paused, and untracked intervals; nonoverlapping confirmed totals; category breakdown; explicit reports and editable intervals. Original timer estimates and corrections remain available. Local-midnight and daylight-saving boundaries are respected.
- **Reviews:** factual on-demand summaries and optional reviews at a selected local time, covering scheduled completion, unfinished work, categories, and planned versus recorded time.
- **Settings:** assistant name, browser voices, rate, reminders, review time, light/dark/system theme, categories, JSON backup/import with structural and semantic validation, and confirmed data clearing.
- **Storage:** structured data in IndexedDB; simple preferences in localStorage. Writes are queued and atomic. Supported browsers use Web Locks to prevent two editable Sobs tabs from overwriting each other. Storage errors remain visible with save retry/export access.
- **Accessibility/responsiveness:** keyboard controls, native focus-contained dialogs, accessible names, reduced-motion support, desktop sidebar, and mobile bottom navigation.

The first run starts empty. There is no seeded history or fabricated activity data.

## Example commands

```text
Start studying Python for 30 minutes
I'm watching reels for 10 minutes
Set a timer for 15 minutes
Pause the timer
Resume Python
Give me 5 more minutes
I'm done studying
What am I doing?
What's next?
What is my schedule today?
Remind me to exercise at 6 PM
From 5 PM to 6 PM study Python, then take a 30-minute break, then work on my project for an hour
Plan my evening from 5 PM
How was my day?
```

Use AM/PM or a 24-hour time. For “from 5 to 6”, Sobs asks you to clarify. A reminder without a duration previews a 30-minute activity, which you can edit before saving. “Plan my evening” starts a guided scheduling conversation; describe named tasks with durations to prepare a preview.

## Conversational voice assistant (Phase 2)

The existing dashboard now supports short conversations without an LLM or additional packages:

- Say “Sobs, I'm going to study Python”, then answer “30 minutes”. The pending question stays beside the existing text input, and the last recognized command is visible.
- Simple start, pause, resume, and extension commands execute immediately. “Stop my current activity” asks for confirmation; answer “yes” or “no”, or use the compact confirmation buttons.
- Say “No, I meant 15 minutes”, “No, change it to 15 minutes”, or “Make it 15 minutes” after a recent start/resume/extension. This changes the session's intended total duration in place. Previously tracked time and activity IDs remain intact. If the corrected target has already passed, the timer expires while preserving all recorded time.
- After a spoken follow-up question finishes, recognition starts once and listens for about eight seconds. Silence, errors, or browser restrictions stop that attempt; they never create a background listening loop. Manual microphone sessions are also bounded. The visible question can still be answered later by text or another microphone tap.
- Tap the microphone to interrupt speech and issue a command. **Stop speaking** immediately cancels speech and queued automatic listening while keeping the question available.
- Pending questions and correction context expire after two minutes. Unrelated speech, replacing announcements, navigation, data replacement, and refresh clear pending context as appropriate. Conversation context is deliberately not stored in IndexedDB or localStorage.
- “Continue my previous activity” resumes the most recently paused activity. If several paused activities match, Sobs asks which one.

The existing Settings controls continue to persist the assistant name, selected browser voice, speech rate, and voice-response preference. No scheduling or history features were added as part of Phase 2.

Speech recognition and synthesis are serialized, native result callbacks are deduplicated, and stale callbacks are ignored after interruption. Tests use mocked native speech APIs to verify follow-up timing, timeout, interruption, permissions, unsupported browsers, and actual React app integration. Actual microphone/audio behavior still needs a supported browser and its permissions; some browsers block automatic microphone reactivation, in which case tap the microphone or type.

## Full Phase 3 scheduling

- The existing Schedule supports one-time, daily, weekday, weekend, weekly, and selected-weekday activities, with an optional inclusive end date. Edit/delete can target one occurrence or the whole series. Fixed/flexible labels, chronological gaps, daily coverage, and overnight carryover remain in the same view.
- New clock-range records retain an optional `endTime` so a repeated 10 PM–6 AM sleep block still ends at 6 AM across daylight-saving changes. `endDate` and `endTime` are additive optional fields under the existing version-1 IndexedDB format. Old records retain their elapsed-duration interpretation; storage keys and actual timer records are preserved.
- Conflicts preserve the fixed commitment by proposing a move/skip of the flexible activity. Two fixed commitments require an explicit choice. Moves are rechecked. Occurrence changes affect only named dates; representative conflicts are reviewed for recurring patterns and later exceptions, with an explicit warning that future overlaps can remain. Edit the whole series to change its repeating time.
- Spoken scheduling supports questions for a missing activity, time, or duration, followed by a named summary and a required spoken/button confirmation. No draft writes occur before confirmation. Pending proposals use a schedule fingerprint: changes made while a proposal is awaiting approval require a fresh review, while current timer history is preserved.
- Guided day/evening planning offers only names from existing scheduled or tracked activities. Users may supply their own new activity names. It collects a preview and asks for one confirmation before saving the batch. There is no invented goal list, automatic schedule generation, or new goals database.
- Missed activities stay pending. Start late, reschedule, skip an occurrence, or explicitly confirm actual completion. Marking completion never creates tracked time. Reminder Start/Snooze/Dismiss actions also accept voice responses, and a reminder does not interrupt an in-progress planning conversation.

Examples:

```text
Schedule Python tomorrow
Every weekday, study Arabic at 8 PM
Schedule Python practice every Monday to Friday from 5 to 6 PM
Schedule fixed Doctor tomorrow at 5 PM for 30 minutes
Schedule Reading every weekend from 9 PM to 10 PM until 2026-12-31
Move today's Python session to 7 PM
Cancel tomorrow's reading session
Mark today's reading done
Plan my evening
Help me plan my day
What am I supposed to do next?
Do I have any free time this evening?
```

For a guided plan, name each activity and answer its time/duration questions, then say **finish planning** and **yes**. For a recurring modification without an explicit date, say **only this occurrence** or **entire series** when asked. Use AM/PM or 24-hour times; conversational dates support today, tomorrow, and `YYYY-MM-DD`. Unsupported repetition intervals require clarification. Existing multi-clause “From … then …” previews retain their editable confirmation dialog.

Draft conversations expire after two minutes and reset on refresh; saved schedules persist. Manual timer durations remain limited to 24 hours; scheduled occurrences and day coverage account for 23/25-hour DST dates. Speech and reminders still require an open, runnable page; microphone/audio and mobile visual checks require manual browser validation.

## Phase 4: confirmed daily time

Plans, timer estimates, and confirmed actual intervals are separate. Starting, expiring, finishing, or marking a scheduled task complete never silently confirms actual work. Existing timer history and manual estimate corrections remain available without being promoted to confirmed time.

- After a timer pauses, is interrupted, or ends, **Report actual time** asks how much was actually done and what happened outside the plan. **Not now** defers the prompt for this session; the report remains available in History and after reopening. A report can confirm zero minutes.
- Reports accept additional named activities with exact local start/end intervals. A partial primary report uses the earliest available timer intervals, excluding existing confirmed time and newly reported outside-plan intervals. Exact times can be edited in History afterward.
- **History → Log actual activity** supports work without a timer, optional links to a plan, duration/start/end editing, category selection, and deletion. New or edited records take precedence over overlapping earlier records. The daily timeline uses nonoverlapping fragments, so every instant counts once. Earlier claims remain available: moving or deleting a later overlapping record can restore them.
- Daily records show the planned schedule, confirmed planned/unplanned work, timer estimates awaiting confirmation, untracked intervals, and paused/interrupted periods. Pauses are informational and may contain another activity; they are not added again to totals. Future time is not labelled untracked. Daily reviews use confirmed totals.
- An approved shorter scheduled interruption remembers the running scheduled activity it paused. At its deadline it resumes that activity only if the original deadline is still in the future and the plan remains valid. College 9–1 with Rest 11–11:30 returns to College at 11:30. Explicit manual pause, finish, resume, or a new independent activity cancels stale automatic returns. Nested shorter interruptions are supported.
- Suspension may delay transitions: estimates resume only when the app runs again, without filling missed intervals. Closed pages cannot guarantee reminders or transitions. Manual reporting can account for what actually happened during those gaps.

Storage adds optional `timeRecords`, `activityReports`, and `resumeActivityId` fields under the existing version-1 keys. Imports validate intervals, categories, report boundaries, and return relationships. Timer evidence and planned schedules are retained. No dependencies, backend, scoring, waste classification, or proactive untracked-time questioning were added.

## Proactive accountability (Phase 5)

While the page is visible and idle, Sobs checks in after five minutes by default. The default limit is three prompts per idle period. Settings lets you change the interval and limit, choose unlimited reminders, mute spoken check-ins, or pause them with Do Not Disturb. You can also say “Stop reminding me for 30 minutes” or “Resume reminders.” Scheduled reminders keep their own settings.

Answer a check-in with an activity and duration, or choose **Report earlier time**. Unanswered check-ins can also lead to a question about a recent gap. Sobs looks at today and yesterday in local time, excludes recorded timer intervals and confirmed work, and asks about up to one hour at a time. Type your answer or tap the microphone. Confirm the displayed interval to add it to History, or decline to leave it unaccounted for. History lets you edit the entry and optionally classify it separately from its activity category.

## Build and test

Daily scheduling includes date/start/end inputs, fixed or flexible labels, a midnight-to-midnight overview, all unplanned gaps, and scheduled/unscheduled totals. Overnight activities appear on both affected dates. Overlapping plans count only once toward occupied time. An end time at or before its start means the next day; equal times represent a full day, with a maximum of 24 elapsed hours per activity.

Schedules remain separate from tracked timer history and use the existing IndexedDB format. Scheduled Play captures an absolute `scheduledEndAt`: remaining time is the deadline minus the current timestamp, including while tracking is paused. A 9 AM–1 PM activity started at 10:20 AM has 160 minutes left and zero recorded time at that moment. Tracking stops at 1 PM; unstarted time and pauses are never recorded as work. Start reuses an occurrence's existing record after refresh, and expiration does not mark the task complete. Scheduled deadlines cannot be extended with duration controls; explicitly start a separate manual timer or reschedule instead. Manual timers keep their duration, pause, extension, and correction behavior.

The optional deadline uses the existing version-1 storage keys and survives export/import, schedule deletion, and reload. Legacy unfinished records acquire their deadline when a matching occurrence is still available; already recorded intervals and finished history stay unchanged. An active timer keeps its captured deadline if the plan is subsequently edited. Reminders default to the start time, honor existing advance-warning preferences, and offer Start, five-minute Snooze, and Dismiss while the website is open. No background delivery is promised.

Phase 2.1 adds context-aware English intent parsing. Examples include “Add 5 more”, “Give me another ten”, “Five more minutes”, “Extend it by 15”, “Pause it”, “Hold on”, “Carry on”, “Study Python for half an hour”, and “Start a 20-minute reading session”. Quarter-hour and one-and-a-half-hour expressions are supported.

Omitted units mean minutes only when an unambiguous timer or fresh adjustment question provides context. Without a timer, Sobs asks what to extend; with multiple possible targets, it asks which activity. “Add more time” asks how many minutes, and “No, I meant 15” corrects a recent timer in place. “Set timer to five minutes” replaces the intended total duration rather than adding five minutes. Timer actions, tracking, speech handling, and the dashboard are reused.

Understanding remains rule-based and English-only. Unclear durations, unsupported phrases, and compound timer commands require clarification; start a command with “Start” for activity names outside the supported imperative verbs.

```sh
npm test
npm run build
```

Tests use Node's built-in runner. DOM integration tests bundle the actual React application and run with jsdom and fake-indexeddb; these tools are development dependencies only. Automated coverage includes:

- Python 30 minutes → 10 elapsed → reels 5 → Python paused with 20 left → finish reels → resume and restore after reload.
- Expiration, repeated reconciliation, multiple pauses, clock rollback, and manual corrections.
- Recurrence, occurrence exceptions, future-series conflicts, explicit move/skip/keep choices, cross-midnight overlap, and DST boundaries.
- Schedule preview parsing, confirmation, invalid/ambiguous input, dates, durations, and edited internal overlap.
- Due/advance reminders, user-approved switching, scheduled returns, repetition, reload deduplication, snooze, and dismissal.
- JSON roundtrips, invalid backups, category references, live/paused timer records, and queued IndexedDB persistence.
- Rendered app text commands, settings, history correction, and daily review.

The development environment could not provide browser access: its browser host was unavailable and native Chrome computer-use access was not approved. Desktop/mobile visual layout, actual microphone recognition, audible output, native system notification delivery, and real-browser offline navigation require manual verification. DOM integration tests are not a substitute for those browser checks.

Advance reminder confirmation now means **start at the scheduled time**, with a visible confirmation that can be cancelled or snoozed. It persists across reloads without creating tracked work early. The existing clock publishes timer transitions and the display timestamp together; focus, visibility return, and page restoration refresh the same snapshot. Schedule status and the dashboard use that snapshot, and started sessions no longer appear as upcoming.

If an approved start is delayed by suspension, actual tracking begins when the app runs again, retaining the original end deadline. A completely elapsed occurrence stays unfinished and does not start. If multiple approved overlaps were missed, only the latest still-current activity starts; no intervening work is invented. Editing an approved occurrence's times, skipping it, deleting it, or marking it complete cancels its pending start. No schedule times are silently changed.

Regression coverage includes late deadline starts, pause/resume and reload, recurring overnight deadlines, persisted advance confirmations, live College-to-Rest switching through mocked voice input, cancellation, and simulated focus/visibility/pageshow return. These are automated DOM and storage checks, not native browser/audio verification.

## Browser and data limitations

- Recognition support varies. Browser-native recognition may send audio to the browser vendor's service and may need internet. Sobs itself makes no speech API requests. Use text commands for reliable offline input. On-device speech availability and voice quality depend on the browser/OS.
- Speech and reminders require the page to be open and able to run. Background tabs may be throttled. Closed pages, suspended browsers, and locked devices cannot reliably deliver reminders. Timer elapsed calculations remain timestamp-based when the page resumes.
- Notifications are optional, permission-dependent, and supplemented by in-app prompts. A user gesture may be needed to enable speech playback.
- Local data is specific to this browser profile and origin. Clearing site data, private browsing restrictions, eviction, or device loss can remove it. Export backups to move or preserve data. Import replaces current data only after validation and confirmation.
- Only one editable tab is supported where Web Locks are available. Close the first tab and retry to switch. On older browsers without Web Locks, use a single tab.
- Day/time calculations use the device's local timezone. Large manual clock/timezone changes can affect wall-clock schedules. Timer interval settlement guards against negative or overlapping intervals after a backward clock change.
- Activity records reflect user-started timers and corrections. Sobs does not monitor actual app usage or screen time. Scheduled reviews run the next time the active page checks after the selected time; they are not background alarms.

## Project structure

```text
src/App.tsx                 Application orchestration and confirmation flows
src/types.ts               Shared data model
src/components/            Dashboard, Schedule, History, Settings, dialogs
src/hooks/useSpeech.ts     Browser recognition and synthesis
src/lib/timer.ts           Immutable timestamp timer operations
src/lib/storage.ts         IndexedDB, preferences, backup validation
src/lib/schedule.ts        Recurrence, conflicts, occurrence changes
src/lib/reminders.ts       Due checks and persisted reminder delivery
src/lib/commands.ts        Modular English command parser
src/lib/history.ts         Local-day totals and corrected records
scripts/generate-sw.mjs    Versioned production offline manifest
tests/                     Unit, persistence, and application DOM tests
```
#   S o b s  
 