import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Bell,
  CalendarDays,
  Check,
  ChevronRight,
  CircleHelp,
  Clock3,
  History as HistoryIcon,
  LayoutDashboard,
  Leaf,
  Menu,
  Moon,
  Settings as SettingsIcon,
  ShieldCheck,
  Sparkles,
  Square,
  Sun,
  Volume2,
  X,
} from "lucide-react";
import type {
  Activity,
  AppData,
  Occurrence,
  Preferences,
  ScheduleDraft,
} from "./types";
import Dashboard from "./components/Dashboard";
import Schedule from "./components/Schedule";
import History from "./components/History";
import Settings from "./components/Settings";
import Modal from "./components/Modal";
import RescheduleModal from "./components/RescheduleModal";
import ActivityReportModal from "./components/ActivityReportModal";
import {
  defaultPreferences,
  emptyData,
  loadData,
  loadPreferences,
  saveData,
  savePreferences,
} from "./lib/storage";
import {
  addTime,
  changeDuration,
  finishActivity,
  pauseActivity,
  reconcileTimers,
  remainingMs,
  resumeActivity,
  startActivity,
  startScheduledActivity,
  suggestCategory,
} from "./lib/timer";
import {
  conflictsFor,
  dailyPlannedMs,
  dateAt,
  findDraftConflicts,
  formatTime,
  getDailyPlan,
  localDate,
  makeSchedule,
  nextScheduledOccurrence,
  occurrencesForDate,
  resolveRecurringConflict,
  timeOf,
  updateOverride,
  validateScheduleDrafts,
} from "./lib/schedule";
import { formatDuration } from "./lib/history";
import { getConfirmedDay, getPendingReports } from "./lib/tracking";
import {
  emptyConversation,
  expireConversation,
  rememberTimer,
  resolveConversation,
  type ConversationState,
} from "./lib/conversation";
import { useSpeech } from "./hooks/useSpeech";
import {
  getDueReminders,
  markRemindersDelivered,
  snoozeReminder,
  confirmScheduledStart,
  reconcileScheduledStarts,
} from "./lib/reminders";
import { commitProposal } from "./lib/schedule-changes";
import { reminderQuestion } from "./lib/schedule-conversation";
import {
  confirmAccountabilityGap,
  dismissAccountabilityGap,
  resetAccountability,
  latestGapPrompt,
  scheduledAttention,
  tickAccountability,
  type AccountabilityPrompt,
} from "./lib/accountability";

type Page = "Dashboard" | "Schedule" | "History" | "Settings";
const navigation = [
  { name: "Dashboard" as Page, icon: LayoutDashboard },
  { name: "Schedule" as Page, icon: CalendarDays },
  { name: "History" as Page, icon: HistoryIcon },
  { name: "Settings" as Page, icon: SettingsIcon },
];
type Preview = {
  drafts: ScheduleDraft[];
  choices: Record<string, { action: "move" | "skip" | "keep"; time?: string }>;
  message?: string;
};

