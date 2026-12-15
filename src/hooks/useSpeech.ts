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
export interface SpeakOptions {
  followUp?: boolean;
}

/** One bounded recognition session per tap or answered question. No wake word or background loop. */
export function useSpeech(
  preferences: Preferences,
  onTranscript: (text: string) => void,
) {
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [error, setError] = useState("");
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const mountedRef = useRef(true);
  const recognitionRef = useRef<NativeRecognition | null>(null);
  const recognitionAutomaticRef = useRef(false);
  const recognitionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const followUpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const followUpTokenRef = useRef(0);
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const speechTokenRef = useRef(0);
  const startRecognitionRef = useRef<(automatic: boolean) => void>(() => {});
  const onTranscriptRef = useRef(onTranscript);
  const preferencesRef = useRef(preferences);
  onTranscriptRef.current = onTranscript;
  preferencesRef.current = preferences;
  const browser =
    typeof window === "undefined" ? undefined : (window as SpeechWindow);
  const supported = Boolean(
    browser?.SpeechRecognition || browser?.webkitSpeechRecognition,
  );

  const endRecognition = useCallback((method?: "stop" | "abort") => {
    if (recognitionTimerRef.current !== null)
      clearTimeout(recognitionTimerRef.current);
    recognitionTimerRef.current = null;
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    recognitionAutomaticRef.current = false;
    if (recognition) {
      recognition.onstart =
        recognition.onend =
        recognition.onresult =
        recognition.onerror =
          null;
      if (method) {
        try {
          recognition[method]();
        } catch {
          /* Some engines throw after ending themselves. */
        }
      }
    }
    if (mountedRef.current) setListening(false);
  }, []);

  const cancelFollowUp = useCallback(() => {
    followUpTokenRef.current += 1;
    if (followUpTimerRef.current !== null)
      clearTimeout(followUpTimerRef.current);
    followUpTimerRef.current = null;
    if (recognitionAutomaticRef.current) endRecognition("abort");
  }, [endRecognition]);

  const stopSpeaking = useCallback(() => {
    cancelFollowUp();
    speechTokenRef.current += 1;
    const utterance = utteranceRef.current;
    utteranceRef.current = null;
    if (utterance)
      utterance.onstart = utterance.onend = utterance.onerror = null;
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        /* Text responses remain usable. */
      }
    }
    if (mountedRef.current) setSpeaking(false);
  }, [cancelFollowUp]);

  const stopListening = useCallback(() => {
    cancelFollowUp();
    endRecognition("stop");
  }, [cancelFollowUp, endRecognition]);

  const beginRecognition = useCallback(
    (automatic: boolean) => {
      if (!mountedRef.current || recognitionRef.current || document.hidden)
        return;
      const speechWindow = window as SpeechWindow;
      const Constructor =
        speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
      if (!Constructor) {
        setError(
          "Voice recognition is unavailable in this browser. Type your command below.",
        );
        return;
      }
      setError("");
      let recognition: NativeRecognition;
      try {
        recognition = new Constructor();
      } catch {
        setError("Voice recognition could not start. Type your command below.");
        return;
      }
      recognition.lang = "en-US";
      recognition.continuous = false;
      recognition.interimResults = false;
      recognitionRef.current = recognition;
      recognitionAutomaticRef.current = automatic;
      // Include engines that are waiting for permission, so the stop button always works.
      setListening(true);
      let delivered = false;
      const current = () =>
        mountedRef.current && recognitionRef.current === recognition;
      recognition.onstart = () => {
        if (current()) setListening(true);
      };
      recognition.onend = () => {
        if (current()) endRecognition();
      };
      recognition.onresult = (event) => {
        if (!current() || delivered) return;
        for (
          let index = event.resultIndex ?? 0;
          index < event.results.length;
          index++
        ) {
          const result = event.results[index];
          if (result?.isFinal === false) continue;
          const text = result?.[0]?.transcript?.trim();
          if (!text) continue;
          delivered = true;
          setTranscript(text);
          // Detach before dispatch: a command can synchronously make the assistant speak.
          endRecognition("abort");
          onTranscriptRef.current(text);
          return;
        }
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
        if (event.error !== "aborted")
          setError(
            messages[event.error] ??
              "Voice recognition stopped. Tap the microphone or type your command below.",
          );
      };
      recognitionTimerRef.current = setTimeout(
        () => {
          if (!current()) return;
          endRecognition("abort");
          setError(
            "Listening stopped. Tap the microphone or type your reply whenever you’re ready.",
          );
        },
        automatic ? FOLLOW_UP_TIMEOUT_MS : MANUAL_TIMEOUT_MS,
      );
      try {
        recognition.start();
      } catch {
        if (!current()) return;
        endRecognition("abort");
        setError(
          automatic
            ? "Automatic listening was blocked. Tap the microphone or type your reply."
            : "The microphone could not start. Try again or type your command below.",
        );
      }
    },
    [endRecognition],
  );
  startRecognitionRef.current = beginRecognition;

  const startListening = useCallback(() => {
    // A tap always interrupts speech, including on browsers without recognition.
    stopSpeaking();
    beginRecognition(false);
  }, [beginRecognition, stopSpeaking]);

  const queueFollowUp = useCallback((token: number) => {
    if (!mountedRef.current || token !== followUpTokenRef.current) return;
    followUpTimerRef.current = setTimeout(() => {
      followUpTimerRef.current = null;
      if (
        mountedRef.current &&
        token === followUpTokenRef.current &&
        !utteranceRef.current &&
        !document.hidden
      ) {
        startRecognitionRef.current(true);
      }
    }, AFTER_SPEECH_MS);
  }, []);

  const speak = useCallback(
    (text: string, options: SpeakOptions = {}) => {
      endRecognition("abort");
      stopSpeaking();
      const token = speechTokenRef.current;
      const followUpToken = followUpTokenRef.current;
      const prefs = preferencesRef.current;
      if (!mountedRef.current || document.hidden) return;
      if (
        !prefs.speechEnabled ||
        !("speechSynthesis" in window) ||
        typeof SpeechSynthesisUtterance === "undefined"
      ) {
        if (options.followUp) queueFollowUp(followUpToken);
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
        setError(
          "Speech playback is unavailable. You can still read every response on screen.",
        );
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
        utteranceRef.current = null;
        utterance.onstart = utterance.onend = utterance.onerror = null;
        setSpeaking(false);
        if (options.followUp) queueFollowUp(followUpToken);
      };
      utterance.onerror = (event) => {
        if (!current()) return;
        utteranceRef.current = null;
        utterance.onstart = utterance.onend = utterance.onerror = null;
        setSpeaking(false);
        if (event.error !== "interrupted" && event.error !== "canceled")
          setError(
            "Speech playback is unavailable. Tap the microphone or type your reply.",
          );
      };
      try {
        window.speechSynthesis.speak(utterance);
      } catch {
        if (!current()) return;
        utteranceRef.current = null;
        utterance.onstart = utterance.onend = utterance.onerror = null;
        setSpeaking(false);
        setError(
          "Speech playback is unavailable. Tap the microphone or type your reply.",
        );
      }
    },
    [endRecognition, queueFollowUp, stopSpeaking],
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
      stopSpeaking();
      endRecognition("abort");
    };
    const onVisibility = () => {
      if (document.hidden) deactivate();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", deactivate);
    return () => {
      mountedRef.current = false;
      synthesis?.removeEventListener?.("voiceschanged", loadVoices);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", deactivate);
      deactivate();
    };
  }, [endRecognition, stopSpeaking]);

  useEffect(() => {
    if (!preferences.speechEnabled) stopSpeaking();
  }, [preferences.speechEnabled, stopSpeaking]);

  return {
    supported,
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
