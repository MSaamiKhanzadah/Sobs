import { useCallback, useEffect, useRef, useState } from "react";
import type { Preferences } from "../types";
import { browserTts } from "../lib/tts/browser";
import {
  createPlayback, planSpeech,
  type Playback, type SpeechOptions, type TtsProvider, type Voice,
} from "../lib/tts/provider";

interface RecognitionResultEvent {
  resultIndex?: number;
  results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }>;
}
interface RecognitionErrorEvent {
  error: string;
}
interface NativeRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onresult: ((event: RecognitionResultEvent) => void) | null;
  onerror: ((event: RecognitionErrorEvent) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognitionConstructor = new () => NativeRecognition;
type SpeechWindow = Window & {
  SpeechRecognition?: RecognitionConstructor;
  webkitSpeechRecognition?: RecognitionConstructor;
};

export const FOLLOW_UP_TIMEOUT_MS = 8_000;
const MANUAL_TIMEOUT_MS = 12_000;
const AFTER_SPEECH_MS = 150;
const WAKE_RESTART_MS = 400;
const WAKE_PROMPT = "Yes, boss?";
type Mode = "manual" | "followUp" | "wake" | "command";
export interface SpeakOptions extends SpeechOptions {
  followUp?: boolean;
}

// Only inspect new final results. A browser can split "Sobs" and the
// command across two results in a single event.
function readCommand(event: RecognitionResultEvent, standby: boolean): string | null {
  let addressed = false;
  for (let i = event.resultIndex ?? 0; i < event.results.length; i++) {
    const result = event.results[i];
    if (result?.isFinal === false) continue;
    const text = result?.[0]?.transcript?.trim();
    if (!text) continue;
    if (!standby || addressed) return text;
    const prefix = /^(?:hey[,\s]+)?sobs(?=$|[\s,.!?:;…])[\s,.!?:;…]*/i.exec(text);
    if (!prefix) continue;
    const command = text.slice(prefix[0].length).trim();
    if (command) return command;
    addressed = true;
  }
  return addressed ? "" : null;
}

/** Manual commands, follow-ups and opt-in foreground wake listening share one mic. */
export function useSpeech(
  preferences: Preferences,
  onTranscript: (text: string) => void,
  provider: TtsProvider = browserTts,
) {
  const [capture, setCapture] = useState<{
    mode: Mode;
    started: boolean;
  } | null>(null);
  const [wakeEnabled, setWakeEnabled] = useState(false);
  const wakeRef = useRef(false);
  const shortEnds = useRef(0);
  const [speaking, setSpeaking] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [error, setError] = useState("");
  const [voices, setVoices] = useState<Voice[]>([]);
  const mountedRef = useRef(true);
  const recognitionRef = useRef<NativeRecognition | null>(null);
  const modeRef = useRef<Mode | null>(null);
  const closingRef = useRef<NativeRecognition | null>(null);
  const deferredStart = useRef<Mode | null>(null);
  const recognitionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const restartTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const followUpTokenRef = useRef(0);
  const playbackRef = useRef<Playback | null>(null);
  const startRecognitionRef = useRef<(mode: Mode) => void>(() => {});
  const onTranscriptRef = useRef(onTranscript);
  const preferencesRef = useRef(preferences);
  onTranscriptRef.current = onTranscript;
  preferencesRef.current = preferences;
  const browser =
    typeof window === "undefined" ? undefined : (window as SpeechWindow);
  const supported = Boolean(
    browser?.SpeechRecognition || browser?.webkitSpeechRecognition,
  );

  const cancelStart = useCallback(() => {
    if (restartTimer.current !== null) clearTimeout(restartTimer.current);
    restartTimer.current = null;
    deferredStart.current = null;
  }, []);

  const queueStart = useCallback((mode: Mode, delay = AFTER_SPEECH_MS) => {
    if (
      !mountedRef.current ||
      document.hidden ||
      playbackRef.current ||
      recognitionRef.current ||
      (mode === "wake" && !wakeRef.current)
    ) return;
    cancelStart();
    restartTimer.current = setTimeout(() => {
      restartTimer.current = null;
      startRecognitionRef.current(mode);
    }, delay);
  }, [cancelStart]);

  const failRecognition = useCallback((message: string) => {
    cancelStart();
    wakeRef.current = false;
    setWakeEnabled(false);
    setError(message);
  }, [cancelStart]);

  const endRecognition = useCallback((method?: "stop" | "abort") => {
    if (recognitionTimerRef.current !== null)
      clearTimeout(recognitionTimerRef.current);
    recognitionTimerRef.current = null;
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    modeRef.current = null;
    if (mountedRef.current) setCapture(null);
    if (recognition) {
      recognition.onstart =
        recognition.onend =
        recognition.onresult =
        recognition.onerror =
          null;
      if (method && mountedRef.current) {
        // abort()/stop() can finish asynchronously. Wait for disconnection
        // before handing the device to another recognition session.
        closingRef.current = recognition;
        const release = () => {
          if (closingRef.current !== recognition) return;
          clearTimeout(timeout);
          closingRef.current = null;
          recognition.onend = null;
          const next = deferredStart.current;
          deferredStart.current = null;
          if (next) startRecognitionRef.current(next);
        };
        const timeout = setTimeout(() => {
          if (mountedRef.current && (deferredStart.current || wakeRef.current))
            failRecognition("Microphone did not disconnect. Try the mic again or type.");
          release();
        }, 2500);
        recognition.onend = release;
        try {
          recognition[method]();
        } catch {
          release();
        }
      } else if (method) {
        try { recognition[method](); } catch { /* Already disconnected. */ }
      }
    }
  }, [failRecognition]);

  const clearFollowUp = useCallback(() => {
    followUpTokenRef.current += 1;
    cancelStart();
    if (modeRef.current === "followUp" || modeRef.current === "command")
      endRecognition("abort");
  }, [cancelStart, endRecognition]);

  const interrupt = useCallback(() => {
    clearFollowUp();
    const playback = playbackRef.current;
    playbackRef.current = null;
    playback?.cancel();
    if (mountedRef.current) setSpeaking(false);
  }, [clearFollowUp]);

  const stopSpeaking = useCallback(() => {
    interrupt();
    queueStart("wake");
  }, [interrupt, queueStart]);

  const cancelFollowUp = useCallback(() => {
    clearFollowUp();
    queueStart("wake");
  }, [clearFollowUp, queueStart]);

  const stopListening = useCallback(() => {
    clearFollowUp();
    endRecognition("stop");
    queueStart("wake");
  }, [clearFollowUp, endRecognition, queueStart]);

  const play = useCallback(
    (text: string, next: Mode, options: SpeechOptions = {}) => {
      endRecognition("abort");
      interrupt();
      if (!mountedRef.current || document.hidden) return;
      const followUpToken = followUpTokenRef.current;
      const prefs = preferencesRef.current;
      const afterPlayback = () =>
        queueStart(followUpToken === followUpTokenRef.current ? next : "wake");
      const playbackFailed = () => {
        setError("Speech playback is unavailable. You can still read responses on screen.");
        if (wakeRef.current) afterPlayback();
      };
      if (!prefs.speechEnabled || !provider.available()) {
        afterPlayback();
        return;
      }
      try {
        const parts = planSpeech(text, provider.getVoices(), prefs, options);
        const playback = createPlayback(provider, parts, (result) => {
          if (!mountedRef.current || playbackRef.current !== playback) return;
          playbackRef.current = null;
          setSpeaking(false);
          if (result === "ended") afterPlayback();
          else if (result === "interrupted") queueStart("wake");
          else playbackFailed();
        });
        playbackRef.current = playback;
        setSpeaking(true);
        playback.start();
      } catch {
        interrupt();
        playbackFailed();
      }
    },
    [endRecognition, interrupt, provider, queueStart],
  );

  const beginRecognition = useCallback(
    (mode: Mode) => {
      const standby = mode === "wake";
      const automatic = mode === "followUp" || mode === "command";
      if (
        !mountedRef.current ||
        recognitionRef.current ||
        playbackRef.current ||
        document.hidden ||
        ((standby || mode === "command") && !wakeRef.current)
      )
        return;
      if (closingRef.current) {
        deferredStart.current = mode;
        return;
      }
      const speechWindow = window as SpeechWindow;
      const Constructor =
        speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
      if (!Constructor) {
        failRecognition(
          "Voice recognition is unavailable in this browser. Type your command below.",
        );
        return;
      }
      if (!standby) setError("");
      let recognition: NativeRecognition;
      try {
        recognition = new Constructor();
        recognition.lang = "en-US";
        recognition.continuous = standby;
        recognition.interimResults = false;
      } catch {
        failRecognition("Voice recognition could not start. Type your command below.");
        return;
      }
      recognitionRef.current = recognition;
      modeRef.current = mode;
      // Include engines that are waiting for permission, so the stop button always works.
      setCapture({ mode, started: false });
      const startedAt = Date.now();
      const current = () =>
        mountedRef.current && recognitionRef.current === recognition;
      const resumeStandby = () => {
        if (!wakeRef.current) return;
        // A browser may end even a continuous session. Avoid rapid restart
        // loops when a device or browser refuses to keep the mic open.
        if (standby && Date.now() - startedAt < 2000) shortEnds.current++;
        else shortEnds.current = 0;
        if (shortEnds.current >= 3) {
          failRecognition("Wake listening stopped repeatedly. Tap the mic or type instead.");
          return;
        }
        queueStart("wake", WAKE_RESTART_MS * (1 + shortEnds.current));
      };
      recognition.onstart = () => {
        if (!current()) return;
        setCapture({ mode, started: true });
        if (standby && recognitionTimerRef.current !== null) {
          clearTimeout(recognitionTimerRef.current);
          recognitionTimerRef.current = null;
        }
      };
      recognition.onend = () => {
        if (!current()) return;
        endRecognition();
        resumeStandby();
      };
      recognition.onresult = (event) => {
        if (!current() || document.hidden) return;
        const command = readCommand(event, standby);
        if (command === null) return;
        shortEnds.current = 0;
        // Detach before dispatch. A command can synchronously trigger playback.
        endRecognition("abort");
        if (!command) {
          play(WAKE_PROMPT, "command");
          return;
        }
        setTranscript(command);
        queueStart("wake", WAKE_RESTART_MS);
        onTranscriptRef.current(command);
      };
      recognition.onerror = (event) => {
        if (!current()) return;
        const messages: Record<string, string> = {
          "not-allowed":
            "Microphone access was denied. Allow it in browser settings or type your command below.",
          "service-not-allowed":
            "This browser has disabled voice recognition. Type your command below.",
          "audio-capture":
            "No microphone is available. Connect one or type your command below.",
          "no-speech":
            "I didn’t hear a reply. Tap the microphone or type whenever you’re ready.",
          network:
            "Voice recognition could not connect. Your timers still work; type your command below.",
        };
        endRecognition("abort");
        if (event.error === "no-speech" || event.error === "aborted") {
          if (!wakeRef.current && event.error === "no-speech") setError(messages[event.error]);
          resumeStandby();
          return;
        }
        failRecognition(
          messages[event.error] ??
            "Voice recognition stopped. Tap the microphone or type your command below.",
        );
      };
      recognitionTimerRef.current = setTimeout(
        () => {
          if (!current()) return;
          endRecognition("abort");
          if (standby) {
            failRecognition("Microphone did not start. Check permissions and try again.");
            return;
          }
          if (!wakeRef.current)
            setError(
              "Listening stopped. Tap the microphone or type your reply whenever you’re ready.",
            );
          resumeStandby();
        },
        automatic ? FOLLOW_UP_TIMEOUT_MS : MANUAL_TIMEOUT_MS,
      );
      try {
        recognition.start();
      } catch {
        if (!current()) return;
        endRecognition();
        failRecognition(
          automatic
            ? "Automatic listening was blocked. Tap the microphone or type your reply."
            : "The microphone could not start. Try again or type your command below.",
        );
      }
    },
    [endRecognition, failRecognition, play, queueStart],
  );
  startRecognitionRef.current = beginRecognition;

  const startListening = useCallback(() => {
    // A tap always interrupts speech, including on browsers without recognition.
    interrupt();
    if (modeRef.current === "wake") endRecognition("abort");
    beginRecognition("manual");
  }, [beginRecognition, endRecognition, interrupt]);

  const toggleWake = useCallback(() => {
    wakeRef.current = !wakeRef.current;
    setWakeEnabled(wakeRef.current);
    shortEnds.current = 0;
    setError("");
    interrupt();
    endRecognition("abort");
    if (wakeRef.current) beginRecognition("wake");
  }, [beginRecognition, endRecognition, interrupt]);

  const speak = useCallback(
    (text: string, options: SpeakOptions = {}) =>
      play(text, options.followUp ? "followUp" : "wake", options),
    [play],
  );

  useEffect(() => {
    mountedRef.current = true;
    const loadVoices = () => setVoices(provider.getVoices());
    loadVoices();
    const unsubscribe = provider.watchVoices?.(loadVoices);
    const deactivate = () => {
      interrupt();
      endRecognition("abort");
    };
    const onVisibility = () => {
      if (document.hidden) deactivate();
      else queueStart("wake");
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", deactivate);
    window.addEventListener("pageshow", onVisibility);
    return () => {
      mountedRef.current = false;
      unsubscribe?.();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", deactivate);
      window.removeEventListener("pageshow", onVisibility);
      deactivate();
    };
  }, [endRecognition, interrupt, provider, queueStart]);

  useEffect(() => {
    if (!preferences.speechEnabled) stopSpeaking();
  }, [preferences.speechEnabled, stopSpeaking]);

  // Standby leaves the manual mic button and accountability check-ins available.
  const listening = capture !== null && capture.mode !== "wake";
  let micStatus = wakeEnabled ? "Microphone paused" : "";
  if (speaking) micStatus = "Speaking… tap the mic to interrupt.";
  else if (capture && !capture.started) micStatus = "Starting microphone…";
  else if (capture?.mode === "wake") micStatus = "Listening for “Sobs”";
  else if (capture?.mode === "command") micStatus = "Yes, boss? Listening…";
  else if (listening) micStatus = "Listening… go ahead.";

  return {
    supported,
    wakeEnabled,
    toggleWake,
    micStatus,
    listening,
    speaking,
    transcript,
    error,
    voices,
    startListening,
    stopListening,
    speak,
    stopSpeaking,
    cancelFollowUp,
    clearError: () => setError(""),
  };
}