export default function App() {
  const [page, setPage] = useState<Page>("Dashboard");
  const [planningStart, setPlanningStart] = useState<
    { time: string; token: number } | undefined
  >();
  const [{ data, now }, setSnapshot] = useState<{
    data: AppData | null;
    now: number;
  }>(() => ({ data: null, now: Date.now() }));
  const dataRef = useRef<AppData>(emptyData());
  const refreshRef = useRef<() => void>(() => {});
  const bootRequest = useRef(0);
  const [preferences, setPreferences] = useState<Preferences>(loadPreferences);
  const [date, setDate] = useState(() => localDate(now));
  const [bootError, setBootError] = useState("");
  const [storageError, setStorageError] = useState("");
  const [saved, setSaved] = useState(true);
  const saveRevision = useRef(0);
  const [response, setResponse] = useState("");
  const [lastCommand, setLastCommand] = useState("");
  const [conversation, setConversation] = useState(emptyConversation);
  const conversationRef = useRef(conversation);
  const voiceUsedThisSession = useRef(false);
  const lastPrompt = useRef<AccountabilityPrompt | undefined>(undefined);
  const lastAnnouncement = useRef(-Infinity);
  const [help, setHelp] = useState(false);
  const [review, setReview] = useState(false);
  const [newActivity, setNewActivity] = useState(false);
  const [activityName, setActivityName] = useState("");
  const [minutes, setMinutes] = useState("25");
  const [category, setCategory] = useState("");
  const [rescheduling, setRescheduling] = useState<Activity | null>(null);
  const [finishing, setFinishing] = useState<Activity | null>(null);
  const [reporting, setReporting] = useState<{
    activityId: string;
    through: number;
  } | null>(null);
  const [deferredReports, setDeferredReports] = useState<Set<string>>(
    () => new Set(),
  );
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [expiredId, setExpiredId] = useState<string | null>(null);
  const announced = useRef(new Set<string>());
  const [reminderKeys, setReminderKeys] = useState<string[]>([]);
  const [mobileMenu, setMobileMenu] = useState(false);
  const commandRef = useRef<(text: string, byVoice?: boolean) => void>(
    () => {},
  );
  const speech = useSpeech(preferences, (text) =>
    commandRef.current(text, true),
  );
  const prefsRef = useRef(preferences);
  prefsRef.current = preferences;
  const persist = (next: AppData) => {
    const revision = ++saveRevision.current;
    setSaved(false);
    void saveData(next)
      .then(() => {
        if (revision === saveRevision.current) {
          setSaved(true);
          setStorageError("");
        }
      })
      .catch((e) =>
        setStorageError(
          e instanceof Error
            ? e.message
            : "Your changes could not be saved. Export a backup before closing.",
        ),
      );
  };
  const publish = (next: AppData, at: number) => {
    const changed = next !== dataRef.current;
    dataRef.current = next;
    setSnapshot((previous) =>
      previous.data === next && previous.now === at
        ? previous
        : { data: next, now: at },
    );
    if (changed) persist(next);
  };
  const commit = (change: AppData | ((d: AppData) => AppData)) => {
    const at = Date.now();
    const next =
      typeof change === "function"
        ? change(reconcileScheduledStarts(dataRef.current, at))
        : change;
    publish(reconcileScheduledStarts(next, at), at);
  };
  refreshRef.current = () => {
    if (data) {
      const at = Date.now();
      publish(reconcileScheduledStarts(dataRef.current, at), at);
    }
  };
  const changePreferences = (next: Preferences) => {
    setPreferences(next);
    try {
      savePreferences({
        ...next,
        assistantName: next.assistantName.trim() || "Sobs",
      });
    } catch (e) {
      setStorageError((e as Error).message);
    }
  };
  const updateConversation = (next: ConversationState) => {
    conversationRef.current = next;
    setConversation(next);
  };
  const cancelQuestion = () => {
    lastPrompt.current = undefined;
    const question = conversationRef.current.pending?.question;
    updateConversation({ ...conversationRef.current, pending: null });
    if (question)
      setResponse((previous) =>
        previous === question ? "Question cancelled." : previous,
      );
    speech.stopSpeaking();
    speech.stopListening();
  };
  const say = (text: string, followUp = false, listen = followUp) => {
    // An unrelated announcement must never leave an old confirmation able to consume “yes”.
    if (!followUp && conversationRef.current.pending)
      updateConversation({ ...conversationRef.current, pending: null });
    setResponse(text);
    lastAnnouncement.current = Date.now();
    speech.speak(text, { followUp: listen });
  };
  const showAccountabilityPrompt = (
    prompt: AccountabilityPrompt,
    at: number,
  ) => {
    lastPrompt.current = prompt;
    updateConversation({
      ...conversationRef.current,
      pending: {
        kind: "accountability",
        question: prompt.question,
        context:
          prompt.kind === "gap"
            ? { stage: "gap-activity", start: prompt.start, end: prompt.end }
            : { stage: "check-in" },
        expiresAt:
          at +
          Math.max(
            120_000,
            prefsRef.current.proactiveIntervalMinutes * 60_000 + 1000,
          ),
      },
    });
    setResponse(prompt.question);
    if (prefsRef.current.proactiveVoice && prefsRef.current.speechEnabled)
      speech.speak(prompt.question);
  };
  const boot = () => {
    const request = ++bootRequest.current;
    setBootError("");
    void loadData()
      .then((d) => {
        if (request !== bootRequest.current) return;
        const at = Date.now();
        const restored = reconcileScheduledStarts(d, at);
        dataRef.current = restored;
        setSnapshot({ data: restored, now: at });
        if (restored !== d) persist(restored);
      })
      .catch((e) => {
        if (request !== bootRequest.current) return;
        setBootError(
          e instanceof Error ? e.message : "Local data could not be loaded.",
        );
      });
  };
  useEffect(() => {
    boot();
    const refreshNow = () => refreshRef.current();
    const id = window.setInterval(refreshNow, 500);
    window.addEventListener("focus", refreshNow);
    window.addEventListener("pageshow", refreshNow);
    document.addEventListener("visibilitychange", refreshNow);
    return () => {
      window.clearInterval(id);
      ++bootRequest.current;
      window.removeEventListener("focus", refreshNow);
      window.removeEventListener("pageshow", refreshNow);
      document.removeEventListener("visibilitychange", refreshNow);
    };
  }, []);
  useEffect(() => {
    const current = conversationRef.current;
    const next = expireConversation(current, now);
    if (next !== current) {
      updateConversation(next);
      if (current.pending && !next.pending) {
        speech.cancelFollowUp();
        setResponse((previous) =>
          previous === current.pending!.question
            ? "That question has expired. Tell me what you’d like to do next."
            : previous,
        );
      }
    }
  }, [now]);
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const apply = () =>
      document.documentElement.classList.toggle(
        "dark",
        preferences.theme === "dark" ||
          (preferences.theme === "system" && media.matches),
      );
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [preferences.theme]);
  // Derive elapsed time from timestamps. The interval only refreshes the display and checks deadlines.
  useEffect(() => {
    if (!data) return;
    const d = dataRef.current;
    const expired = d.activities
      .slice()
      .reverse()
      .find(
        (a) =>
          a.status === "expired" &&
          !announced.current.has(`${a.id}:${a.plannedMs}`),
      );
    if (expired) {
      announced.current.add(`${expired.id}:${expired.plannedMs}`);
      setExpiredId(expired.id);
      const next = nextScheduledOccurrence(d, now);
      if (!conversationRef.current.pending)
        say(
          `${expired.scheduledEndAt !== undefined ? `Boss, the scheduled time for ${expired.name} has ended.` : `Boss, your ${Math.round(expired.plannedMs / 60000)} minutes of ${expired.name} are over.`}${next ? ` ${next.name} is scheduled next.` : ""} Would you like to continue${expired.scheduledEndAt !== undefined ? " with a separate timer" : ""} or finish?`,
        );
    }
    const prefs = prefsRef.current;
    if (prefs.remindersEnabled) {
      const due = getDueReminders(dataRef.current, prefs, now);
      if (due.length) {
        commit((current) => markRemindersDelivered(current, due, now));
        setReminderKeys((keys) => [
          ...new Set([...keys, ...due.map((o) => o.key)]),
        ]);
        const first = due[0];
        if (
          !conversationRef.current.pending ||
          conversationRef.current.pending.kind === "accountability"
        ) {
          lastPrompt.current = undefined;
          const question = reminderQuestion(
            conversationRef.current,
            first.key,
            first.name,
            now,
            first.start,
          );
          updateConversation(question.state);
          say(question.question!, true, voiceUsedThisSession.current);
        }
        if ("Notification" in window && Notification.permission === "granted") {
          try {
            new Notification(`${prefs.assistantName} · ${first.name}`, {
              body: "Ready to start? Open Sobs to choose Start, Snooze, or Dismiss.",
              tag: first.key,
              icon: "/icon.svg",
            });
          } catch {
            /* In-app reminder remains available. */
          }
        }
      }
    }
    if (
      prefs.reviewEnabled &&
      !conversationRef.current.pending &&
      prefs.lastReviewDate !== localDate(now) &&
      now >= dateAt(localDate(now), prefs.reviewTime)
    ) {
      changePreferences({ ...prefs, lastReviewDate: localDate(now) });
      setDate(localDate(now));
      setReview(true);
      say(reviewText(dataRef.current, localDate(now), now));
    }
  }, [
    now,
    data,
    preferences.remindersEnabled,
    preferences.upcomingMinutes,
    preferences.reviewEnabled,
    preferences.reviewTime,
  ]);

  const navigate = (name: Page) => {
    if (name !== page && conversationRef.current.pending) cancelQuestion();
    setPage(name);
    setMobileMenu(false);
  };
  const today = localDate(now);
  const pendingReport = data
    ? getPendingReports(data)
        .sort((a, b) => b.through - a.through)
        .find((r) => !deferredReports.has(`${r.activity.id}:${r.through}`))
    : undefined;
  const openReport = (activityId: string, through: number) => {
    cancelQuestion();
    setReporting({ activityId, through });
  };
  const next = data ? nextScheduledOccurrence(data, now) : undefined;
  const start = (
    name: string,
    durationMin: number,
    categoryId?: string,
    scheduleKey?: string,
  ) => {
    try {
      commit((d) =>
        startActivity(
          d,
          { name, durationMin, categoryId, scheduleKey },
          Date.now(),
        ),
      );
      setNewActivity(false);
      setExpiredId(null);
      const activity = dataRef.current.activities.at(-1)!;
      updateConversation(rememberTimer(conversationRef.current, activity.id));
      say(`Alright, your ${durationMin}-minute ${name} session has started.`);
    } catch (e) {
      say((e as Error).message);
    }
  };
  const startScheduled = (o: Occurrence) => {
    try {
      commit((d) => startScheduledActivity(d, o));
    } catch (e) {
      say((e as Error).message);
      return;
    }
    const activity = dataRef.current.activities
      .slice()
      .reverse()
      .find((a) => a.scheduleKey === o.key);
    if (activity) {
      updateConversation(rememberTimer(conversationRef.current, activity.id));
      say(
        activity.status === "running"
          ? `Started ${o.name}.`
          : activity.status === "finished"
            ? "This scheduled session has already been recorded."
            : activity.scheduledEndAt !== undefined
              ? "This scheduled time has ended. Reschedule it or start a separate manual timer."
              : "This timer has ended. Add more time from the dashboard to continue.",
      );
    }
    commit((d) => ({
      ...d,
      reminders: [
        ...d.reminders.filter((r) => r.key !== o.key),
        { key: o.key, nextAt: 0, dismissed: true },
      ],
    }));
    setReminderKeys((keys) => keys.filter((k) => k !== o.key));
  };
  const acceptReminder = (o: Occurrence) => {
    const at = Date.now();
    if (o.start <= at) {
      startScheduled(o);
      return;
    }
    try {
      commit((d) => confirmScheduledStart(d, o, at));
      setReminderKeys((keys) => keys.filter((k) => k !== o.key));
      say(
        `${o.name} will start at ${formatTime(o.start)}. Your current activity will pause then.`,
      );
    } catch (e) {
      say((e as Error).message);
    }
  };
  const finish = (a: Activity) => {
    cancelQuestion();
    commit((d) => finishActivity(d, a.id));
    setExpiredId(null);
    if (a.scheduleKey) setFinishing({ ...a, status: "finished" });
    else say(`Finished ${a.name}.`);
  };
  const reviewToday = () => {
    setDate(today);
    setReview(true);
    say(reviewText(dataRef.current, today, Date.now()));
  };
  commandRef.current = (text: string, byVoice = false) => {
    if (byVoice) voiceUsedThisSession.current = true;
    refreshRef.current();
    speech.stopSpeaking();
    speech.stopListening();
    setLastCommand(text.trim());
    const d = dataRef.current;
    const current =
      d.activities.find((a) => a.status === "running") ??
      d.activities
        .slice()
        .reverse()
        .find((a) => a.status === "expired") ??
      d.activities
        .slice()
        .reverse()
        .find((a) => a.status === "paused");
    const previous = expireConversation(conversationRef.current, Date.now());
    const answeringCheckIn = previous.pending?.kind === "accountability";
    const result = resolveConversation(text, conversationRef.current, {
      data: d,
      now: Date.now(),
      assistantName: preferences.assistantName,
    });
    lastPrompt.current = undefined;
    if (
      (result.command?.type === "accountability-resume" ||
        (preferences.proactiveEnabled &&
          (answeringCheckIn || d.accountability?.attempts))) &&
      (result.question || (result.command && result.command.type !== "clarify"))
    ) {
      commit((current) =>
        resetAccountability(current, preferences, Date.now()),
      );
    }
    const preserveQuestion = Boolean(
      previous.pending &&
      !answeringCheckIn &&
      (result.command?.type === "accountability-dnd" ||
        result.command?.type === "accountability-resume"),
    );
    updateConversation(preserveQuestion ? previous : result.state);
    if (result.question) {
      say(
        result.question,
        true,
        byVoice ||
          !(
            answeringCheckIn || result.state.pending?.kind === "accountability"
          ),
      );
      return;
    }
    if (result.reply) {
      say(result.reply);
      return;
    }
    const cmd = result.command;
    if (!cmd) return;
    switch (cmd.type) {
      case "accountability-dnd": {
        const dndUntil = Date.now() + cmd.minutes * 60_000;
        changePreferences({ ...preferences, dndUntil });
        say(
          `Proactive reminders paused until ${formatTime(dndUntil)}.`,
          preserveQuestion,
          false,
        );
        break;
      }
      case "accountability-resume":
        changePreferences({
          ...preferences,
          dndUntil: 0,
          proactiveEnabled: true,
        });
        say("Proactive reminders are on.", preserveQuestion, false);
        break;
      case "accountability-decline":
        if (cmd.gap)
          commit((d) =>
            dismissAccountabilityGap(d, cmd.gap!, preferences, Date.now()),
          );
        say(
          cmd.gap
            ? "Okay, that time is still unaccounted for."
            : "Okay, I'll check in later.",
        );
        break;
      case "accountability-record":
        try {
          commit((d) => confirmAccountabilityGap(d, cmd, Date.now()));
          say(`Recorded ${cmd.name} in History.`);
        } catch (error) {
          say((error as Error).message);
        }
        break;
      case "schedule-apply":
        try {
          commit((d) => commitProposal(d, cmd.proposal));
          say("Saved your confirmed schedule changes.");
        } catch (e) {
          say((e as Error).message);
        }
        break;
      case "scheduled-start": {
        const occurrence = occurrencesForDate(
          dataRef.current,
          cmd.key.slice(-10),
        ).find((o) => o.key === cmd.key && !o.completed);
        if (occurrence) acceptReminder(occurrence);
        else say("That occurrence is no longer pending.");
        break;
      }
      case "scheduled-reminder":
        snooze(cmd.key, cmd.dismiss);
        say(
          cmd.dismiss
            ? "Reminder dismissed. The activity remains pending."
            : "Snoozed for five minutes.",
        );
        break;
      case "correct-duration": {
        try {
          commit((d) => changeDuration(d, cmd.activityId, cmd.durationMin));
          updateConversation(
            rememberTimer(conversationRef.current, cmd.activityId),
          );
          const corrected = dataRef.current.activities.find(
            (a) => a.id === cmd.activityId,
          )!;
          if (corrected.status === "expired") {
            announced.current.add(`${corrected.id}:${corrected.plannedMs}`);
            setExpiredId(corrected.id);
          }
          say(
            `Understood. Changed to ${cmd.durationMin} minutes.${corrected.status === "expired" ? " That time has already passed, so the timer has ended. Your tracked time is preserved." : ""}`,
          );
        } catch (e) {
          say((e as Error).message);
        }
        break;
      }
      case "finish-confirmed": {
        const target = d.activities.find(
          (a) => a.id === cmd.activityId && a.status !== "finished",
        );
        if (target) finish(target);
        else say("That session has already finished.");
        break;
      }
      case "resume-id": {
        const target = d.activities.find(
          (a) => a.id === cmd.activityId && a.status === "paused",
        );
        if (target) {
          commit((d) => resumeActivity(d, target.id));
          updateConversation(rememberTimer(conversationRef.current, target.id));
          say(
            dataRef.current.activities.find((a) => a.id === target.id)
              ?.status === "running"
              ? "Resumed."
              : "That session has ended. Reschedule it or start a separate manual timer.",
          );
        } else say("That activity is no longer paused.");
        break;
      }
      case "start":
        start(cmd.name, cmd.durationMin);
        break;
      case "pause":
        if (current?.status === "running") {
          commit((d) => pauseActivity(d, current.id));
          say("Paused.");
        } else say("There isn’t a running timer to pause.");
        break;
      case "resume": {
        const matches = d.activities.filter(
          (a) =>
            a.status === "paused" &&
            (!cmd.name ||
              a.name.toLowerCase().includes(cmd.name.toLowerCase())),
        );
        if (matches.length === 1) {
          commit((d) => resumeActivity(d, matches[0].id));
          updateConversation(
            rememberTimer(conversationRef.current, matches[0].id),
          );
          say(
            dataRef.current.activities.find((a) => a.id === matches[0].id)
              ?.status === "running"
              ? "Resumed."
              : "That session has ended. Reschedule it or start a separate manual timer.",
          );
        } else
          say(
            matches.length > 1
              ? `Which activity? You have ${matches.map((a) => a.name).join(", ")} paused. Say “Resume” and its name.`
              : "I couldn’t find that paused activity. Check Saved for later.",
          );
        break;
      }
      case "extend":
      case "extend-id": {
        const target =
          cmd.type === "extend-id"
            ? d.activities.find(
                (a) => a.id === cmd.activityId && a.status !== "finished",
              )
            : current;
        if (target) {
          try {
            commit((d) => addTime(d, target.id, cmd.minutes));
            updateConversation(
              rememberTimer(conversationRef.current, target.id),
            );
            setExpiredId(null);
            say(`Added ${cmd.minutes} minutes.`);
          } catch (e) {
            say((e as Error).message);
          }
        } else say("Start an activity before adding more time.");
        break;
      }
      case "finish":
        if (current) finish(current);
        else say("There isn’t an activity to finish.");
        break;
      case "current":
        say(
          current
            ? `You’re ${current.status === "running" ? "working on" : current.status === "expired" ? "at the end of" : "paused on"} ${current.name}, with ${Math.ceil(remainingMs(current) / 60000)} minutes remaining.`
            : "You have no active activity. Ready to start one?",
        );
        break;
      case "next": {
        const o = nextScheduledOccurrence(d, Date.now());
        say(
          o
            ? `Next is ${o.name} at ${formatTime(o.start)}, for ${o.durationMin} minutes.`
            : "You have nothing else scheduled today.",
        );
        break;
      }
      case "schedule": {
        navigate("Schedule");
        setDate(today);
        const list = getDailyPlan(d, localDate(Date.now())).occurrences;
        say(
          list.length
            ? `Today you have ${list.map((o) => `${o.name} at ${formatTime(o.start)}`).join("; ")}.`
            : "Your schedule is clear today. Add an activity to plan your time.",
        );
        break;
      }
      case "review":
        reviewToday();
        break;
      case "plan":
        setPlanningStart({
          time: cmd.startTime ?? timeOf(Date.now() + 15 * 60000),
          token: Date.now(),
        });
        navigate("Schedule");
        setDate(today);
        say(
          `Let’s plan ${cmd.startTime ? "from " + formatTime(cmd.startTime) : "the rest of your day"}. Add activities in an open time slot, or say a sequence with explicit AM or PM times.`,
        );
        break;
      case "schedule-preview":
        setPreview({ drafts: cmd.drafts, choices: {}, message: cmd.message });
        setPreviewError("");
        say(
          cmd.message ??
            `I’ve prepared ${cmd.drafts.length} ${cmd.drafts.length === 1 ? "activity" : "activities"}. Review and confirm before I save.`,
        );
        break;
      case "clarify":
        say(cmd.message);
        break;
    }
  };
  const snooze = (key: string, dismiss = false) => {
    const pending = conversationRef.current.pending;
    if (
      pending?.kind === "schedule" &&
      pending.context.step === "reminder" &&
      pending.context.key === key
    )
      cancelQuestion();
    commit((d) => snoozeReminder(d, key, Date.now(), dismiss));
    setReminderKeys((keys) => keys.filter((k) => k !== key));
  };
  const previewConflicts =
    preview && data ? findDraftConflicts(data, preview.drafts) : [];
  const savePreview = () => {
    if (!preview) return;
    try {
      const draftError = validateScheduleDrafts(preview.drafts);
      if (draftError) throw new Error(draftError);
      let working = dataRef.current;
      const unique = [
        ...new Map(
          findDraftConflicts(working, preview.drafts).map((c) => [
            c.occurrence.key,
            c.occurrence,
          ]),
        ).values(),
      ];
      for (const o of unique) {
        const c = preview.choices[o.key];
        if (!c)
          throw new Error("Choose how to handle each conflict before saving.");
        if (o.fixed && c.action !== "keep")
          throw new Error(
            "Keep the fixed commitment in place. Adjust the proposed activity time, or explicitly keep both.",
          );
        working = resolveRecurringConflict(working, o, c.action, c.time);
        if (c.action === "move") {
          const moved = occurrencesForDate(working, o.date).find(
            (x) => x.key === o.key,
          );
          if (moved && conflictsFor(working, moved).length)
            throw new Error(
              `The new time for ${o.name} overlaps an existing activity. Choose an open time.`,
            );
        }
      }
      const remaining = findDraftConflicts(working, preview.drafts);
      for (const { occurrence: o } of remaining) {
        if (preview.choices[o.key]?.action !== "keep")
          throw new Error(
            `The moved activity “${o.name}” still overlaps. Choose another time or explicitly keep both.`,
          );
      }
      working = {
        ...working,
        schedules: [
          ...working.schedules,
          ...preview.drafts.map((d) =>
            makeSchedule(d, suggestCategory(working, d.name)),
          ),
        ],
      };
      commit(working);
      setPreview(null);
      navigate("Schedule");
      setDate(preview.drafts[0].date);
      say(
        "Your activities are saved. I’ll remind you while this website is open.",
      );
    } catch (e) {
      setPreviewError((e as Error).message);
    }
  };
  const expired = data?.activities.find(
    (a) => a.id === expiredId && a.status === "expired",
  );
  const reminderOccurrences = [
    ...new Set([
      ...reminderKeys,
      ...(data?.reminders
        .filter((r) => r.confirmedStartAt !== undefined)
        .map((r) => r.key) ?? []),
    ]),
  ].flatMap((key) => {
    const delivery = data?.reminders.find((r) => r.key === key);
    if (delivery?.dismissed && delivery.confirmedStartAt === undefined)
      return [];
    const o = occurrencesForDate(data ?? emptyData(), key.slice(-10)).find(
      (o) =>
        o.key === key &&
        !o.completed &&
        !data?.activities.some((a) => a.scheduleKey === key) &&
        o.start - preferences.upcomingMinutes * 60000 <= now,
    );
    return o
      ? [{ ...o, accepted: delivery?.confirmedStartAt !== undefined }]
      : [];
  });

  // Share the timer clock and its visibility/focus reconciliation. Only transitions write to IndexedDB.
  useEffect(() => {
    if (!data) return;
    const current = dataRef.current;
    const pending = conversationRef.current.pending;
    const own =
      pending?.kind === "accountability" &&
      pending.context.stage !== "dnd-duration";
    const prefs = prefsRef.current;
    const blocked =
      !prefs.proactiveEnabled ||
      prefs.dndUntil > now ||
      current.activities.some((a) => a.status === "running") ||
      reminderOccurrences.length > 0 ||
      (own && scheduledAttention(current, prefs, now));
    if (blocked) {
      lastPrompt.current = undefined;
      if (own) {
        cancelQuestion();
        setResponse("");
      }
    }
    const editor = document.activeElement;
    const editing =
      editor?.matches(
        'textarea, [contenteditable="true"], input:not([type="checkbox"]):not([type="button"]), select',
      ) && !(editor.id === "command" && !(editor as HTMLInputElement).value);
    const busy = Boolean(
      blocked ||
      speech.speaking ||
      speech.listening ||
      editing ||
      document.querySelector("dialog[open]") ||
      (pending && (!own || pending.context.stage === "gap-confirm")) ||
      now - lastAnnouncement.current < 1500 ||
      help ||
      review ||
      newActivity ||
      reporting ||
      finishing ||
      rescheduling ||
      preview,
    );
    const result = tickAccountability(current, prefs, now, {
      visible: !document.hidden,
      busy,
      pendingPrompt: lastPrompt.current,
    });
    if (result.data !== current) publish(result.data, now);
    if (result.prompt) showAccountabilityPrompt(result.prompt, now);
  }, [now, data, preferences]);

  if (!data)
    return (
      <div className="boot-screen">
        <div className="brand-mark">✳</div>
        <h1>Sobs Assistant</h1>
        {bootError ? (
          <>
            <p role="alert">{bootError}</p>
            <button className="button primary" onClick={boot}>
              Try again
            </button>
          </>
        ) : (
          <p>Making a little space for your day…</p>
        )}
      </div>
    );
  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileMenu ? "sidebar-open" : ""}`}>
        <a
          className="brand"
          href="#dashboard"
          onClick={(e) => {
            e.preventDefault();
            navigate("Dashboard");
          }}
        >
          <div className="brand-mark">✳</div>
          <div>
            <strong>
              Sobs<span>Assistant</span>
            </strong>
            <small>MAKE TIME YOUR OWN</small>
          </div>
        </a>
        <div className="workspace-label">YOUR EVERYDAY SPACE</div>
        <nav aria-label="Main navigation">
          {navigation.map(({ name, icon: Icon }) => (
            <button
              className={`nav-item ${page === name ? "active" : ""}`}
              onClick={() => navigate(name)}
              key={name}
              aria-current={page === name ? "page" : undefined}
            >
              <Icon size={19} />
              <span>{name}</span>
              {page === name && <span className="nav-active-dot" />}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="sidebar-note">
            <div className="leaf-icon">
              <Leaf size={21} />
            </div>
            <strong>A calmer kind of productive.</strong>
            <p>
              Make a plan. Find your focus.
              <br />
              Leave a little room to breathe.
            </p>
          </div>
          <button className="sidebar-help" onClick={() => setHelp(true)}>
            <CircleHelp size={17} /> A little help <ChevronRight size={15} />
          </button>
          <div className="local-status">
            <span className="status-dot" /> Local. Private. Just yours.
          </div>
        </div>
      </aside>
      {mobileMenu && (
        <button
          className="mobile-scrim"
          onClick={() => setMobileMenu(false)}
          aria-label="Close navigation"
        />
      )}
      <div className="main-shell">
        <header className="topbar">
          <div className="breadcrumbs">
            <button
              className="icon-button mobile-menu"
              onClick={() => setMobileMenu(!mobileMenu)}
              aria-label="Open navigation"
            >
              <Menu size={21} />
            </button>
            <span>Your space</span>
            <ChevronRight size={14} />
            <strong>{page}</strong>
          </div>
          <div className="topbar-right">
            {speech.speaking && (
              <button
                className="button secondary stop-speaking"
                onClick={speech.stopSpeaking}
              >
                <Square size={13} /> Stop speaking
              </button>
            )}
            <span className="topbar-date">
              {new Date(now).toLocaleDateString(undefined, {
                weekday: "short",
                month: "short",
                day: "numeric",
              })}
            </span>
            <span className="topbar-divider" />
            <button
              className="icon-button"
              aria-label="Toggle light or dark mode"
              onClick={() =>
                changePreferences({
                  ...preferences,
                  theme: document.documentElement.classList.contains("dark")
                    ? "light"
                    : "dark",
                })
              }
            >
              {document.documentElement.classList.contains("dark") ? (
                <Sun size={18} />
              ) : (
                <Moon size={18} />
              )}
            </button>
            <div className="profile-badge" title="Your personal space">
              B
            </div>
          </div>
        </header>
        <main className="main-content">
          {storageError && (
            <div className="error-banner" role="alert">
              <span>{storageError}</span>
              <button
                className="button secondary"
                onClick={() => persist(dataRef.current)}
              >
                Retry save
              </button>
              <button
                className="text-button"
                onClick={() => navigate("Settings")}
              >
                Export backup
              </button>
            </div>
          )}
          {reminderOccurrences.map((o) => (
            <div className="reminder-banner" key={o.key} role="status">
              <div className="soft-icon">
                <Bell size={20} />
              </div>
              <div>
                <strong>
                  {o.accepted
                    ? "Confirmed"
                    : o.start > now
                      ? "Coming up"
                      : "Time for"}
                  : {o.name}
                </strong>
                <p>
                  {o.accepted
                    ? `Starts at ${formatTime(o.start)}. Your current activity will pause then.`
                    : `${formatTime(o.start)} · ${o.durationMin} minutes. Ready to start${o.start > now ? " then" : ""}? Your current timer will pause${o.start > now ? " at that time" : ""}.`}
                </p>
              </div>
              <div className="banner-actions">
                <button
                  className="button primary"
                  onClick={() =>
                    o.accepted ? startScheduled(o) : acceptReminder(o)
                  }
                >
                  {o.accepted
                    ? "Start now"
                    : o.start > now
                      ? `Start at ${formatTime(o.start)}`
                      : "Start"}
                </button>
                <button
                  className="button secondary"
                  onClick={() => snooze(o.key)}
                >
                  Snooze 5 min
                </button>
                <button
                  className="text-button"
                  onClick={() => snooze(o.key, true)}
                >
                  {o.accepted ? "Cancel start" : "Dismiss"}
                </button>
              </div>
            </div>
          ))}
          {expired && (
            <div className="reminder-banner expired-banner" role="status">
              <Clock3 size={23} />
              <div>
                <strong>Time’s up for {expired.name}.</strong>
                <p>
                  Your timer estimate is saved. Actual time still needs your
                  confirmation.
                </p>
              </div>
              <div className="banner-actions">
                <button
                  className="button primary"
                  onClick={() => {
                    if (expired.scheduleKey !== undefined)
                      start(expired.name, 5, expired.categoryId);
                    else commit((d) => addTime(d, expired.id, 5));
                    setExpiredId(null);
                  }}
                >
                  {expired.scheduleKey !== undefined
                    ? "Start separate 5 min timer"
                    : "Continue +5 min"}
                </button>
                <button
                  className="button secondary"
                  onClick={() => finish(expired)}
                >
                  Finish & review
                </button>
                <button
                  className="text-button"
                  onClick={() => {
                    navigate("Schedule");
                    setDate(today);
                    setExpiredId(null);
                    say(
                      "Choose a new time in your schedule. Your existing commitments won’t be moved automatically.",
                    );
                  }}
                >
                  Reschedule
                </button>
              </div>
            </div>
          )}
          {pendingReport && (
            <div className="reminder-banner report-banner" role="status">
              <Clock3 size={22} />
              <div>
                <strong>
                  What actually happened during {pendingReport.activity.name}?
                </strong>
                <p>
                  Confirm {formatDuration(pendingReport.durationMs)} of timer
                  estimates, correct the time, and report any activities outside
                  your plan.
                </p>
              </div>
              <div className="banner-actions">
                <button
                  className="button primary"
                  onClick={() =>
                    openReport(pendingReport.activity.id, pendingReport.through)
                  }
                >
                  Report actual time
                </button>
                <button
                  className="text-button"
                  onClick={() =>
                    setDeferredReports(
                      (previous) =>
                        new Set([
                          ...previous,
                          `${pendingReport.activity.id}:${pendingReport.through}`,
                        ]),
                    )
                  }
                >
                  Not now
                </button>
              </div>
            </div>
          )}
          {preferences.dndUntil > now && (
            <p className="field-help" role="status">
              Do Not Disturb until {formatTime(preferences.dndUntil)} ·
              Scheduled reminders stay on their usual settings.
            </p>
          )}
          {response &&
            !(
              page === "Dashboard" &&
              response === conversation.pending?.question
            ) && (
              <div className="assistant-response" role="status">
                <Sparkles size={17} />
                <p>{response}</p>
                {page !== "Dashboard" &&
                  conversation.pending?.kind === "accountability" && (
                    <button
                      className="text-button"
                      onClick={() => setPage("Dashboard")}
                    >
                      Answer
                    </button>
                  )}
                <button
                  className="icon-button"
                  onClick={() => speech.speak(response)}
                  aria-label="Read response aloud"
                >
                  <Volume2 size={15} />
                </button>
                <button
                  className="icon-button"
                  onClick={() => {
                    if (
                      conversation.pending?.kind === "accountability" &&
                      response === conversation.pending.question
                    )
                      commandRef.current("not now");
                    else setResponse("");
                  }}
                  aria-label="Dismiss response"
                >
                  <X size={16} />
                </button>
              </div>
            )}
          {page === "Dashboard" && (
            <Dashboard
              data={data}
              preferences={preferences}
              now={now}
              next={next}
              speech={speech}
              lastCommand={lastCommand}
              pendingQuestion={conversation.pending?.question}
              onReviewGap={
                conversation.pending?.kind === "accountability" &&
                conversation.pending.context.stage === "check-in"
                  ? () => {
                      const at = Date.now();
                      const prompt = latestGapPrompt(
                        dataRef.current,
                        preferences,
                        at,
                      );
                      if (prompt) showAccountabilityPrompt(prompt, at);
                      else
                        say(
                          "There is no recent unaccounted interval long enough for a check-in.",
                        );
                    }
                  : undefined
              }
              confirming={
                conversation.pending?.kind === "finish" ||
                (conversation.pending?.kind === "accountability" &&
                  conversation.pending.context.stage === "gap-confirm") ||
                (conversation.pending?.kind === "schedule" &&
                  conversation.pending.context.step === "confirm")
              }
              confirmationLabel={
                conversation.pending?.kind === "schedule"
                  ? "Yes, save"
                  : conversation.pending?.kind === "accountability"
                    ? "Yes, record"
                    : undefined
              }
              onCancelQuestion={() =>
                conversation.pending?.kind === "accountability"
                  ? commandRef.current("not now")
                  : cancelQuestion()
              }
              onCommand={(text) => commandRef.current(text)}
              onNew={() => {
                setNewActivity(true);
                setActivityName("");
                setCategory("");
                setMinutes("25");
              }}
              onPause={(id) => {
                cancelQuestion();
                commit((d) => pauseActivity(d, id));
              }}
              onResume={(id) => {
                cancelQuestion();
                commit((d) => resumeActivity(d, id));
              }}
              onExtend={(id) => {
                cancelQuestion();
                try {
                  commit((d) => addTime(d, id, 5));
                } catch (e) {
                  say((e as Error).message);
                }
              }}
              onFinish={finish}
              onSchedule={() => {
                navigate("Schedule");
                setDate(today);
              }}
              onStart={startScheduled}
              onHelp={() => setHelp(true)}
            />
          )}
          {page === "Schedule" && (
            <Schedule
              data={data}
              now={now}
              onChange={commit}
              onStart={startScheduled}
              date={date}
              onDateChange={setDate}
              planningStart={planningStart}
              onPlanningStartHandled={() => setPlanningStart(undefined)}
            />
          )}
          {page === "History" && (
            <History
              data={data}
              onChange={commit}
              date={date}
              onDateChange={setDate}
              now={now}
              onReport={openReport}
              onReview={() => {
                setReview(true);
                speech.speak(reviewText(data, date, now));
              }}
            />
          )}
          {page === "Settings" && (
            <Settings
              data={data}
              now={now}
              preferences={preferences}
              onPreferences={(next) => {
                if (
                  next.proactiveEnabled !== preferences.proactiveEnabled ||
                  next.proactiveIntervalMinutes !==
                    preferences.proactiveIntervalMinutes ||
                  next.dndUntil !== preferences.dndUntil
                ) {
                  lastPrompt.current = undefined;
                  commit((d) => resetAccountability(d, next, Date.now()));
                }
                changePreferences(next);
              }}
              onChange={commit}
              voices={speech.voices}
              speak={speech.speak}
              onClear={() => {
                cancelQuestion();
                updateConversation(emptyConversation());
                setLastCommand("");
                commit(emptyData());
                changePreferences({ ...defaultPreferences });
                setReminderKeys([]);
                setExpiredId(null);
                setResponse("");
                setReporting(null);
                setDeferredReports(new Set());
              }}
              onImport={(d, p) => {
                cancelQuestion();
                updateConversation(emptyConversation());
                setLastCommand("");
                commit(reconcileTimers(d, Date.now()));
                if (p) changePreferences(p);
                setReminderKeys([]);
                setExpiredId(null);
                announced.current.clear();
                setReporting(null);
                setDeferredReports(new Set());
                say("Your backup has been restored.");
              }}
            />
          )}
          <footer className="app-footer">
            <span>
              <ShieldCheck size={13} />{" "}
              {saved ? "Saved on this device" : "Saving your changes…"}
            </span>
            <span>A little focus. A little more life.</span>
          </footer>
        </main>
        <nav className="bottom-nav" aria-label="Mobile navigation">
          {navigation.map(({ name, icon: Icon }) => (
            <button
              className={page === name ? "active" : ""}
              key={name}
              onClick={() => navigate(name)}
              aria-current={page === name ? "page" : undefined}
            >
              <Icon size={20} />
              <span>{name}</span>
            </button>
          ))}
        </nav>
      </div>
      {newActivity && (
        <Modal
          title="Make time for one thing"
          onClose={() => setNewActivity(false)}
        >
          <p className="modal-intro">
            What would you like to focus on? Starting a new activity saves any
            running one for later.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              start(
                activityName,
                Number(minutes),
                category || suggestCategory(data, activityName),
              );
            }}
          >
            <label className="field">
              Activity name
              <input
                autoFocus
                required
                maxLength={200}
                value={activityName}
                onChange={(e) => setActivityName(e.target.value)}
                placeholder="e.g. Study Python"
              />
            </label>
            <div className="form-grid">
              <label className="field">
                Duration in minutes
                <input
                  required
                  type="number"
                  min="1"
                  max="1440"
                  value={minutes}
                  onChange={(e) => setMinutes(e.target.value)}
                />
              </label>
              <label className="field">
                Category
                <select
                  value={category || suggestCategory(data, activityName)}
                  onChange={(e) => setCategory(e.target.value)}
                >
                  {data.categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="duration-presets">
              {[10, 25, 30, 60].map((n) => (
                <button
                  type="button"
                  className={`button ${minutes === String(n) ? "selected secondary" : "ghost"}`}
                  onClick={() => setMinutes(String(n))}
                  key={n}
                >
                  {n} min
                </button>
              ))}
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="button secondary"
                onClick={() => setNewActivity(false)}
              >
                Cancel
              </button>
              <button
                className="button primary"
                disabled={
                  !activityName.trim() ||
                  Number(minutes) < 1 ||
                  Number(minutes) > 1440
                }
              >
                Start activity <ArrowRight size={16} />
              </button>
            </div>
          </form>
        </Modal>
      )}
      {reporting && (
        <ActivityReportModal
          key={`${reporting.activityId}:${reporting.through}`}
          data={data}
          activityId={reporting.activityId}
          through={reporting.through}
          onSave={commit}
          onClose={() => {
            setDeferredReports(
              (previous) =>
                new Set([
                  ...previous,
                  `${reporting.activityId}:${reporting.through}`,
                ]),
            );
            setReporting(null);
          }}
        />
      )}
      {finishing && (
        <Modal
          title="How did that activity go?"
          onClose={() => setFinishing(null)}
        >
          <p className="modal-intro">
            Your timer estimate for <strong>{finishing.name}</strong> is saved.
            Did you complete the scheduled task? This choice does not confirm
            its duration; report actual time separately.
          </p>
          <div className="completion-options">
            <button
              className="button primary"
              onClick={() => {
                commit((d) =>
                  updateOverride(d, finishing.scheduleKey!, {
                    completed: true,
                  }),
                );
                setFinishing(null);
                say(
                  "Marked complete. Choose your next activity whenever you’re ready.",
                );
              }}
            >
              <Check size={17} /> Mark task complete
            </button>
            <button
              className="button secondary"
              onClick={() => {
                start(finishing.name, 5, finishing.categoryId);
                setFinishing(null);
              }}
            >
              {finishing.scheduleKey !== undefined
                ? "Start separate 5 min timer"
                : "Continue for 5 minutes"}
            </button>
            <button
              className="button secondary"
              onClick={() => {
                setRescheduling(finishing);
                setFinishing(null);
              }}
            >
              <CalendarDays size={17} /> Reschedule
            </button>
            <button className="text-button" onClick={() => setFinishing(null)}>
              Leave unfinished for now
            </button>
          </div>
        </Modal>
      )}
      {rescheduling && (
        <RescheduleModal
          activity={rescheduling}
          data={data}
          onChange={commit}
          onClose={() => setRescheduling(null)}
        />
      )}
      {help && (
        <Modal
          title="A little help from your assistant"
          onClose={() => setHelp(false)}
        >
          <p className="modal-intro">
            Tap the microphone or type in the dashboard. English commands work
            in a few natural variations.
          </p>
          <div className="command-examples">
            {[
              "Start studying Python for 30 minutes",
              "Pause the timer",
              "Resume Python",
              "Give me 5 more minutes",
              "I’m done studying",
              "What’s next?",
              "What is my schedule today?",
              "Remind me to exercise at 6 PM",
              "From 5 PM to 6 PM study Python, then take a 30-minute break",
              "How was my day?",
            ].map((t) => (
              <button
                key={t}
                onClick={() => {
                  setHelp(false);
                  navigate("Dashboard");
                  commandRef.current(t);
                }}
              >
                <span>“{t}”</span>
                <ArrowRight size={15} />
              </button>
            ))}
          </div>
          <p className="field-help">
            Use AM/PM for times such as “5”. Schedule commands always open a
            preview before saving. Voice recognition may need internet access;
            text commands, timers, and schedules work offline.
          </p>
        </Modal>
      )}
      {review && (
        <Modal
          title={`Your day · ${new Date(date + "T12:00").toLocaleDateString(undefined, { month: "long", day: "numeric" })}`}
          onClose={() => setReview(false)}
        >
          <DailyReview data={data} date={date} now={now} />
          <div className="modal-actions">
            <button
              className="button secondary"
              onClick={() => speech.speak(reviewText(data, date, now))}
            >
              <Volume2 size={16} /> Read aloud
            </button>
            <button className="button primary" onClick={() => setReview(false)}>
              All right <Check size={16} />
            </button>
          </div>
        </Modal>
      )}
      {preview && (
        <Modal
          title="Your schedule, before it’s saved"
          onClose={() => setPreview(null)}
          wide
        >
          <p className="modal-intro">
            {preview.message ??
              "Review these activities. Nothing changes until you confirm."}
          </p>
          <div className="schedule-preview-list">
            {preview.drafts.map((d, i) => (
              <div className="preview-row" key={i}>
                <span className="preview-number">{i + 1}</span>
                <label className="field">
                  Activity
                  <input
                    value={d.name}
                    maxLength={200}
                    onChange={(e) =>
                      setPreview({
                        ...preview,
                        choices: {},
                        drafts: preview.drafts.map((x, j) =>
                          j === i ? { ...x, name: e.target.value } : x,
                        ),
                      })
                    }
                  />
                </label>
                <label className="field">
                  Date
                  <input
                    type="date"
                    value={d.date}
                    onChange={(e) =>
                      e.target.value &&
                      setPreview({
                        ...preview,
                        choices: {},
                        drafts: preview.drafts.map((x, j) =>
                          j === i ? { ...x, date: e.target.value } : x,
                        ),
                      })
                    }
                  />
                </label>
                <label className="field">
                  Starts
                  <input
                    type="time"
                    value={d.startTime}
                    onChange={(e) =>
                      e.target.value &&
                      setPreview({
                        ...preview,
                        choices: {},
                        drafts: preview.drafts.map((x, j) =>
                          j === i ? { ...x, startTime: e.target.value } : x,
                        ),
                      })
                    }
                  />
                </label>
                <label className="field">
                  Minutes
                  <input
                    type="number"
                    min="1"
                    max="1440"
                    value={d.durationMin}
                    onChange={(e) =>
                      setPreview({
                        ...preview,
                        choices: {},
                        drafts: preview.drafts.map((x, j) =>
                          j === i
                            ? { ...x, durationMin: Number(e.target.value) }
                            : x,
                        ),
                      })
                    }
                  />
                </label>
              </div>
            ))}
          </div>
          {[
            ...new Map(
              previewConflicts!.map((c) => [c.occurrence.key, c.occurrence]),
            ).values(),
          ].map((o) => (
            <div className="preview-conflict" key={o.key}>
              <strong>
                Overlaps {o.name} · {formatTime(o.start)}
              </strong>
              <p>
                {o.repeat !== "none"
                  ? "Change only this occurrence. The recurring series stays in place."
                  : "Choose what happens to this existing activity."}
                {o.fixed &&
                  " This commitment is fixed. Adjust the proposed activity time, or explicitly keep both."}
              </p>
              <div className="conflict-actions">
                {(["move", "skip", "keep"] as const).map((action) => (
                  <button
                    disabled={o.fixed && action !== "keep"}
                    className={`button secondary ${preview.choices[o.key]?.action === action ? "selected" : ""}`}
                    key={action}
                    onClick={() =>
                      setPreview({
                        ...preview,
                        choices: {
                          ...preview.choices,
                          [o.key]: {
                            action,
                            ...(action === "move"
                              ? { time: timeOf(o.end) }
                              : {}),
                          },
                        },
                      })
                    }
                  >
                    {action === "move"
                      ? "Move for today"
                      : action === "skip"
                        ? "Skip for today"
                        : "Keep both"}
                  </button>
                ))}
              </div>
              {preview.choices[o.key]?.action === "move" && (
                <label className="field">
                  New time for {o.name}
                  <input
                    type="time"
                    value={preview.choices[o.key]?.time ?? ""}
                    onChange={(e) =>
                      setPreview({
                        ...preview,
                        choices: {
                          ...preview.choices,
                          [o.key]: { action: "move", time: e.target.value },
                        },
                      })
                    }
                  />
                </label>
              )}
            </div>
          ))}
          {previewError && (
            <p className="form-error" role="alert">
              {previewError}
            </p>
          )}
          <div className="modal-actions">
            <button
              className="button secondary"
              onClick={() => setPreview(null)}
            >
              Cancel
            </button>
            <button
              className="button primary"
              onClick={savePreview}
              disabled={preview.drafts.some(
                (d) =>
                  !d.name.trim() || d.durationMin < 1 || d.durationMin > 1440,
              )}
            >
              Confirm schedule <Check size={16} />
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function reviewText(data: AppData, date: string, now: number) {
  const s = getConfirmedDay(data, date, now);
  const planned = getDailyPlan(data, date).occurrences;
  const completed = planned.filter((o) => o.completed).length;
  return `Boss, you confirmed ${formatDuration(s.totalMs)} of actual time, including ${formatDuration(s.unplannedMs)} outside the plan. ${formatDuration(s.unconfirmedMs)} is unconfirmed and ${formatDuration(s.untrackedMs)} is untracked. ${completed} scheduled tasks marked completed and ${planned.length - completed} unfinished. You planned ${formatDuration(dailyPlannedMs(data, date))}.${
    s.categories.some((c) => c.durationMs > 0)
      ? " Time by category: " +
        s.categories
          .filter((c) => c.durationMs > 0)
          .map((c) => `${c.name}, ${formatDuration(c.durationMs)}`)
          .join("; ") +
        "."
      : ""
  }`;
}
function DailyReview({
  data,
  date,
  now,
}: {
  data: AppData;
  date: string;
  now: number;
}) {
  const s = getConfirmedDay(data, date, now);
  const plan = getDailyPlan(data, date).occurrences;
  return (
    <div className="daily-review">
      <div className="review-total">
        <span>Confirmed tracked time</span>
        <strong>{formatDuration(s.totalMs)}</strong>
        <p>
          {formatDuration(dailyPlannedMs(data, date))} planned ·{" "}
          {formatDuration(s.unplannedMs)} unplanned actual time
        </p>
      </div>
      <div className="review-counts">
        <div>
          <Check size={18} />
          <strong>{plan.filter((o) => o.completed).length}</strong>
          <span>tasks completed</span>
        </div>
        <div>
          <Clock3 size={18} />
          <strong>{plan.filter((o) => !o.completed).length}</strong>
          <span>tasks unfinished</span>
        </div>
      </div>
      {s.categories
        .filter((c) => c.durationMs > 0)
        .map((c) => (
          <div className="category-total" key={c.id}>
            <span className="category-dot" style={{ background: c.color }} />
            <span>{c.name}</span>
            <strong>{formatDuration(c.durationMs)}</strong>
          </div>
        ))}
      {plan.filter((o) => !o.completed).length > 0 && (
        <div className="review-unfinished">
          <strong>Still pending</strong>
          <p>
            {plan
              .filter((o) => !o.completed)
              .map((o) => o.name)
              .join(" · ")}
          </p>
        </div>
      )}
      <p className="field-help">
        {formatDuration(s.unconfirmedMs)} unconfirmed timer time ·{" "}
        {formatDuration(s.untrackedMs)} untracked time. Only confirmed reports
        contribute to the actual total. Task completion is separate.
      </p>
    </div>
  );
}
