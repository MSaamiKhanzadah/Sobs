import {
  ArrowDownLeft,
  ArrowRight,
  AudioLines,
  CalendarDays,
  Check,
  CircleHelp,
  Clock3,
  Headphones,
  Mic,
  Pause,
  Play,
  Plus,
  Send,
  Sparkles,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import type { Activity, AppData, Occurrence, Preferences } from "../types";
import { remainingMs, elapsedMs } from "../lib/timer";
import { formatTime } from "../lib/schedule";

interface Props {
  data: AppData;
  preferences: Preferences;
  now: number;
  next?: Occurrence;
  speech: {
    supported: boolean;
    wakeEnabled: boolean;
    toggleWake: () => void;
    micStatus: string;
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
  const remain = active ? remainingMs(active, p.now) : 25 * 60000;
  const seconds = Math.ceil(Math.max(0, remain) / 1000);
  const progress = active
    ? Math.max(
        0,
        Math.min(
          100,
          ((active.scheduledEndAt !== undefined
            ? active.plannedMs - remain
            : elapsedMs(active, p.now)) /
            active.plannedMs) *
            100,
        ),
      )
    : 0;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (command.trim()) {
      p.onCommand(command);
      setCommand("");
    }
  };
  return (
    <div className="dashboard page-enter">
      <div className="page-header dashboard-heading">
        <div>
          <div className="eyebrow">
            <span className="tiny-spark">✳</span> A LITTLE INTENTION GOES A LONG
            WAY
          </div>
          <h1>
            Make time for what matters<span className="green">.</span>
          </h1>
          <p>
            One thing at a time. {p.preferences.assistantName} has your back.
          </p>
        </div>
        <button className="button secondary" onClick={p.onNew}>
          <Plus size={17} /> New activity
        </button>
      </div>
      <div className="focus-grid">
        <section className="surface timer-card" aria-label="Activity timer">
          <div className="card-topline">
            <span
              className={`status-label ${active?.status === "expired" ? "expired-label" : ""}`}
            >
              <span className="status-dot" />
              {active?.status === "running"
                ? "IN THE MOMENT"
                : active?.status === "paused"
                  ? "TAKE YOUR TIME"
                  : active?.status === "expired"
                    ? "TIME'S UP"
                    : "READY WHEN YOU ARE"}
            </span>
            <Headphones size={20} className="muted" />
          </div>
          <h2 className="activity-title">
            {active?.name ?? "A fresh moment to focus"}
          </h2>
          <p className="timer-description">
            {active
              ? active.status === "expired"
                ? "Your session has ended. What would you like to do next?"
                : active.status === "paused"
                  ? active.scheduledEndAt !== undefined
                    ? "Tracking is paused. The scheduled deadline stays fixed."
                    : "Your progress is saved. Pick up when you’re ready."
                  : "A little less distraction. A little more intention."
              : "Choose one thing. Give it a little of your time."}
          </p>
          <div className="timer-visual">
            <svg
              className="timer-ring"
              viewBox="0 0 260 260"
              aria-hidden="true"
            >
              <circle className="ring-track" cx="130" cy="130" r="117" />
              <circle
                className="ring-progress"
                cx="130"
                cy="130"
                r="117"
                strokeDasharray={735.13}
                strokeDashoffset={735.13 * (1 - progress / 100)}
              />
              <circle className="ring-dot" cx="130" cy="13" r="5" />
            </svg>
            <div
              className="timer-digits"
              role="timer"
              aria-label={`${Math.floor(seconds / 60)} minutes ${seconds % 60} seconds remaining`}
            >
              <span>
                {Math.floor(seconds / 60)
                  .toString()
                  .padStart(2, "0")}
                <span className="timer-colon">:</span>
                {(seconds % 60).toString().padStart(2, "0")}
              </span>
              <small>{active ? "REMAINING" : "YOUR FIRST 25 MINUTES"}</small>
            </div>
          </div>
          <div className="timer-controls">
            {active ? (
              <>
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
              </>
            ) : (
              <button className="button primary start-focus" onClick={p.onNew}>
                <Play size={17} fill="currentColor" /> Start an activity
              </button>
            )}
          </div>
          <div className="timer-footnote">
            <span className="mini-line" />
            {active
              ? `${Math.round(active.plannedMs / 60000)} minute session · ${p.data.categories.find((c) => c.id === active.categoryId)?.name ?? "Other"}`
              : "Your time, thoughtfully spent."}
          </div>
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
        <section className="assistant-card" aria-label="Voice assistant">
          <div className="card-topline">
            <span className="status-label">
              <Sparkles size={14} /> MEET YOUR EVERYDAY ASSISTANT
            </span>
            <button
              className="icon-button"
              aria-label="Command examples"
              onClick={p.onHelp}
            >
              <CircleHelp size={19} />
            </button>
          </div>
          <h2>
            You say it.
            <br />
            We’ll make time.
          </h2>
          <p>
            Start a timer, plan your day, or find out
            <br className="desktop-break" /> what’s next. Just ask{" "}
            {p.preferences.assistantName}.
          </p>
          <div
            className={`mic-area ${p.speech.listening ? "is-listening" : ""}`}
          >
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
              {p.speech.listening ? (
                <AudioLines size={32} />
              ) : (
                <Mic size={30} />
              )}
            </button>
          </div>
          <div className="mic-caption" role="status">
            {p.speech.micStatus || (p.speech.supported
              ? "Tap to talk to " + p.preferences.assistantName
              : "Your keyboard works here, too.")}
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
            <input
              id="command"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="Or type a command…"
              maxLength={500}
            />
            <button aria-label="Send command" disabled={!command.trim()}>
              <Send size={18} />
            </button>
          </form>
          <div className="try-command">
            <ArrowDownLeft size={14} />
            <button
              onClick={() => setCommand("Start studying Python for 30 minutes")}
            >
              Try “Study Python for 30 minutes”
            </button>
          </div>
          {p.speech.error && (
            <p role="alert" className="voice-error">
              {p.speech.error}
            </p>
          )}
        </section>
      </div>
      <div className="dashboard-bottom">
        <section className="surface next-card">
          <div className="section-title">
            <div className="section-label">
              <CalendarDays size={17} />
              <h2>On the horizon</h2>
            </div>
            <button className="text-button" onClick={p.onSchedule}>
              Your schedule <ArrowRight size={15} />
            </button>
          </div>
          {p.next ? (
            <div className="next-activity">
              <div className="next-time">
                {formatTime(p.next.start)}
                <small>{p.next.durationMin} MINUTES</small>
              </div>
              <div className="next-details">
                <h3>{p.next.name}</h3>
                <p>
                  {p.next.start <= p.now
                    ? "Ready whenever you are."
                    : "A little structure for the rest of your day."}
                </p>
              </div>
              <button
                className="icon-button round-button"
                aria-label={`Start ${p.next.name}`}
                onClick={() => p.onStart(p.next!)}
              >
                <Play size={17} />
              </button>
            </div>
          ) : (
            <div className="next-empty">
              <div className="soft-icon">
                <CalendarDays size={23} />
              </div>
              <div>
                <h3>A little room for what’s next.</h3>
                <p>Add an activity and give your day some shape.</p>
                <button className="text-button" onClick={p.onSchedule}>
                  Plan your day <ArrowRight size={14} />
                </button>
              </div>
            </div>
          )}
        </section>
        <section className="surface paused-card">
          <div className="section-title">
            <div className="section-label">
              <Pause size={16} />
              <h2>Saved for later</h2>
            </div>
            <span className="count-badge">{paused.length}</span>
          </div>
          {paused.length ? (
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
          ) : (
            <div className="paused-empty">
              <Clock3 size={23} />
              <p>
                {active?.status === "paused"
                  ? "Your paused session is above."
                  : "Nothing on pause. A clear headspace."}
              </p>
            </div>
          )}
        </section>
      </div>
      <div className="gentle-note">
        <span>✳</span> You don’t have to do it all. Just the next thing.
      </div>
    </div>
  );
}
