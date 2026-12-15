import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createElement, act } from "react";
import { build, stop } from "esbuild";
import { JSDOM } from "jsdom";
import { defaultPreferences } from "../src/lib/storage.ts";
import type { Preferences } from "../src/types";

test("native speech sessions are bounded, interruptible, and deliver each command once", async (t) => {
  const output = path.resolve("artifacts/speech-test-hook.mjs");
  await mkdir(path.dirname(output), { recursive: true });
  try {
    const result = await build({
      entryPoints: [path.resolve("src/hooks/useSpeech.ts")],
      bundle: true,
      write: false,
      platform: "node",
      format: "esm",
      packages: "external",
      tsconfigRaw: {},
      outfile: output,
      logLevel: "silent",
    });
    await writeFile(output, result.outputFiles[0].contents);
  } finally {
    stop();
  }
  const dom = new JSDOM(
    '<!doctype html><html><body><div id="root"></div></body></html>',
    { url: "http://localhost:5173", pretendToBeVisual: true },
  );
  const browser = dom.window;
  for (const key of ["window", "document", "navigator", "HTMLElement", "Event"])
    Object.defineProperty(globalThis, key, {
      value: key === "window" ? browser : browser[key],
      configurable: true,
      writable: true,
    });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  class Recognition {
    static instances: Recognition[] = [];
    static failStart = false;
    static failConstructor = false;
    static stallStart = false;
    lang = "";
    continuous = true;
    interimResults = true;
    onstart: (() => void) | null = null;
    onend: (() => void) | null = null;
    onerror: ((event: { error: string }) => void) | null = null;
    onresult: ((event: { resultIndex?: number; results: unknown[] }) => void) | null = null;
    stopped = false;
    aborted = false;
    constructor() {
      if (Recognition.failConstructor) throw new Error("not supported");
      Recognition.instances.push(this);
    }
    start() {
      if (Recognition.failStart) throw new Error("gesture required");
      if (!Recognition.stallStart) this.onstart?.();
    }
    stop() {
      this.stopped = true;
      this.onend?.();
    }
    abort() {
      this.aborted = true;
      this.onend?.();
    }
  }
  class Utterance {
    text: string;
    lang = "";
    rate = 1;
    voice: unknown;
    onstart: (() => void) | null = null;
    onend: (() => void) | null = null;
    onerror: ((event: { error: string }) => void) | null = null;
    constructor(text: string) {
      this.text = text;
    }
  }
  const utterances: Utterance[] = [];
  const selectedVoice = {
    voiceURI: "local-english",
    lang: "en-IN",
    name: "Local English",
    localService: true,
  };
  let voiceList = [selectedVoice];
  let audioPlaying = false;
  let failSpeech = false;
  let delayStart = false;
  let cancelCount = 0;
  const voiceListeners = new Set<() => void>();
  const synthesis = {
    getVoices: () => voiceList,
    addEventListener: (_: string, callback: () => void) =>
      voiceListeners.add(callback),
    removeEventListener: (_: string, callback: () => void) =>
      voiceListeners.delete(callback),
    speak: (utterance: Utterance) => {
      if (failSpeech) throw new Error("audio unavailable");
      utterances.push(utterance);
      if (delayStart) return;
      audioPlaying = true;
      utterance.onstart?.();
    },
    cancel: () => {
      cancelCount++;
      audioPlaying = false;
    },
  };
  Object.defineProperty(browser, "SpeechRecognition", {
    value: Recognition,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(browser, "speechSynthesis", {
    value: synthesis,
    configurable: true,
  });
  Object.defineProperty(globalThis, "SpeechSynthesisUtterance", {
    value: Utterance,
    configurable: true,
  });

  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  let clock = 0,
    nextTimer = 1;
  const timers = new Map<number, { at: number; callback: () => void }>();
  globalThis.setTimeout = ((callback: () => void, delay = 0) => {
    const id = nextTimer++;
    timers.set(id, { at: clock + delay, callback });
    return id;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id: number) => {
    timers.delete(id);
  }) as typeof clearTimeout;
  const advance = (ms: number) => {
    const until = clock + ms;
    while (true) {
      const next = [...timers]
        .filter(([, timer]) => timer.at <= until)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      clock = next[1].at;
      timers.delete(next[0]);
      next[1].callback();
    }
    clock = until;
  };
  const latestRecognition = () => Recognition.instances.at(-1)!;
  const latestUtterance = () => utterances.at(-1)!;
  const finishSpeech = () => {
    audioPlaying = false;
    latestUtterance().onend?.();
  };
  const transcripts: string[] = [];
  const { useSpeech } = await import(pathToFileURL(output).href);
  const { createRoot } = await import("react-dom/client");
  let prefs: Preferences = {
    ...defaultPreferences,
    voiceURI: selectedVoice.voiceURI,
    speechRate: 1.2,
  };
  let api: ReturnType<typeof useSpeech>;
  function Harness() {
    api = useSpeech(prefs, (text: string) => transcripts.push(text));
    return null;
  }
  const root = createRoot(document.getElementById("root")!);
  const render = async () => {
    await act(async () => {
      root.render(createElement(Harness));
    });
  };
  const call = async (run: () => void) => {
    await act(async () => run());
  };
  await render();
  try {
    await t.test(
      "a final result is delivered exactly once and remains visible",
      async () => {
        await call(() => api.startListening());
        const recognition = latestRecognition();
        assert.equal(api.listening, true);
        assert.equal(recognition.continuous, false);
        assert.equal(recognition.interimResults, false);
        const deliver = recognition.onresult!;
        await call(() => {
          deliver({
            results: [
              Object.assign([{ transcript: "Start Python for 30 minutes" }], {
                isFinal: true,
              }),
            ],
          });
          deliver({
            results: [
              Object.assign([{ transcript: "Start Python for 30 minutes" }], {
                isFinal: true,
              }),
            ],
          });
        });
        assert.deepEqual(transcripts, ["Start Python for 30 minutes"]);
        assert.equal(api.transcript, transcripts[0]);
        assert.equal(api.listening, false);
        assert.equal(recognition.aborted, true);
      },
    );

    await t.test(
      "questions wait for speech completion, listen once, then time out after eight seconds",
      async () => {
        const before = Recognition.instances.length;
        await call(() =>
          api.speak("How long would you like to study?", { followUp: true }),
        );
        assert.equal(api.speaking, true);
        assert.equal(latestUtterance().voice, selectedVoice);
        assert.equal(latestUtterance().rate, 1.2);
        await call(() => advance(10_000));
        assert.equal(
          Recognition.instances.length,
          before,
          "Recognition must not start while speech is playing",
        );
        await call(finishSpeech);
        assert.equal(api.speaking, false);
        await call(() => advance(150));
        assert.equal(Recognition.instances.length, before + 1);
        assert.equal(api.listening, true);
        await call(() => advance(7_999));
        assert.equal(api.listening, true);
        await call(() => advance(1));
        assert.equal(api.listening, false);
        assert.equal(latestRecognition().aborted, true);
        assert.match(api.error, /Listening stopped/);
        await call(() => advance(60_000));
        assert.equal(
          Recognition.instances.length,
          before + 1,
          "Timeout never restarts listening",
        );
      },
    );

    await t.test(
      "tapping the microphone interrupts speech and invalidates stale end events",
      async () => {
        await call(() => api.speak("How long?", { followUp: true }));
        const staleEnd = latestUtterance().onend!;
        const before = Recognition.instances.length;
        const beforeCancel = cancelCount;
        await call(() => api.startListening());
        assert.ok(cancelCount > beforeCancel);
        assert.equal(audioPlaying, false);
        assert.equal(api.speaking, false);
        assert.equal(api.listening, true);
        await call(() => {
          staleEnd();
          advance(200);
        });
        assert.equal(
          Recognition.instances.length,
          before + 1,
          "An interrupted utterance cannot queue another recognizer",
        );
        await call(() => api.stopListening());
      },
    );

    await t.test(
      "Stop Speaking cancels both queued speech and pending follow-up listening",
      async () => {
        await call(() => api.speak("How long?", { followUp: true }));
        const staleEnd = latestUtterance().onend!;
        await call(() => api.stopSpeaking());
        const before = Recognition.instances.length;
        await call(() => {
          staleEnd();
          advance(60_000);
        });
        assert.equal(api.speaking, false);
        assert.equal(Recognition.instances.length, before);
        await call(() => api.speak("How long?", { followUp: true }));
        await call(finishSpeech);
        await call(() => api.stopSpeaking());
        await call(() => advance(200));
        assert.equal(
          Recognition.instances.length,
          before,
          "Already queued automatic activation is canceled too",
        );
      },
    );

    await t.test(
      "speech aborts recognition first and ignores any late captured commands",
      async () => {
        await call(() => api.startListening());
        const recognition = latestRecognition();
        const staleResult = recognition.onresult!;
        const before = transcripts.length;
        await call(() => api.speak("Paused."));
        assert.equal(recognition.aborted, true);
        assert.equal(api.listening, false);
        await call(() =>
          staleResult({ results: [[{ transcript: "Start duplicate timer" }]] }),
        );
        assert.equal(transcripts.length, before);
        await call(() => api.stopSpeaking());
      },
    );

    await t.test(
      "permission errors release a session so manual retry works",
      async () => {
        await call(() => api.startListening());
        await call(() =>
          latestRecognition().onerror?.({ error: "not-allowed" }),
        );
        assert.equal(api.listening, false);
        assert.match(api.error, /denied/);
        const before = Recognition.instances.length;
        await call(() => advance(60_000));
        assert.equal(
          Recognition.instances.length,
          before,
          "Permission failures do not retry",
        );
        await call(() => api.startListening());
        assert.equal(api.listening, true);
        await call(() => api.stopListening());
      },
    );

    await t.test(
      "blocked automatic starts, constructor failures, and pending permission can be stopped",
      async () => {
        Recognition.failStart = true;
        await call(() => api.speak("How long?", { followUp: true }));
        await call(finishSpeech);
        await call(() => advance(150));
        assert.equal(api.listening, false);
        assert.match(api.error, /Automatic listening was blocked/);
        Recognition.failStart = false;
        Recognition.failConstructor = true;
        await call(() => api.startListening());
        assert.match(api.error, /could not start/);
        Recognition.failConstructor = false;
        Recognition.stallStart = true;
        await call(() => api.startListening());
        assert.equal(api.listening, true);
        const recognition = latestRecognition();
        await call(() => api.stopListening());
        assert.equal(recognition.stopped, true);
        assert.equal(api.listening, false);
        Recognition.stallStart = false;
      },
    );

    await t.test(
      "speech-disabled questions can listen once and unsupported browsers keep text fallback",
      async () => {
        prefs = { ...prefs, speechEnabled: false };
        await render();
        const before = utterances.length;
        await call(() => api.speak("How long?", { followUp: true }));
        await call(() => advance(150));
        assert.equal(utterances.length, before);
        assert.equal(api.listening, true);
        await call(() => api.stopListening());
        browser.SpeechRecognition = undefined;
        await render();
        assert.equal(api.supported, false);
        await call(() => api.startListening());
        assert.equal(api.listening, false);
        assert.match(api.error, /unavailable.*Type your command/);
        browser.SpeechRecognition = Recognition;
        prefs = { ...prefs, speechEnabled: true };
        await render();
      },
    );

    await t.test(
      "playback failures and preference changes do not leave speech stuck",
      async () => {
        failSpeech = true;
        await call(() => api.speak("Paused."));
        assert.equal(api.speaking, false);
        assert.match(api.error, /Speech playback is unavailable/);
        failSpeech = false;
        await call(() => api.speak("How long?", { followUp: true }));
        prefs = { ...prefs, speechEnabled: false };
        await render();
        assert.equal(api.speaking, false);
        const before = Recognition.instances.length;
        await call(() => advance(20_000));
        assert.equal(Recognition.instances.length, before);
        prefs = { ...prefs, speechEnabled: true };
        await render();
      },
    );

    await t.test(
      "hidden pages stop media and never restart it on becoming visible",
      async () => {
        await call(() => api.startListening());
        const recognition = latestRecognition();
        Object.defineProperty(document, "hidden", {
          value: true,
          configurable: true,
        });
        await call(() =>
          document.dispatchEvent(new browser.Event("visibilitychange")),
        );
        assert.equal(recognition.aborted, true);
        assert.equal(api.listening, false);
        Object.defineProperty(document, "hidden", {
          value: false,
          configurable: true,
        });
        const before = Recognition.instances.length;
        await call(() => {
          document.dispatchEvent(new browser.Event("visibilitychange"));
          advance(20_000);
        });
        assert.equal(Recognition.instances.length, before);
      },
    );

    const final = (transcript: string) => Object.assign([{ transcript }], { isFinal: true });
    const hear = (text: string) =>
      call(() => latestRecognition().onresult!({ results: [final(text)] }));

    await t.test("wake mode ignores ambient audio, old results and late callbacks", async () => {
      const before = transcripts.length;
      const spoken = utterances.length;
      await call(api.toggleWake);
      const wake = latestRecognition();
      assert.equal(wake.continuous, true);
      const deliver = wake.onresult!;
      await call(() => {
        advance(60_000);
        deliver({ results: [Object.assign([{ transcript: "Sobs" }], { isFinal: false })] });
        deliver({ resultIndex: 1, results: [final("Sobs"), final("start timer")] });
        deliver({ results: [final("someone sobs"), final("Sobsidian"), final("Yes, boss?")] });
      });
      assert.equal(utterances.length, spoken);
      assert.equal(transcripts.length, before);
      assert.equal(api.transcript, transcripts.at(-1));
      await hear("Hey, SOBS.");
      assert.equal(latestUtterance().text, "Yes, boss?");
      assert.equal(wake.aborted, true);
      await call(() => {
        deliver({ results: [final("Sobs, pause")] });
        advance(1_000);
      });
      assert.equal(latestRecognition(), wake);
      await call(finishSpeech);
      await call(() => advance(150));
      assert.equal(latestRecognition().continuous, false);
      await call(() => advance(8_500));
      assert.equal(latestRecognition().continuous, true);
      assert.equal(transcripts.length, before);
      await call(() => latestRecognition().onresult!({
        results: [final("Sobs"), final("start reading for ten minutes")],
      }));
      assert.deepEqual(transcripts.slice(before), ["start reading for ten minutes"]);
      await call(api.toggleWake);
      const count = Recognition.instances.length;
      await call(() => advance(10_000));
      assert.equal(Recognition.instances.length, count);
    });

    await t.test("manual takeover waits for native disconnect and can interrupt the prompt", async () => {
      await call(api.toggleWake);
      const wake = latestRecognition();
      wake.abort = () => { wake.aborted = true; };
      await call(api.startListening);
      assert.equal(wake.aborted, true);
      assert.equal(latestRecognition(), wake);
      await call(() => wake.onend!());
      assert.equal(latestRecognition().continuous, false);
      await hear("Pause");
      assert.equal(transcripts.at(-1), "Pause");
      await call(() => advance(500));
      await hear("Sobs");
      const late = latestUtterance().onend!;
      await call(api.startListening);
      const manual = latestRecognition();
      await call(() => { late(); advance(500); });
      assert.equal(latestRecognition(), manual);
      assert.equal(audioPlaying, false);
      await call(api.stopListening);
      await call(() => advance(500));
      assert.equal(latestRecognition().continuous, true);
      await call(api.toggleWake);
    });

    await t.test("a missing playback end event or a late prompt cannot open a command window", async () => {
      await call(api.toggleWake);
      await hear("Sobs");
      const stale = latestUtterance().onend!;
      await call(() => advance(30_000));
      assert.equal(audioPlaying, false);
      assert.equal(latestRecognition().continuous, true);
      const count = transcripts.length;
      await hear("Start a timer for ten minutes");
      assert.equal(transcripts.length, count);
      await hear("Sobs");
      const interrupted = latestUtterance().onend!;
      await call(api.toggleWake);
      const before = Recognition.instances.length;
      await call(() => {
        stale();
        interrupted();
        advance(30_000);
      });
      assert.equal(Recognition.instances.length, before);
      assert.equal(api.wakeEnabled, false);
    });

    await t.test("visibility, silence and disconnects recover only with opt-in", async () => {
      await call(api.toggleWake);
      const first = latestRecognition();
      const visibility = (hidden: boolean) => call(() => {
        Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
        document.dispatchEvent(new browser.Event("visibilitychange"));
        advance(2_000);
      });
      await visibility(true);
      assert.equal(first.aborted, true);
      assert.equal(latestRecognition(), first);
      await visibility(false);
      assert.notEqual(latestRecognition(), first);
      const second = latestRecognition();
      await call(() => {
        second.onerror!({ error: "no-speech" });
        advance(2_000);
      });
      assert.notEqual(latestRecognition(), second);
      await call(() => {
        latestRecognition().onend!();
        advance(2_000);
        latestRecognition().onend!();
        advance(2_000);
      });
      assert.equal(api.wakeEnabled, false);
      assert.match(api.error, /repeatedly/);
      await visibility(true);
      const count = Recognition.instances.length;
      await visibility(false);
      assert.equal(Recognition.instances.length, count);
    });

    await t.test("permission and device failures disarm wake listening without retrying", async () => {
      for (const error of ["not-allowed", "service-not-allowed", "audio-capture", "network"]) {
        await call(api.toggleWake);
        const failed = latestRecognition();
        await call(() => { failed.onerror!({ error }); advance(60_000); });
        assert.equal(latestRecognition(), failed);
        assert.equal(api.wakeEnabled, false);
        assert.ok(api.error);
      }
      await call(api.startListening);
      assert.equal(api.listening, true);
      await call(api.stopListening);
    });

    await t.test("muted wake prompt switches to a bounded command and off cancels it", async () => {
      prefs = { ...prefs, speechEnabled: false };
      await render();
      const spoken = utterances.length;
      await call(api.toggleWake);
      await hear("Sobs");
      await call(() => advance(150));
      assert.equal(utterances.length, spoken);
      assert.match(api.micStatus, /Yes, boss/);
      const active = latestRecognition();
      await call(api.toggleWake);
      await call(() => advance(20_000));
      assert.equal(active.aborted, true);
      assert.equal(latestRecognition(), active);
      prefs = { ...prefs, speechEnabled: true };
      await render();
    });

    await t.test("voice list updates and multiple languages share one microphone exclusion window", async () => {
      const hindi = { ...selectedVoice, voiceURI: "local-hindi", lang: "hi-IN" };
      const urdu = { ...selectedVoice, voiceURI: "local-urdu", lang: "ur-IN" };
      await call(() => {
        voiceList = [selectedVoice, hindi, urdu];
        for (const listener of voiceListeners) listener();
      });
      assert.deepEqual(api.voices, voiceList);
      await call(api.toggleWake);
      const wake = latestRecognition();
      const before = utterances.length;
      await call(() => api.speak("Ready. अभी क्या कर रहे हो? آپ ٹھیک ہیں؟", { followUp: true }));
      assert.equal(wake.aborted, true);
      assert.equal(latestUtterance().voice, selectedVoice);
      const stale = latestUtterance().onend!;
      await call(finishSpeech);
      assert.equal(api.speaking, true);
      await call(() => advance(110));
      assert.equal(latestUtterance().voice, hindi);
      await call(() => { stale(); advance(550); });
      assert.equal(latestRecognition(), wake);
      assert.equal(utterances.length, before + 2);
      await call(finishSpeech);
      await call(() => advance(110));
      assert.equal(latestUtterance().voice, urdu);
      assert.equal(latestUtterance().lang, "ur-IN");
      assert.equal(latestRecognition(), wake);
      await call(finishSpeech);
      assert.equal(api.speaking, false);
      await call(() => advance(150));
      assert.equal(latestRecognition().continuous, false);
      assert.equal(api.listening, true);
      await call(api.toggleWake);
    });

    await t.test("interrupting between languages cancels queued audio and stale follow-ups", async () => {
      await call(() => api.speak("Ready. Abhi kya kar rahe ho?", { followUp: true }));
      const count = utterances.length;
      const late = latestUtterance().onend!;
      await call(finishSpeech);
      await call(() => advance(50));
      await call(api.startListening);
      const manual = latestRecognition();
      await call(() => { late(); advance(500); });
      assert.equal(utterances.length, count);
      assert.equal(latestRecognition(), manual);
      assert.equal(api.speaking, false);
      assert.equal(api.listening, true);
      await call(api.stopListening);
    });

    await t.test("a removed voice falls back once before startup without duplicate playback or mic starts", async () => {
      delayStart = true;
      const count = utterances.length;
      const captures = Recognition.instances.length;
      await call(() => api.speak("Displayed text", { spokenText: "अभी क्या कर रहे हो?", followUp: true }));
      const initial = latestUtterance();
      const stale = initial.onend!;
      assert.equal(initial.voice, voiceList[1]);
      delayStart = false;
      await call(() => initial.onerror!({ error: "voice-unavailable" }));
      assert.equal(utterances.length, count + 2);
      assert.equal(latestUtterance().text, initial.text);
      assert.equal(latestUtterance().voice, undefined);
      assert.equal(latestUtterance().lang, "hi-IN");
      await call(() => { stale(); advance(500); });
      assert.equal(Recognition.instances.length, captures);
      await call(finishSpeech);
      await call(() => advance(150));
      assert.equal(Recognition.instances.length, captures + 1);
      await call(api.stopListening);
      await call(() => api.speak("Play once."));
      await call(() => latestUtterance().onerror!({ error: "voice-unavailable" }));
      assert.equal(utterances.length, count + 3, "Started speech must never be replayed");
      assert.equal(api.speaking, false);
      audioPlaying = false;
    });

    await t.test(
      "unmount invalidates pending audio callbacks and releases listeners",
      async () => {
        voiceList = [];
        await call(() => {
          for (const listener of voiceListeners) listener();
        });
        assert.deepEqual(api.voices, []);
        await call(() => api.speak("How long?", { followUp: true }));
        const staleEnd = latestUtterance().onend!;
        await call(() => root.unmount());
        const before = Recognition.instances.length;
        staleEnd();
        advance(20_000);
        assert.equal(Recognition.instances.length, before);
        assert.equal(voiceListeners.size, 0);
      },
    );
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
    browser.close();
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  }
});
