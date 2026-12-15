import {
  AudioLines,
  CalendarDays,
  Check,
  CircleHelp,
  Clock3,
  Mic,
  Pause,
  Play,
  Plus,
  Send,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import type { Activity, AppData, Occurrence, Preferences } from "../types";
import { getConfirmedDay } from "../lib/tracking";
import { formatDuration } from "../lib/history";
import { remainingMs, timerReading } from "../lib/timer";
import { formatTime, localDate } from "../lib/schedule";

interface Props {
  data: AppData;
  preferences: Preferences;
  now: number;
  next?: Occurrence;
  speech: {
    supported: boolean;
    micStatus: string;
    wakeEnabled: boolean;
    toggleWake: () => void;
    listening: boolean;
    speaking: boolean;
    error: string | null;
    startListening: () => void;
    stopListening: () => void;
  };
  lastCommand: string;
  pendingQuestion?: string;
  onReviewGap?: () => void;
  confirming: boolean;
  confirmationLabel?: string;
  onCancelQuestion: () => void;
  onCommand: (text: string) => void;
  onNew: () => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onExtend: (id: string) => void;
  onFinish: (a: Activity) => void;
  onSchedule: () => void;
  onStart: (o: Occurrence) => void;
  onHelp: () => void;
}
export default function Dashboard(p: Props) {
  const [command, setCommand] = useState("");
  const active =
    p.data.activities.find((a) => a.status === "running") ??
    p.data.activities
      .slice()
      .reverse()
      .find((a) => a.status === "expired") ??
    p.data.activities
      .slice()
      .reverse()
      .find((a) => a.status === "paused");
  const paused = p.data.activities.filter(
    (a) =>
      (a.status === "paused" || a.status === "expired") && a.id !== active?.id,
  );
  const clock = active && timerReading(active, p.now);
  const elapsed = clock?.mode === "elapsed";
  const seconds = elapsed ? Math.floor(clock.displayMs / 1000) : Math.ceil((clock?.displayMs ?? 0) / 1000);
  const today = localDate(p.now);
  const coverage = getConfirmedDay(p.data, today, p.now);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (command.trim()) {
      p.onCommand(command);
      setCommand("");
    }
  };
  return (
    <div className="voice-home page-enter">
      <section aria-label="Voice assistant">
        <div className={`mic-area ${p.speech.listening ? "is-listening" : ""}`}>
          <div className="mic-orbit orbit-one" />
          <div className="mic-orbit orbit-two" />
          <button
            className="mic-button"
            aria-label={
              p.speech.listening ? "Stop listening" : "Start voice command"
            }
            onClick={
              p.speech.listening
                ? p.speech.stopListening
                : p.speech.startListening
            }
            disabled={!p.speech.supported && !p.speech.speaking}
          >
            {p.speech.listening ? <AudioLines size={32} /> : <Mic size={30} />}
          </button>
        </div>
        <div className="mic-caption" role="status">
          {p.speech.micStatus || (p.speech.supported
              ? "Tap to talk to " + p.preferences.assistantName
              : "Voice unavailable · Type a command")}
          </div>
          {p.speech.supported && (
            <div className="wake-control">
              <label>
                <input
                  type="checkbox"
                  role="switch"
                  checked={p.speech.wakeEnabled}
                  onChange={p.speech.toggleWake}
                  aria-describedby="wake-note"
                />
                Listen for “Sobs”
              </label>
              <small id="wake-note">
                While this tab is visible, your browser may send audio to its speech service.
              </small>
            </div>
          )}
        {p.lastCommand && (
          <p className="recognized-command" aria-label="Last command">
            You said: “{p.lastCommand}”
          </p>
        )}
        {p.pendingQuestion && (
          <div className="pending-question" role="status">
            <div>
              <strong>Waiting for your answer</strong>
              <button
                className="text-button"
                onClick={p.onCancelQuestion}
                aria-label="Cancel pending question"
              >
                Cancel
              </button>
            </div>
            <p>{p.pendingQuestion}</p>
            {p.onReviewGap && (
              <button className="text-button" onClick={p.onReviewGap}>
                Report earlier time
              </button>
            )}
            {p.confirming && (
              <div className="question-answers">
                <button
                  className="button secondary"
                  onClick={() => p.onCommand("yes")}
                >
                  {p.confirmationLabel ?? "Yes, finish"}
                </button>
                <button
                  className="button ghost"
                  onClick={() => p.onCommand("no")}
                >
                  Keep going
                </button>
              </div>
            )}
            <small>Answer by microphone or type below.</small>
          </div>
        )}
        <form className="command-form" onSubmit={submit}>
          <label className="sr-only" htmlFor="command">
            Type a command
          </label>
          <button
            type="button"
            aria-label="Command examples"
            title="Command examples"
            onClick={p.onHelp}
          >
            <CircleHelp size={19} />
          </button>
          <input
            id="command"
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder={`Ask ${p.preferences.assistantName}…`}
            maxLength={500}
          />
          <button aria-label="Send command" disabled={!command.trim()}>
            <Send size={18} />
          </button>
        </form>
        {p.speech.error && (
          <p role="alert" className="voice-error">
            {p.speech.error}
          </p>
        )}
      </section>
      {active && (
        <section className="current-session" aria-label="Activity timer">
          <div className="day-row">
            <div>
              <small>
                {active.status === "expired"
                  ? "Time’s up"
                  : active.status === "paused"
                    ? "Paused"
                    : "In progress"}
              </small>
              <h2 className="activity-title">{active.name}</h2>
            </div>
            <div
              className="countdown"
              role="timer"
              aria-label={`${Math.floor(seconds / 60)} minutes ${seconds % 60} seconds ${elapsed ? "elapsed" : "remaining"}`}
            >
              <span>
                {Math.floor(seconds / 60)
                  .toString()
                  .padStart(2, "0")}
                <span className="timer-colon">:</span>
                {(seconds % 60).toString().padStart(2, "0")}
              </span>
            </div>
          </div>
          <div className="timer-controls">
            <button
              className="button primary"
              onClick={() =>
                active.status === "running"
                  ? p.onPause(active.id)
                  : p.onResume(active.id)
              }
              disabled={active.status === "expired"}
            >
              {active.status === "running" ? (
                <Pause size={17} />
              ) : (
                <Play size={17} />
              )}{" "}
              {active.status === "running" ? "Pause" : "Resume"}
            </button>
            <button
              className="button secondary"
              onClick={() => p.onExtend(active.id)}
              disabled={active.scheduleKey !== undefined}
              title={
                active.scheduleKey !== undefined
                  ? "Scheduled deadlines stay fixed. Reschedule or start a separate manual timer."
                  : undefined
              }
            >
              <Plus size={17} /> 5 min
            </button>
            <button
              className="button secondary"
              onClick={() => p.onFinish(active)}
            >
              <Check size={17} /> Finish
            </button>
          </div>
          <p className="field-help">
            {elapsed ? "Open-ended · elapsed" : `${Math.round(active.plannedMs / 60000)} min`} ·{" "}
            {p.data.categories.find((c) => c.id === active.categoryId)?.name ??
              "Other"}
            {active.status === "paused" &&
              active.scheduledEndAt !== undefined &&
              " · Scheduled deadline stays fixed"}
          </p>
          {active?.resumeActivityId && active.scheduledEndAt !== undefined && (
            <p className="field-help text-center">
              Returns to{" "}
              {p.data.activities.find((a) => a.id === active.resumeActivityId)
                ?.name ?? "your previous activity"}{" "}
              at {formatTime(active.scheduledEndAt)} while the app can run.
              Actual time still needs your report.
            </p>
          )}
        </section>
      )}
      {p.next && (
        <div className="day-row">
          <button className="next-link" onClick={p.onSchedule}>
            <CalendarDays size={18} />
            <span>
              <small>
                Up next ·{" "}
                {localDate(p.next.start) !== today &&
                  new Date(p.next.start).toLocaleDateString() + " · "}
                {formatTime(p.next.start)}{p.next.durationMin ? ` · ${p.next.durationMin} min` : " · Start only"}
              </small>
              <strong>{p.next.name}</strong>
            </span>
          </button>
          {p.next.durationMin>0 && <button
            className="icon-button"
            aria-label={`Start ${p.next.name}`}
            onClick={() => p.onStart(p.next!)}
          >
            <Play size={18} />
          </button>}
        </div>
      )}
      <button className="day-row coverage" onClick={p.onSchedule}>
        <Clock3 size={18} /> Unaccounted today
        <strong>{formatDuration(coverage.untrackedMs)}</strong>
      </button>
      {paused.length > 0 && (
        <details className="day-breakdown">
          <summary>Saved for later ({paused.length})</summary>
          <div className="paused-list">
            {paused.map((a) => (
              <div className="paused-row" key={a.id}>
                <span
                  className="category-dot"
                  style={{
                    background: p.data.categories.find(
                      (c) => c.id === a.categoryId,
                    )?.color,
                  }}
                />
                <div>
                  <strong>{a.name}</strong>
                  <small>
                    {a.status === "expired"
                      ? "Session ended"
                      : a.mode === "elapsed" ? `${Math.floor(a.elapsedMs / 60000)} min elapsed`
                      : `${Math.ceil(remainingMs(a, p.now) / 60000)} min remaining`}
                  </small>
                </div>
                <button
                  className="icon-button"
                  aria-label={
                    a.status === "expired"
                      ? `Finish ${a.name}`
                      : `Resume ${a.name}`
                  }
                  onClick={() =>
                    a.status === "expired" ? p.onFinish(a) : p.onResume(a.id)
                  }
                >
                  <Play size={16} />
                </button>
              </div>
            ))}
          </div>
        </details>
      )}
      <button className="text-button manual-start" onClick={p.onNew}>
        <Plus size={16} /> New activity
      </button>
    </div>
  );
}
