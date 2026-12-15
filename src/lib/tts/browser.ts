import type { TtsProvider } from "./provider.ts";

export const browserTts: TtsProvider = {
  available: () => typeof window !== "undefined" && !!window.speechSynthesis &&
    typeof SpeechSynthesisUtterance !== "undefined",
  getVoices() {
    try {
      return window.speechSynthesis?.getVoices() ?? [];
    } catch {
      return [];
    }
  },
  watchVoices(reload) {
    const synth = window.speechSynthesis;
    synth?.addEventListener?.("voiceschanged", reload);
    return () => synth?.removeEventListener?.("voiceschanged", reload);
  },
  create(part, done) {
    let current: SpeechSynthesisUtterance | undefined;
    const clear = () => {
      if (current) current.onstart = current.onend = current.onerror = null;
      current = undefined;
    };
    function speak(useVoice: boolean) {
      let started = false;
      try {
        const utterance = new SpeechSynthesisUtterance(part.text);
        current = utterance;
        utterance.lang = part.lang.replace("_", "-");
        utterance.rate = part.rate;
        utterance.pitch = part.pitch;
        if (useVoice && part.voice) utterance.voice = part.voice;
        utterance.onstart = () => { started = true; };
        utterance.onend = () => {
          if (current !== utterance) return;
          clear();
          done("ended");
        };
        utterance.onerror = ({ error }) => {
          if (current !== utterance) return;
          clear();
          if (error === "interrupted" || error === "canceled") return done("interrupted");
          // A removed voice can still be in the browser's list. Retry unpinned
          // only before any audio started, never replay a partially spoken reply.
          if (!started && useVoice && (error === "voice-unavailable" || error === "language-unavailable"))
            return speak(false);
          done("failed");
        };
        window.speechSynthesis.speak(utterance);
      } catch {
        clear();
        if (useVoice && !started) return speak(false);
        done("failed");
      }
    }
    return {
      start: () => speak(Boolean(part.voice)),
      cancel() {
        clear();
        try { window.speechSynthesis.cancel(); } catch { /* Keep the text fallback. */ }
      },
    };
  },
};
