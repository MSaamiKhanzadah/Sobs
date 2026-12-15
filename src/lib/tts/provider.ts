import { detectLanguage, locales, type Language } from "./language.ts";
import { speechText } from "./speechText.ts";

// Keep providers independent of the microphone, conversation and browser utterance APIs.
export interface Voice {
  voiceURI: string;
  name: string;
  lang: string;
  localService: boolean;
  default: boolean;
}
export interface SpeechPart {
  text: string;
  lang: string;
  voice?: Voice;
  rate: number;
  pitch: number;
}
export type PlaybackResult = "ended" | "interrupted" | "failed";
export interface Playback {
  start(): void;
  cancel(): void;
}
export interface TtsProvider {
  available(): boolean;
  getVoices(): Voice[];
  watchVoices?(reload: () => void): () => void;
  create(part: SpeechPart, done: (result: PlaybackResult) => void): Playback;
}
export interface SpeechOptions {
  /** Optional pronunciation override. This never replaces the displayed response. */
  spokenText?: string;
  language?: Language;
  /** The Settings sample must audition the chosen voice even when its script differs. */
  previewVoice?: boolean;
}

const family = (voice: Voice) => voice.lang.toLowerCase().split(/[-_]/)[0];

export function chooseVoice(voices: Voice[], language: Language, preferredURI: string, locale: string) {
  let best: Voice | undefined;
  let score = -1;
  for (const voice of voices) {
    if (family(voice) !== language) continue;
    if (preferredURI && voice.voiceURI === preferredURI) return voice;
    // Voice names are hints only. A matching on-device voice wins over a network voice.
    const rank = (voice.localService ? 100 : 0) +
      (/natural|neural|enhanced|premium|high quality/i.test(voice.name) ? 20 : 0) +
      (voice.lang.replace("_", "-").toLowerCase() === locale.toLowerCase() ? 5 : 0) +
      (voice.default ? 2 : 0);
    if (rank > score) {
      best = voice;
      score = rank;
    }
  }
  return best;
}

// Keep a code-switched sentence together. Only change voices at sentence boundaries.
function sentences(input: string) {
  const result: string[] = [];
  const text = input.trim().replace(/\b([ap])\.m\.(?=\s+[a-z])/gi, "$1m");
  for (const sentence of text.split(/(?<=[.!?।؟۔])\s+|\n+/u)) {
    let rest = sentence.trim();
    while (rest.length > 220) {
      const prefix = rest.slice(0, 220);
      const pause = Math.max(prefix.lastIndexOf("; "), prefix.lastIndexOf(", "));
      const split = pause > 80 ? pause + 1 : prefix.lastIndexOf(" ");
      if (split <= 0) break;
      result.push(rest.slice(0, split));
      rest = rest.slice(split).trimStart();
    }
    if (rest) result.push(rest);
  }
  return result;
}

export function planSpeech(
  displayText: string,
  voices: Voice[],
  prefs: { voiceURI: string; speechRate: number },
  options: SpeechOptions = {},
): SpeechPart[] {
  const preferred = prefs.voiceURI ? voices.find((v) => v.voiceURI === prefs.voiceURI) : undefined;
  const familyHint = preferred && family(preferred);
  const hint = familyHint === "hi" || familyHint === "ur" ? familyHint : undefined;
  const parts: SpeechPart[] = [];
  for (const sentence of sentences(options.spokenText ?? displayText)) {
    const preview = options.previewVoice ? preferred : undefined;
    const language = preview ? hint ?? "en" : options.language ?? detectLanguage(sentence, hint);
    let target = language;
    let locale: string = locales[target];
    let voice = preview ?? chooseVoice(voices, target, prefs.voiceURI, locale);
    if (!voice && target !== "en" && !/[\p{Script=Arabic}\p{Script=Devanagari}]/u.test(sentence)) {
      // Shared Roman vocabulary can use either script. Never feed native text to an English-only voice.
      const alternate = target === "hi" ? "ur" : "hi";
      voice = chooseVoice(voices, alternate, prefs.voiceURI, locales[alternate]);
      target = voice ? alternate : "en";
      locale = voice?.lang ?? "en-IN";
      voice ??= chooseVoice(voices, target, prefs.voiceURI, locale);
    }
    const text = speechText(sentence, target);
    const lang = voice?.lang ?? locale;
    const last = parts.at(-1);
    if (last && last.lang === lang && last.text.length + text.length < 220) {
      last.text += " " + text;
      last.pitch = 1;
      continue;
    }
    const speed = prefs.speechRate * (language !== "en" || text.length > 130 ? 0.96 : 1);
    parts.push({
      text, lang, voice,
      rate: Math.min(2, Math.max(0.5, speed)),
      pitch: /[?؟]$/.test(text) ? 1.04 : 1,
    });
  }
  return parts;
}

/** One cancellable reply, including pauses. A stale callback cannot advance a newer reply. */
export function createPlayback(
  provider: TtsProvider,
  parts: SpeechPart[],
  done: (result: PlaybackResult) => void,
): Playback {
  let position = 0;
  let closed = false;
  let active: Playback | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function finish(result: PlaybackResult) {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    done(result);
  }
  function next() {
    if (closed) return;
    const part = parts[position++];
    if (!part) return finish("ended");
    try {
      const segment = provider.create(part, (result) => {
        if (closed || active !== segment) return;
        clearTimeout(timer);
        active = undefined;
        if (result !== "ended" || position === parts.length) return finish(result);
        timer = setTimeout(next, 110);
      });
      active = segment;
      // A lost end event must not leave a stuck microphone or open a command window.
      timer = setTimeout(() => {
        if (closed || active !== segment) return;
        active = undefined;
        segment.cancel();
        finish("interrupted");
      }, 10_000 + (part.text.length * 250) / part.rate);
      segment.start();
    } catch {
      finish("failed");
    }
  }
  return {
    start: next,
    cancel() {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      active?.cancel();
    },
  };
}
