import { useCallback, useEffect, useRef, useState } from "react";
import type { Preferences } from "../types";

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
export interface SpeakOptions {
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
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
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
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const playbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const speechTokenRef = useRef(0);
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
      utteranceRef.current ||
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

  const releaseSpeech = useCallback(() => {
    if (playbackTimer.current !== null) clearTimeout(playbackTimer.current);
    playbackTimer.current = null;
    const utterance = utteranceRef.current;
    utteranceRef.current = null;
    if (utterance)
      utterance.onstart = utterance.onend = utterance.onerror = null;
    if (mountedRef.current) setSpeaking(false);
  }, []);

  const interrupt = useCallback(() => {
    clearFollowUp();
    speechTokenRef.current += 1;
    releaseSpeech();
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        /* Text responses remain usable. */
      }
    }
  }, [clearFollowUp, releaseSpeech]);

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
    (text: string, next: Mode) => {
      endRecognition("abort");
      interrupt();
      const token = speechTokenRef.current;
      const followUpToken = followUpTokenRef.current;
      const prefs = preferencesRef.current;
      if (!mountedRef.current || document.hidden) return;
      const afterPlayback = () => {
        queueStart(followUpToken === followUpTokenRef.current ? next : "wake");
      };
      const playbackFailed = () => {
        releaseSpeech();
        setError("Speech playback is unavailable. You can still read responses on screen.");
        if (wakeRef.current) afterPlayback();
      };
      if (
        !prefs.speechEnabled ||
        !("speechSynthesis" in window) ||
        typeof SpeechSynthesisUtterance === "undefined"
      ) {
        afterPlayback();
        return;
      }
      let utterance: SpeechSynthesisUtterance;
      try {
        utterance = new SpeechSynthesisUtterance(text);
        const selected = window.speechSynthesis
          .getVoices()
          .find((voice) => voice.voiceURI === prefs.voiceURI);
        if (selected) utterance.voice = selected;
        utterance.lang = selected?.lang ?? "en-US";
        utterance.rate = Math.min(2, Math.max(0.5, prefs.speechRate));
      } catch {
        playbackFailed();
        return;
      }
      utteranceRef.current = utterance;
      setSpeaking(true);
      const current = () =>
        mountedRef.current &&
        utteranceRef.current === utterance &&
        speechTokenRef.current === token;
      utterance.onstart = () => {
        if (current()) setSpeaking(true);
      };
      utterance.onend = () => {
        if (!current()) return;
        releaseSpeech();
        afterPlayback();
      };
      utterance.onerror = (event) => {
        if (!current()) return;
        if (event.error === "interrupted" || event.error === "canceled") {
          releaseSpeech();
          queueStart("wake");
        } else {
          playbackFailed();
        }
      };
      // Some engines can drop the end event on interruption. Cancel playback
      // before rearming and never treat that interruption as a command prompt.
      if (wakeRef.current) {
        playbackTimer.current = setTimeout(() => {
          if (current()) stopSpeaking();
        }, 10_000 + (text.length * 250) / utterance.rate);
      }
      try {
        window.speechSynthesis.speak(utterance);
      } catch {
        if (current()) playbackFailed();
      }
    },
    [endRecognition, interrupt, queueStart, releaseSpeech, stopSpeaking],
  );

  const beginRecognition = useCallback(
    (mode: Mode) => {
      const standby = mode === "wake";
      const automatic = mode === "followUp" || mode === "command";
      if (
        !mountedRef.current ||
        recognitionRef.current ||
        utteranceRef.current ||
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
      play(text, options.followUp ? "followUp" : "wake"),
    [play],
  );

  useEffect(() => {
    mountedRef.current = true;
    const synthesis = window.speechSynthesis;
    const loadVoices = () => {
      try {
        setVoices(synthesis?.getVoices() ?? []);
      } catch {
        setVoices([]);
      }
    };
    loadVoices();
    synthesis?.addEventListener?.("voiceschanged", loadVoices);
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
      synthesis?.removeEventListener?.("voiceschanged", loadVoices);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", deactivate);
      window.removeEventListener("pageshow", onVisibility);
      deactivate();
    };
  }, [endRecognition, interrupt, queueStart]);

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
