import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createElement, act } from "react";
import { build, stop } from "esbuild";
import { JSDOM } from "jsdom";
import { indexedDB, IDBKeyRange } from "fake-indexeddb";
import { startScheduledActivity } from "../src/lib/timer.ts";
import { getConfirmedDay, getPendingReports } from "../src/lib/tracking.ts";
import {
  defaultPreferences,
  emptyData,
  loadData,
  loadPreferences,
  saveData,
  savePreferences,
} from "../src/lib/storage.ts";
import {
  localDate,
  makeSchedule,
  dateAt,
  getDailyPlan,
  occurrencesForDate,
  shiftDate,
  timeOf,
} from "../src/lib/schedule.ts";

/** DOM integration only: this does not automate or replace a real browser rendering check. */
test("the real React app connects text commands, IndexedDB, schedules, history, and preferences", async (t) => {
  const output = path.resolve("artifacts/dom-test-app.mjs");
  await mkdir(path.dirname(output), { recursive: true });
  try {
    const bundled = await build({
      entryPoints: [path.resolve("src/App.tsx")],
      bundle: true,
      write: false,
      platform: "node",
      format: "esm",
      packages: "external",
      loader: { ".css": "empty" },
      tsconfigRaw: { compilerOptions: { jsx: "react-jsx" } },
      outfile: output,
      logLevel: "silent",
    });
    await writeFile(output, bundled.outputFiles[0].contents);
  } finally {
    stop();
  }

  const dom = new JSDOM(
    '<!doctype html><html><body><div id="root"></div></body></html>',
    { url: "http://localhost:5173", pretendToBeVisual: true },
  );
  const window = dom.window;
  for (const key of [
    "window",
    "document",
    "navigator",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLSelectElement",
    "HTMLDialogElement",
    "Event",
    "MouseEvent",
    "KeyboardEvent",
    "MutationObserver",
    "localStorage",
  ]) {
    Object.defineProperty(globalThis, key, {
      value: key === "window" ? window : window[key],
      configurable: true,
      writable: true,
    });
  }
  Object.defineProperty(globalThis, "indexedDB", {
    value: indexedDB,
    configurable: true,
  });
  Object.defineProperty(globalThis, "IDBKeyRange", {
    value: IDBKeyRange,
    configurable: true,
  });
  Object.defineProperty(window, "indexedDB", { value: indexedDB });
  const matchMedia = () => ({
    matches: false,
    media: "",
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent() {
      return true;
    },
  });
  Object.defineProperty(globalThis, "matchMedia", {
    value: matchMedia,
    configurable: true,
  });
  Object.defineProperty(window, "matchMedia", { value: matchMedia });
  window.HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  window.HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const realNow = Date.now;
  let clock = realNow();
  Date.now = () => clock;
  const { createRoot } = await import("react-dom/client");
  const { default: App } = await import(pathToFileURL(output).href);
  let root = createRoot(document.getElementById("root")!);
  const delay = () => new Promise((resolve) => setTimeout(resolve, 20));
  const settle = async () => {
    await act(async () => {
      await delay();
    });
  };
  const readStored = async () => {
    // The app serializes IndexedDB writes. Read after its latest revision has committed.
    for (
      let i = 0;
      i < 100 &&
      document
        .querySelector(".app-footer")
        ?.textContent?.includes("Saving your changes");
      i++
    ) {
      await settle();
    }
    assert.ok(
      !document
        .querySelector(".app-footer")
        ?.textContent?.includes("Saving your changes"),
      "Latest snapshot was saved",
    );
    let value: Awaited<ReturnType<typeof loadData>>;
    await act(async () => {
      value = await loadData();
      await delay();
    });
    return value!;
  };
  const button = (
    text: string,
    within: ParentNode = document,
  ): HTMLButtonElement => {
    const result = [...within.querySelectorAll("button")].find(
      (element) => element.textContent?.replace(/\s+/g, " ").trim() === text,
    );
    assert.ok(result, `Expected button: ${text}`);
    return result;
  };
  const click = async (element: HTMLElement) => {
    await act(async () => {
      element.click();
      await delay();
    });
  };
  const fill = async (element: HTMLInputElement, value: string) => {
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value",
      )!.set!;
      setter.call(element, value);
      element.dispatchEvent(new window.Event("input", { bubbles: true }));
      await delay();
    });
  };
  const command = async (text: string) => {
    const input = document.querySelector<HTMLInputElement>("#command");
    assert.ok(input, "Text fallback input is available");
    await fill(input, text);
    await act(async () => {
      input.form!.dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true }),
      );
      await delay();
    });
  };
  const navigate = async (name: string) =>
    click(
      document.querySelector<HTMLButtonElement>(
        name === "Home" ? ".home-link" : `nav button[aria-label="${name}"]`,
      )!,
    );
  const select = async (element: HTMLSelectElement, value: string) => {
    await act(async () => {
      element.value = value;
      element.dispatchEvent(new window.Event("change", { bubbles: true }));
      await delay();
    });
  };
  const labelInput = (
    text: string,
    within: ParentNode = document,
  ): HTMLInputElement => {
    const label = [...within.querySelectorAll("label")].find((element) =>
      element.textContent?.trim().startsWith(text),
    );
    const input = label?.querySelector("input");
    assert.ok(input, `Expected labeled input: ${text}`);
    return input;
  };
  const clockButton = (label: string, within: ParentNode = document) => {
    const trigger = [
      ...within.querySelectorAll<HTMLButtonElement>(
        'button[aria-haspopup="dialog"]',
      ),
    ].find((element) =>
      element.getAttribute("aria-label")?.startsWith(`${label}:`),
    );
    assert.ok(trigger, `Expected clock picker: ${label}`);
    return trigger;
  };
  const pickTime = async (
    label: string,
    value: string,
    within: ParentNode = document,
  ) => {
    await click(clockButton(label, within));
    const picker = [...document.querySelectorAll("dialog[open]")].at(-1)!;
    const [hour, minute] = value.split(":").map(Number);
    await fill(
      picker.querySelector<HTMLInputElement>('[aria-label="Hours"]')!,
      String(hour % 12 || 12),
    );
    await fill(
      picker.querySelector<HTMLInputElement>('[aria-label="Minutes"]')!,
      String(minute),
    );
    await click(button(hour >= 12 ? "PM" : "AM", picker));
    await click(button("OK", picker));
  };

  try {
    await saveData(emptyData());
    savePreferences({
      ...defaultPreferences,
      speechEnabled: false,
      remindersEnabled: false,
    });
    await act(async () => {
      root.render(createElement(App));
      await delay();
    });
    await settle();

    await t.test("weekly review captures a reflection and tomorrow's priority through the real app", async () => {
      await command("Give me a detailed weekly review");
      const dialog = document.querySelector("dialog")!;
      assert.match(dialog.textContent ?? "", /Weekly review/);
      const reply = dialog.querySelector<HTMLInputElement>("form input")!;
      await fill(reply, "I enjoyed the walk");
      await click(button("Save reply", dialog));
      await fill(reply, "Read a chapter");
      await click(button("Save reply", dialog));
      await click(button("Done", dialog));
      const saved = (await readStored()).reviews?.[0];
      assert.deepEqual(saved?.notes, ["I enjoyed the walk"]);
      assert.equal(saved?.priorities[0].text, "Read a chapter");
      assert.equal(saved?.weekly, true);
    });

    await t.test(
      "unsupported recognition keeps a working text fallback",
      async () => {
        assert.ok(document.querySelector("#command"));
        assert.equal(document.querySelector('[role="timer"]'), null);
        assert.match(
          document.querySelector(".coverage")?.textContent ?? "",
          /Unaccounted today/,
        );
        assert.equal(
          document.querySelector<HTMLButtonElement>(
            '[aria-label="Start voice command"]',
          )?.disabled,
          true,
        );
        assert.match(
          document.body.textContent ?? "",
          /Voice unavailable · Type a command/,
        );
      },
    );

    await t.test(
      "a missing duration accepts a short text follow-up, then corrects the same timer",
      async () => {
        const before = (await readStored()).activities.length;
        await command("Sobs, I'm going to read a paper");
        assert.match(
          document.querySelector(".pending-question")?.textContent ?? "",
          /How long/,
        );
        assert.equal((await readStored()).activities.length, before);
        await command("50 minutes");
        let stored = await readStored();
        const id = stored.activities.at(-1)!.id;
        assert.equal(stored.activities.length, before + 1);
        assert.equal(stored.activities.at(-1)?.name, "read a paper");
        clock += 30_000;
        await command("No, I meant 15");
        stored = await readStored();
        assert.equal(stored.activities.length, before + 1);
        assert.equal(stored.activities.at(-1)?.id, id);
        assert.equal(stored.activities.at(-1)?.plannedMs, 15 * 60_000);
        assert.equal(stored.activities.at(-1)?.elapsedMs, 30_000);
        assert.match(
          document.querySelector(".recognized-command")?.textContent ?? "",
          /I meant 15/,
        );
        await command("Add 5 more");
        assert.equal(
          (await readStored()).activities.at(-1)?.plannedMs,
          20 * 60_000,
        );
        await command("Add more time");
        assert.match(
          document.querySelector(".pending-question")?.textContent ?? "",
          /How many minutes should I add/,
        );
        await command("ten");
        assert.equal(
          (await readStored()).activities.at(-1)?.plannedMs,
          30 * 60_000,
        );
        await command("Set timer to five minutes");
        assert.equal(
          (await readStored()).activities.at(-1)?.plannedMs,
          5 * 60_000,
        );
        assert.equal((await readStored()).activities.length, before + 1);
        await command("Pause it");
        assert.equal((await readStored()).activities.at(-1)?.status, "paused");
        await command("Carry on");
        assert.equal((await readStored()).activities.at(-1)?.status, "running");
        await command("Stop my current activity");
        assert.equal((await readStored()).activities.at(-1)?.status, "running");
        assert.match(
          document.querySelector(".pending-question")?.textContent ?? "",
          /finish read a paper/,
        );
        await command("No");
        assert.equal((await readStored()).activities.at(-1)?.status, "running");
        await command("Finish this activity");
        await click(button("Yes, finish"));
        assert.equal(
          (await readStored()).activities.at(-1)?.status,
          "finished",
        );
      },
    );

    await t.test(
      "unrelated commands and refresh discard pending questions without starting a timer",
      async () => {
        const before = (await readStored()).activities.length;
        await command("Set a timer");
        assert.ok(document.querySelector(".pending-question"));
        await command("What am I doing?");
        assert.equal(document.querySelector(".pending-question"), null);
        await command("30 minutes");
        assert.equal((await readStored()).activities.length, before);
        await command("Start reading later");
        await act(async () => {
          root.unmount();
        });
        root = createRoot(document.getElementById("root")!);
        await act(async () => {
          root.render(createElement(App));
          await delay();
        });
        await settle();
        assert.equal(document.querySelector(".pending-question"), null);
        await command("30 minutes");
        assert.equal((await readStored()).activities.length, before);
      },
    );

    await t.test(
      "starting another activity pauses Python at twenty minutes",
      async () => {
        await command("Start studying Python for 30 minutes");
        assert.equal(
          document.querySelector(".activity-title")?.textContent,
          "studying Python",
        );
        clock += 10 * 60_000;
        await command("I'm watching reels for 5 minutes");
        const data = await readStored();
        const python = data.activities.find(
          (activity) => activity.name === "studying Python",
        )!;
        assert.equal(python.status, "paused");
        assert.equal(python.plannedMs - python.elapsedMs, 20 * 60_000);
        assert.equal(
          data.activities.filter((activity) => activity.status === "running")
            .length,
          1,
        );
        assert.match(
          document.querySelector(".paused-list")?.textContent ?? "",
          /20 min remaining/,
        );
      },
    );

    await t.test(
      "finish, resume and remount restore exact timestamp state",
      async () => {
        clock += 5 * 60_000;
        await command("Stop this activity");
        await command("Yes");
        await command("Resume Python");
        let data = await readStored();
        assert.equal(
          data.activities.find((activity) => activity.name === "watching reels")
            ?.elapsedMs,
          5 * 60_000,
        );
        assert.equal(
          data.activities.find(
            (activity) => activity.name === "studying Python",
          )?.status,
          "running",
        );
        await act(async () => {
          root.unmount();
        });
        clock += 2 * 60_000;
        root = createRoot(document.getElementById("root")!);
        await act(async () => {
          root.render(createElement(App));
          await delay();
        });
        await settle();
        data = await readStored();
        const python = data.activities.find(
          (activity) => activity.name === "studying Python",
        )!;
        assert.equal(python.status, "running");
        assert.equal(
          python.plannedMs - python.elapsedMs - (clock - python.runningSince!),
          18 * 60_000,
        );
        assert.match(
          document
            .querySelector('[role="timer"]')
            ?.getAttribute("aria-label") ?? "",
          /18 minutes 0 seconds/,
        );
      },
    );

    await t.test(
      "schedule commands remain a preview until explicit confirmation",
      async () => {
        await command(
          "From 5 PM to 6 PM study Python, then take a 30-minute break, then work on my project for an hour",
        );
        assert.equal((await readStored()).schedules.length, 0);
        assert.equal(document.querySelectorAll(".preview-row").length, 3);
        await click(button("Confirm schedule"));
        assert.equal((await readStored()).schedules.length, 3);
        assert.equal(document.querySelectorAll(".schedule-activity").length, 3);
      },
    );

    await t.test(
      "settings persist the assistant name and appearance",
      async () => {
        await navigate("Settings");
        await fill(labelInput("Assistant name"), "Mira");
        await click(button("Dark"));
        assert.equal(loadPreferences().assistantName, "Mira");
        assert.equal(loadPreferences().theme, "dark");
        assert.ok(document.documentElement.classList.contains("dark"));
        await navigate("Home");
        assert.equal(
          document.querySelector<HTMLInputElement>("#command")?.placeholder,
          "Ask Mira…",
        );
      },
    );

    await t.test(
      "history corrections are recorded and clearly marked; review opens",
      async () => {
        await navigate("My Day");
        assert.ok(document.querySelector(".schedule-page"));
        assert.ok(document.querySelector("#actual-time"));
        assert.equal(document.querySelectorAll('input[type="date"]').length, 1);
        await click(
          document.querySelector(
            "details.day-breakdown summary",
          )! as HTMLElement,
        );
        const row = [...document.querySelectorAll(".history-row")].find(
          (element) => element.textContent?.includes("watching reels"),
        );
        assert.ok(row);
        await click(button("Correct", row));
        await fill(labelInput("Recorded minutes"), "7");
        await click(button("Save correction"));
        const data = await readStored();
        assert.equal(
          data.activities.find((activity) => activity.name === "watching reels")
            ?.correctedMs,
          7 * 60_000,
        );
        assert.match(
          document.querySelector(".corrected-mark")?.textContent ?? "",
          /Corrected/,
        );
        await click(button("Daily review"));
        assert.ok(document.querySelector(".daily-review"));
        assert.match(
          document.querySelector(".daily-review")?.textContent ?? "",
          /Confirmed tracked time/,
        );
      },
    );

    await t.test(
      "a due reminder asks before switching, snoozes, then starts only on confirmation",
      async () => {
        await click(
          document.querySelector<HTMLButtonElement>(
            '[aria-label="Close dialog"]',
          )!,
        );
        await navigate("Home");
        await command(
          `Remind me to Exercise check-in at ${timeOf(clock)} for 10 minutes`,
        );
        if (document.querySelectorAll(".preview-conflict").length) {
          for (const conflict of document.querySelectorAll(".preview-conflict"))
            await click(button("Keep both", conflict));
        }
        await click(button("Confirm schedule"));
        await navigate("Settings");
        await click(labelInput("Schedule reminders"));
        await navigate("Home");
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 600));
        });
        const findReminder = () =>
          [...document.querySelectorAll(".reminder-banner")].find((element) =>
            element.textContent?.includes("Exercise check-in"),
          );
        let reminder = findReminder();
        assert.ok(reminder);
        assert.match(reminder.textContent ?? "", /Ready to start/);
        let data = await readStored();
        assert.equal(
          data.activities.find(
            (activity) => activity.name === "studying Python",
          )?.status,
          "running",
        );
        assert.equal(
          data.activities.some(
            (activity) => activity.name === "Exercise check-in",
          ),
          false,
        );
        await click(button("Snooze 5 min", reminder));
        assert.equal(findReminder(), undefined);
        data = await readStored();
        assert.equal(
          data.activities.find(
            (activity) => activity.name === "studying Python",
          )?.status,
          "running",
        );
        clock += 5 * 60_000;
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 600));
        });
        reminder = findReminder();
        assert.ok(reminder, "Snoozed reminder returns after five minutes");
        await click(button("Start", reminder));
        data = await readStored();
        assert.equal(
          data.activities.find(
            (activity) => activity.name === "studying Python",
          )?.status,
          "paused",
        );
        assert.equal(
          data.activities.find(
            (activity) => activity.name === "Exercise check-in",
          )?.status,
          "running",
        );
        assert.equal(findReminder(), undefined);
        // Disable further reminder delivery while editing future dates in the next checks.
        await navigate("Settings");
        await click(labelInput("Schedule reminders"));
      },
    );

    const future = new Date(clock);
    future.setDate(future.getDate() + 7);
    while (future.getDay() === 0 || future.getDay() === 6)
      future.setDate(future.getDate() + 1);
    const futureDate = localDate(future);
    const addSchedule = async (
      name: string,
      startTime: string,
      repeat = "none",
      duration = "60",
    ) => {
      await click(button("Add activity"));
      const dialog = document.querySelector("dialog")!;
      await fill(labelInput("Activity name", dialog), name);
      await fill(labelInput("Date", dialog), futureDate);
      await pickTime("Start time", startTime, dialog);
      await pickTime(
        "End time",
        timeOf(dateAt(futureDate, startTime) + Number(duration) * 60000),
        dialog,
      );
      const repeatSelect = [...dialog.querySelectorAll("label")]
        .find((label) => label.textContent?.startsWith("Repeats"))
        ?.querySelector("select");
      assert.ok(repeatSelect);
      await select(repeatSelect, repeat);
      await click(button("Add to schedule", dialog));
    };

    await t.test(
      "weekday conflicts require explicit move, skip, or keep and preserve series definitions",
      async () => {
        await navigate("My Day");
        await fill(
          document.querySelector<HTMLInputElement>(
            '[aria-label="Schedule date"]',
          )!,
          futureDate,
        );
        for (const [name, startTime, action] of [
          ["Morning study", "09:00", "move"],
          ["Midday walk", "11:00", "skip"],
          ["Afternoon reading", "13:00", "keep"],
        ] as const) {
          await addSchedule(name, startTime, "weekdays");
          const initial = await readStored();
          const recurring = initial.schedules.find(
            (item) => item.name === name,
          )!;
          assert.equal(recurring.repeat, "weekdays");
          await addSchedule(
            `${name} appointment`,
            startTime.replace(":00", ":15"),
            "none",
            "30",
          );
          assert.match(
            document.querySelector("dialog")?.textContent ?? "",
            /These activities overlap/,
          );
          assert.equal(
            (await readStored()).schedules.some(
              (item) => item.name === `${name} appointment`,
            ),
            false,
            "No silent save before conflict choice",
          );
          if (action === "move") {
            await fill(labelInput("Move it for this day"), "10:00");
            await click(button("Move for this day"));
          } else
            await click(
              button(
                action === "skip"
                  ? "Skip for this day"
                  : "Keep both activities",
              ),
            );
          const saved = await readStored();
          assert.equal(
            saved.schedules.find((item) => item.id === recurring.id)?.startTime,
            startTime,
          );
          const override = saved.overrides.find(
            (item) => item.key === `${recurring.id}:${futureDate}`,
          );
          if (action === "move") assert.equal(override?.startTime, "10:00");
          if (action === "skip") assert.equal(override?.skipped, true);
          if (action === "keep") assert.equal(override, undefined);
          assert.ok(
            saved.schedules.some((item) => item.name === `${name} appointment`),
          );
          const followingWeekday =
            future.getDay() === 5
              ? shiftDate(futureDate, 3)
              : shiftDate(futureDate, 1);
          assert.equal(
            occurrencesForDate(saved, followingWeekday).find(
              (item) => item.id === recurring.id,
            )?.startTime,
            startTime,
          );
        }
      },
    );

    await t.test(
      "rescheduling a recurring task to another date skips only its original occurrence",
      async () => {
        const before = await readStored();
        const original = before.schedules.find(
          (item) => item.name === "Morning study",
        )!;
        await click(
          document.querySelector<HTMLButtonElement>(
            '[aria-label="Start Morning study"]',
          )!,
        );
        await navigate("Home");
        clock += 60_000;
        await command("Stop this activity");
        await command("Yes");
        await click(button("Reschedule", document.querySelector("dialog")!));
        const nextDate = shiftDate(futureDate, 1);
        await fill(
          labelInput("Date", document.querySelector("dialog")!),
          nextDate,
        );
        await fill(
          labelInput("Start time", document.querySelector("dialog")!),
          "08:00",
        );
        await click(button("Confirm new time"));
        const saved = await readStored();
        assert.deepEqual(
          saved.schedules.find((item) => item.id === original.id),
          original,
        );
        assert.equal(
          saved.overrides.find(
            (item) => item.key === `${original.id}:${futureDate}`,
          )?.skipped,
          true,
        );
        assert.ok(
          saved.schedules.some(
            (item) =>
              item.name === original.name &&
              item.repeat === "none" &&
              item.date === nextDate &&
              item.startTime === "08:00",
          ),
        );
        assert.equal(
          saved.activities.findLast(
            (activity) => activity.name === original.name,
          )?.status,
          "finished",
        );
      },
    );
    await t.test(
      "daily start/end editing, overnight display, persistence, and deletion preserve timer history",
      async () => {
        await navigate("My Day");
        const sleepDate = shiftDate(futureDate, 3);
        const carryDate = shiftDate(sleepDate, 1);
        const historyCount = (await readStored()).activities.length;
        await click(button("Add activity"));
        await fill(labelInput("Activity name"), "Night rest");
        await fill(labelInput("Date"), sleepDate);
        await pickTime("Start time", "22:00");
        await pickTime("End time", "06:00");
        await click(clockButton("Start time"));
        const clockDialog = [...document.querySelectorAll("dialog[open]")].at(
          -1,
        )!;
        await act(async () => {
          clockDialog.dispatchEvent(
            new window.Event("cancel", { cancelable: true }),
          );
        });
        assert.equal(
          document.querySelectorAll("dialog[open]").length,
          1,
          "Escape closes only the clock, preserving the Schedule editor",
        );
        assert.equal(
          clockButton("Start time").getAttribute("aria-label"),
          "Start time: 10:00 PM",
        );
        await click(labelInput("Fixed commitment"));
        await click(button("Add to schedule"));
        let stored = await readStored();
        const item = stored.schedules.find((s) => s.name === "Night rest")!;
        assert.equal(item.startTime, "22:00");
        assert.equal(item.endTime, "06:00");
        assert.equal(item.durationMin, 480);
        assert.equal(item.fixed, true);
        assert.equal(
          stored.activities.length,
          historyCount,
          "Planning never creates tracked records",
        );
        await act(async () => {
          root.unmount();
        });
        root = createRoot(document.getElementById("root")!);
        await act(async () => {
          root.render(createElement(App));
          await delay();
        });
        await settle();
        await navigate("My Day");
        await fill(
          document.querySelector<HTMLInputElement>(
            '[aria-label="Schedule date"]',
          )!,
          carryDate,
        );
        const row = [...document.querySelectorAll(".schedule-activity")].find(
          (el) => el.textContent?.includes("Night rest"),
        )!;
        assert.ok(row);
        assert.match(row.textContent ?? "", /From previous day/);
        assert.match(row.textContent ?? "", /Fixed/);
        assert.ok(document.querySelector(".day-overview"));
        await click(
          row.querySelector<HTMLButtonElement>(
            '[aria-label="Options for Night rest"]',
          )!,
        );
        await click(button("Edit activity"));
        assert.equal(labelInput("Date").value, sleepDate);
        assert.equal(
          clockButton("Start time").getAttribute("aria-label"),
          "Start time: 10:00 PM",
        );
        assert.equal(
          clockButton("End time").getAttribute("aria-label"),
          "End time: 6:00 AM",
        );
        await fill(labelInput("Activity name"), "Sleep");
        await pickTime("End time", "07:00");
        await click(button("Save changes"));
        stored = await readStored();
        assert.equal(
          stored.schedules.find((s) => s.id === item.id)?.durationMin,
          540,
        );
        await click(
          document.querySelector<HTMLButtonElement>(
            '[aria-label="Options for Sleep"]',
          )!,
        );
        await click(button("Delete activity"));
        await click(
          button("Delete activity", document.querySelector("dialog")!),
        );
        stored = await readStored();
        assert.equal(
          stored.schedules.some((s) => s.id === item.id),
          false,
        );
        assert.equal(stored.activities.length, historyCount);
      },
    );

    await t.test(
      "full scheduling UI supports series scopes and explicit missed-activity decisions",
      async () => {
        await navigate("My Day");
        const seriesDate = shiftDate(futureDate, 20),
          lastDate = shiftDate(seriesDate, 14);
        await fill(
          document.querySelector<HTMLInputElement>(
            '[aria-label="Schedule date"]',
          )!,
          seriesDate,
        );
        await click(button("Add activity"));
        await fill(labelInput("Activity name"), "Weekly review");
        await fill(labelInput("Date"), seriesDate);
        await pickTime("Start time", "16:00");
        await pickTime("End time", "17:00");
        await select(
          [...document.querySelectorAll("label")]
            .find((l) => l.textContent?.startsWith("Repeats"))!
            .querySelector("select")!,
          "weekly",
        );
        await fill(labelInput("Repeat until"), lastDate);
        await click(button("Add to schedule"));
        const id = (await readStored()).schedules.find(
          (s) => s.name === "Weekly review",
        )!.id;
        assert.equal(
          (await readStored()).schedules.find((s) => s.id === id)?.endDate,
          lastDate,
        );
        await fill(
          document.querySelector<HTMLInputElement>(
            '[aria-label="Schedule date"]',
          )!,
          shiftDate(seriesDate, 7),
        );
        await click(
          document.querySelector<HTMLButtonElement>(
            '[aria-label="Options for Weekly review"]',
          )!,
        );
        await click(button("Edit activity"));
        await pickTime("Start time", "18:00");
        await pickTime("End time", "19:00");
        await click(button("Save changes"));
        assert.equal(
          (await readStored()).schedules.find((s) => s.id === id)?.startTime,
          "16:00",
        );
        await click(
          document.querySelector<HTMLButtonElement>(
            '[aria-label="Options for Weekly review"]',
          )!,
        );
        await click(button("Delete activity"));
        await click(
          button("Delete activity", document.querySelector("dialog")!),
        );
        assert.equal(
          occurrencesForDate(await readStored(), shiftDate(seriesDate, 7)).some(
            (o) => o.id === id,
          ),
          false,
        );
        await fill(
          document.querySelector<HTMLInputElement>(
            '[aria-label="Schedule date"]',
          )!,
          lastDate,
        );
        await click(
          document.querySelector<HTMLButtonElement>(
            '[aria-label="Options for Weekly review"]',
          )!,
        );
        await click(button("Edit activity"));
        await select(
          [...document.querySelectorAll("label")]
            .find((l) => l.textContent?.startsWith("Apply changes"))!
            .querySelector("select")!,
          "series",
        );
        await pickTime("Start time", "19:00");
        await pickTime("End time", "20:00");
        await click(button("Save changes"));
        assert.equal(
          (await readStored()).schedules.find((s) => s.id === id)?.startTime,
          "19:00",
        );
        for (const [name, fixed] of [
          ["Fixed appointment", true],
          ["Flexible practice", false],
        ] as const) {
          await click(button("Add activity"));
          await fill(labelInput("Activity name"), name);
          await fill(labelInput("Date"), lastDate);
          await pickTime("Start time", "16:00");
          await pickTime("End time", "17:00");
          if (fixed) await click(labelInput("Fixed commitment"));
          else
            await select(
              [...document.querySelectorAll("label")]
                .find((l) => l.textContent?.startsWith("Repeats"))!
                .querySelector("select")!,
              "daily",
            );
          await click(button("Add to schedule"));
        }
        assert.match(
          document.querySelector("dialog")?.textContent ?? "",
          /Flexible practice/,
        );
        await click(button("Skip for this day"));
        const resolved = await readStored();
        const flexible = resolved.schedules.find(
          (s) => s.name === "Flexible practice",
        )!;
        assert.equal(
          occurrencesForDate(resolved, lastDate).some(
            (o) => o.id === flexible.id,
          ),
          false,
        );
        assert.equal(
          occurrencesForDate(resolved, lastDate).some(
            (o) => o.name === "Fixed appointment",
          ),
          true,
        );
        const historyCount = (await readStored()).activities.length;
        const missedDate = shiftDate(localDate(clock), -10);
        const missedGap = getDailyPlan(
          await readStored(),
          missedDate,
        ).gaps.find((gap) => gap.end - gap.start >= 60_000)!;
        await fill(
          document.querySelector<HTMLInputElement>(
            '[aria-label="Schedule date"]',
          )!,
          missedDate,
        );
        await click(button("Add activity"));
        await fill(labelInput("Activity name"), "Early reading");
        await fill(labelInput("Date"), missedDate);
        await pickTime("Start time", timeOf(missedGap.start));
        await pickTime("End time", timeOf(missedGap.start + 60_000));
        await click(button("Add to schedule"));
        const early = (await readStored()).schedules.find(
          (s) => s.name === "Early reading",
        )!;
        assert.ok(
          document.querySelector('[aria-label="Options for Early reading"]'),
          `Expected saved activity in timeline: ${document.querySelector(".schedule-page")?.textContent}`,
        );
        await click(
          document.querySelector<HTMLButtonElement>(
            '[aria-label="Options for Early reading"]',
          )!,
        );
        await click(button("Mark complete"));
        assert.equal(
          (await readStored()).overrides.some(
            (o) => o.key.startsWith(early.id) && o.completed,
          ),
          false,
        );
        await click(button("Yes, I completed it"));
        assert.equal((await readStored()).activities.length, historyCount);
        assert.equal(
          (await readStored()).overrides.some(
            (o) => o.key.startsWith(early.id) && o.completed,
          ),
          true,
        );
        await click(
          document.querySelector<HTMLButtonElement>(
            '[aria-label="Options for Early reading"]',
          )!,
        );
        await click(button("Skip this occurrence"));
        await click(button("Skip occurrence"));
        assert.equal(
          (await readStored()).schedules.some((s) => s.id === early.id),
          true,
        );
        assert.equal(
          (await readStored()).overrides.some(
            (o) => o.key.startsWith(early.id) && o.skipped,
          ),
          true,
        );
      },
    );

    await t.test(
      "scheduling follow-ups and multi-item planning save only their confirmed proposals",
      async () => {
        await navigate("Home");
        const before = await readStored(),
          plannedDate = shiftDate(futureDate, 40);
        await command(`Schedule Speaking practice on ${plannedDate}`);
        await command("9 PM");
        await command("30 minutes");
        assert.equal(
          (await readStored()).schedules.length,
          before.schedules.length,
        );
        await click(button("Yes, save"));
        assert.equal(
          (await readStored()).schedules.length,
          before.schedules.length + 1,
        );
        const gap = getDailyPlan(
          await readStored(),
          localDate(clock),
        ).gaps.find((g) => g.end - g.start >= 120 * 60000)!;
        await command("Plan my day");
        await command("Speaking practice");
        await command(timeOf(gap.start + 15 * 60000));
        await command("30 minutes");
        await command("Family time");
        await command(timeOf(gap.start + 75 * 60000));
        await command("30 minutes");
        assert.equal(
          (await readStored()).schedules.length,
          before.schedules.length + 1,
        );
        await command("finish planning");
        await click(button("Yes, save"));
        assert.equal(
          (await readStored()).schedules.length,
          before.schedules.length + 3,
        );
        assert.equal(
          (await readStored()).activities.length,
          before.activities.length,
        );
      },
    );

    await t.test(
      "native voice connects follow-ups, controls, corrections, and both speech interruption buttons",
      async () => {
        let audioPlaying = false;
        let overlap = false;
        let cancelled = 0;
        class Recognition {
          static instances: Recognition[] = [];
          onstart: (() => void) | null = null;
          onend: (() => void) | null = null;
          onresult: ((event: unknown) => void) | null = null;
          onerror: ((event: unknown) => void) | null = null;
          constructor() {
            Recognition.instances.push(this);
          }
          start() {
            if (audioPlaying) overlap = true;
            this.onstart?.();
          }
          stop() {
            this.onend?.();
          }
          abort() {
            this.onend?.();
          }
        }
        class Utterance {
          text: string;
          onstart: (() => void) | null = null;
          onend: (() => void) | null = null;
          onerror: ((event: unknown) => void) | null = null;
          constructor(text: string) {
            this.text = text;
          }
        }
        const utterances: Utterance[] = [];
        Object.defineProperty(window, "SpeechRecognition", {
          value: Recognition,
          configurable: true,
        });
        Object.defineProperty(window, "speechSynthesis", {
          value: {
            getVoices: () => [],
            addEventListener() {},
            removeEventListener() {},
            speak(utterance: Utterance) {
              audioPlaying = true;
              utterances.push(utterance);
              utterance.onstart?.();
            },
            cancel() {
              audioPlaying = false;
              cancelled++;
            },
          },
          configurable: true,
        });
        Object.defineProperty(globalThis, "SpeechSynthesisUtterance", {
          value: Utterance,
          configurable: true,
        });
        await navigate("Settings");
        await click(labelInput("Spoken responses"));
        await navigate("Home");
        const mic = () =>
          document.querySelector<HTMLButtonElement>(".mic-button")!;
        const deliver = async (text: string, duplicate = false) => {
          const callback = Recognition.instances.at(-1)?.onresult;
          assert.ok(callback, "A recognition session is listening");
          const event = {
            results: [Object.assign([{ transcript: text }], { isFinal: true })],
          };
          await act(async () => {
            callback(event);
            if (duplicate) callback(event);
            await delay();
          });
        };
        const voice = async (text: string) => {
          await click(mic());
          await deliver(text);
        };
        const finishSpeech = async () => {
          await act(async () => {
            audioPlaying = false;
            utterances.at(-1)?.onend?.();
            await new Promise((resolve) => setTimeout(resolve, 200));
          });
        };
        const before = (await readStored()).activities.length;
        await voice("Mira, I'm going to study Voice Notes");
        assert.ok(document.querySelector(".pending-question"));
        assert.equal((await readStored()).activities.length, before);
        const initialSessions = Recognition.instances.length;
        await finishSpeech();
        assert.equal(
          Recognition.instances.length,
          initialSessions + 1,
          "Question starts one automatic follow-up after speech",
        );
        await deliver("30 minutes", true);
        let stored = await readStored();
        const id = stored.activities.at(-1)!.id;
        assert.equal(
          stored.activities.length,
          before + 1,
          "Repeated native result creates only one timer",
        );
        assert.equal(stored.activities.at(-1)?.plannedMs, 30 * 60000);
        assert.match(
          document.querySelector(".recognized-command")?.textContent ?? "",
          /30 minutes/,
        );
        const beforeInterrupt = cancelled;
        await voice("Pause my timer");
        assert.ok(
          cancelled > beforeInterrupt,
          "Microphone interrupts speech immediately",
        );
        assert.equal((await readStored()).activities.at(-1)?.status, "paused");
        await click(button("Stop speaking"));
        assert.equal(audioPlaying, false);
        assert.equal(document.querySelector(".stop-speaking"), null);
        await voice("Resume Voice Notes");
        assert.equal((await readStored()).activities.at(-1)?.status, "running");
        await voice("Add 5 more");
        assert.equal(
          (await readStored()).activities.at(-1)?.plannedMs,
          35 * 60000,
        );
        await voice("No, I meant 15");
        stored = await readStored();
        assert.equal(stored.activities.length, before + 1);
        assert.equal(stored.activities.at(-1)?.id, id);
        assert.equal(stored.activities.at(-1)?.plannedMs, 15 * 60000);
        await voice("Stop my current activity");
        assert.equal((await readStored()).activities.at(-1)?.status, "running");
        await click(button("Stop speaking"));
        assert.ok(
          document.querySelector(".pending-question"),
          "Interrupting speech keeps the question available",
        );
        await command("No");
        assert.equal((await readStored()).activities.at(-1)?.status, "running");
        await voice("I'm done");
        await finishSpeech();
        await deliver("Yes");
        assert.equal(
          (await readStored()).activities.at(-1)?.status,
          "finished",
        );
        assert.equal(overlap, false, "Synthesis and recognition never overlap");
        const count = (await readStored()).schedules.length;
        await voice("Schedule voice language tomorrow");
        await finishSpeech();
        await deliver("5 PM");
        await finishSpeech();
        await deliver("One hour");
        assert.equal((await readStored()).schedules.length, count);
        await finishSpeech();
        await deliver("Yes");
        assert.equal((await readStored()).schedules.length, count + 1);

        await finishSpeech();
        await navigate("Home");
        const wake = labelInput("Listen for");
        const initialCount = (await readStored()).activities.length;
        const spoken = utterances.length;
        await click(wake);
        assert.equal(wake.checked, true);
        assert.match(document.querySelector(".mic-caption")!.textContent!, /Listening for/);
        await deliver("start a 30-minute timer");
        assert.equal((await readStored()).activities.length, initialCount);
        await deliver("Sobs, start a 30-minute timer", true);
        const afterWake = await readStored();
        assert.equal(afterWake.activities.length, initialCount + 1);
        assert.equal(afterWake.activities.at(-1)?.plannedMs, 30 * 60000);
        assert.equal(utterances.length, spoken + 1);
        assert.equal(utterances.at(-1)!.text, "I've started your thirty minute timer.");
        assert.equal(
          document.querySelector(".assistant-response p")?.textContent,
          "Your 30-minute timer session has started.",
          "Speech formatting must never change the visible reply",
        );
        await finishSpeech();

        await deliver("Sobs!", true);
        assert.equal(utterances.at(-1)!.text, "Yes, boss?");
        assert.equal(utterances.length, spoken + 2);
        await finishSpeech();
        await deliver("Add five more minutes", true);
        assert.equal((await readStored()).activities.at(-1)?.plannedMs, 35 * 60000);
        await finishSpeech();
        await deliver("Sobs, stop this timer");
        await finishSpeech();
        await deliver("Yes", true);
        assert.equal((await readStored()).activities.at(-1)?.status, "finished");
        await finishSpeech();
        await deliver("Sobs, track reading", true);
        const open = await readStored();
        assert.equal(open.activities.length, initialCount + 2);
        assert.equal(open.activities.at(-1)?.mode, "elapsed");
        assert.match(utterances.at(-1)!.text, /Tracking reading/);
        await finishSpeech();
        clock += 125_000;
        await deliver("Sobs, I'm done reading", true);
        const finished = (await readStored()).activities.at(-1)!;
        assert.equal(finished.status, "finished");
        assert.equal(finished.elapsedMs, 125_000);
        await finishSpeech();
        await command("What's next?");
        await finishSpeech();
        assert.match(document.querySelector(".mic-caption")!.textContent!, /Listening for/);
        await navigate("My Day");
        await click(button("Turn off wake listening"));
        assert.equal(Recognition.instances.at(-1)?.onresult, null);
        assert.equal(overlap, false);
      },
    );
    await t.test(
      "scheduled Play, focus, reload, and pause/resume retain the deadline without extending tracked time",
      async () => {
        await act(async () => root.unmount());
        const day = "2026-11-12";
        clock = dateAt(day, "10:20");
        const fixture = emptyData();
        fixture.schedules = [
          makeSchedule({
            name: "College",
            date: day,
            startTime: "09:00",
            durationMin: 240,
          }),
        ];
        await saveData(fixture);
        savePreferences({
          ...defaultPreferences,
          speechEnabled: false,
          remindersEnabled: false,
        });
        root = createRoot(document.getElementById("root")!);
        await act(async () => {
          root.render(createElement(App));
          await delay();
        });
        await settle();
        assert.equal((await readStored()).activities.length, 0);
        await navigate("My Day");
        await click(
          document.querySelector<HTMLButtonElement>(
            '[aria-label="Start College"]',
          )!,
        );
        await click(
          document.querySelector<HTMLButtonElement>(
            '[aria-label="Start College"]',
          )!,
        );
        await navigate("Home");
        const timerLabel = () =>
          document.querySelector('[role="timer"]')?.getAttribute("aria-label");
        const refreshClock = async (time: string, event = "focus") => {
          clock = dateAt(day, time);
          await act(async () => {
            (event === "focus" ? window : document).dispatchEvent(
              new window.Event(event),
            );
            await delay();
          });
        };
        assert.equal(timerLabel(), "160 minutes 0 seconds remaining");
        assert.equal((await readStored()).activities.length, 1);
        assert.equal(button("5 min").disabled, true);
        await refreshClock("10:50");
        assert.equal(timerLabel(), "130 minutes 0 seconds remaining");
        await click(button("Pause"));
        await refreshClock("12:30", "visibilitychange");
        assert.equal(timerLabel(), "30 minutes 0 seconds remaining");
        await command("Add 5 more");
        let state = await readStored();
        assert.equal(state.activities[0].scheduledEndAt, dateAt(day, "13:00"));
        assert.equal(state.activities[0].elapsedMs, 30 * 60_000);
        await act(async () => root.unmount());
        root = createRoot(document.getElementById("root")!);
        await act(async () => {
          root.render(createElement(App));
          await delay();
        });
        await settle();
        assert.equal(timerLabel(), "30 minutes 0 seconds remaining");
        await click(button("Resume"));
        await refreshClock("13:15");
        assert.equal(timerLabel(), "0 minutes 0 seconds remaining");
        state = await readStored();
        assert.equal(state.activities[0].status, "expired");
        assert.equal(state.activities[0].elapsedMs, 60 * 60_000);
        assert.equal(
          state.activities[0].segments.at(-1)?.end,
          dateAt(day, "13:00"),
        );
        assert.equal(state.overrides.length, 0);
        await click(button("Start separate 5 min timer"));
        state = await readStored();
        assert.equal(state.activities.length, 2);
        assert.equal(state.activities[0].status, "expired");
        assert.equal(state.activities[1].status, "running");
        assert.equal(state.activities[1].scheduleKey, undefined);
        assert.equal(state.activities[1].scheduledEndAt, undefined);
      },
    );
    await t.test(
      "advance confirmation switches College to Rest at its start and updates every view without reload",
      async () => {
        await act(async () => root.unmount());
        const day = "2026-11-12";
        clock = dateAt(day, "10:55");
        let fixture = emptyData();
        fixture.schedules = [
          makeSchedule({
            name: "College",
            date: day,
            startTime: "09:00",
            durationMin: 240,
          }),
          makeSchedule({
            name: "Rest",
            date: day,
            startTime: "11:00",
            durationMin: 30,
          }),
        ];
        fixture = startScheduledActivity(
          fixture,
          occurrencesForDate(fixture, day)[0],
          dateAt(day, "09:00"),
        );
        await saveData(fixture);
        savePreferences({
          ...defaultPreferences,
          speechEnabled: false,
          remindersEnabled: true,
          upcomingMinutes: 5,
        });
        root = createRoot(document.getElementById("root")!);
        await act(async () => {
          root.render(createElement(App));
          await delay();
        });
        await settle();
        assert.match(
          document.querySelector(".pending-question")?.textContent ?? "",
          /Rest/,
        );
        const mic = document.querySelector<HTMLButtonElement>(".mic-button")!;
        if (mic.getAttribute("aria-label") !== "Stop listening")
          await click(mic);
        const recognition = (
          window as unknown as {
            SpeechRecognition: {
              instances: { onresult: ((event: unknown) => void) | null }[];
            };
          }
        ).SpeechRecognition;
        const onResult = recognition.instances.at(-1)?.onresult;
        assert.ok(onResult);
        await act(async () => {
          const event = {
            results: [
              Object.assign([{ transcript: "Yes" }], { isFinal: true }),
            ],
          };
          onResult(event);
          onResult(event);
          await delay();
        });
        assert.equal(
          document.querySelector(".activity-title")?.textContent,
          "College",
          "Advance confirmation keeps College running until 11:00",
        );
        assert.equal(
          (await readStored()).activities.length,
          1,
          "Confirmation is not tracked work",
        );
        clock = dateAt(day, "11:00");
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 600));
        });
        assert.equal(
          document.querySelector(".activity-title")?.textContent,
          "Rest",
        );
        assert.match(
          document.querySelector(".paused-list")?.textContent ?? "",
          /College/,
        );
        assert.equal(
          document.querySelector('[role="timer"]')?.getAttribute("aria-label"),
          "30 minutes 0 seconds remaining",
        );
        assert.doesNotMatch(
          document.querySelector(".next-card")?.textContent ?? "",
          /Rest/,
        );
        const state = await readStored();
        assert.equal(state.activities.length, 2);
        assert.equal(state.activities[0].elapsedMs, 120 * 60_000);
        assert.equal(state.activities[0].scheduledEndAt, dateAt(day, "13:00"));
        assert.equal(state.activities[1].startedAt, dateAt(day, "11:00"));
        assert.equal(state.activities[1].elapsedMs, 0);
        assert.equal(state.overrides.length, 0);
        await navigate("My Day");
        const cards = [...document.querySelectorAll(".schedule-activity")];
        assert.match(
          cards.find((el) => el.textContent?.includes("College"))
            ?.textContent ?? "",
          /Paused/,
        );
        assert.match(
          cards.find((el) => el.textContent?.includes("Rest"))?.textContent ??
            "",
          /Running/,
        );
        await navigate("Home");
        clock = dateAt(day, "11:40");
        await act(async () => {
          document.dispatchEvent(new window.Event("visibilitychange"));
          await delay();
        });
        assert.equal(
          document.querySelector('[role="timer"]')?.getAttribute("aria-label"),
          "80 minutes 0 seconds remaining",
        );
        const expired = await readStored();
        assert.equal(expired.activities[1].status, "expired");
        assert.equal(expired.activities[1].elapsedMs, 30 * 60_000);
        assert.equal(expired.activities[0].status, "running");
        assert.equal(expired.activities[0].runningSince, dateAt(day, "11:40"));
        assert.equal(expired.overrides.length, 0);
      },
    );
    await t.test(
      "approved starts survive remount, cancel safely, and refresh immediately on pageshow",
      async () => {
        await act(async () => root.unmount());
        const day = "2026-11-12";
        clock = dateAt(day, "10:55");
        const fixture = emptyData();
        fixture.schedules = [
          makeSchedule({
            name: "Rest",
            date: day,
            startTime: "11:00",
            durationMin: 30,
          }),
        ];
        await saveData(fixture);
        savePreferences({
          ...defaultPreferences,
          speechEnabled: false,
          remindersEnabled: true,
          upcomingMinutes: 5,
        });
        const originalInterval = window.setInterval;
        const originalClear = window.clearInterval;
        const clockIntervals = new Set<number>();
        window.setInterval = ((
          handler: TimerHandler,
          timeout?: number,
          ...args: unknown[]
        ) => {
          const id = originalInterval.call(window, handler, timeout, ...args);
          if (timeout === 500) clockIntervals.add(id);
          return id;
        }) as typeof window.setInterval;
        window.clearInterval = (id?: number) => {
          if (id !== undefined) clockIntervals.delete(id);
          originalClear.call(window, id);
        };
        const mount = async () => {
          root = createRoot(document.getElementById("root")!);
          await act(async () => {
            root.render(createElement(App));
            await delay();
          });
          await settle();
          assert.equal(
            clockIntervals.size,
            1,
            "Only one clock interval per mounted app",
          );
        };
        try {
          await mount();
          await command("Yes");
          assert.match(
            document.querySelector(".reminder-banner")?.textContent ?? "",
            /Confirmed: Rest/,
          );
          await click(button("Cancel start"));
          assert.equal(
            (await readStored()).reminders[0].confirmedStartAt,
            undefined,
          );
          assert.equal(document.querySelector(".reminder-banner"), null);
          // Re-deliver the fixture, then keep consent through a genuine app remount.
          await act(async () => root.unmount());
          assert.equal(
            clockIntervals.size,
            0,
            "Unmount removes the clock interval",
          );
          await saveData(fixture);
          await mount();
          await command("Yes");
          assert.equal((await readStored()).activities.length, 0);
          await act(async () => root.unmount());
          assert.equal(clockIntervals.size, 0);
          await mount();
          assert.match(
            document.querySelector(".reminder-banner")?.textContent ?? "",
            /Confirmed: Rest/,
          );
          clock = dateAt(day, "11:10");
          await act(async () => {
            window.dispatchEvent(new window.Event("pageshow"));
            window.dispatchEvent(new window.Event("focus"));
            document.dispatchEvent(new window.Event("visibilitychange"));
            await delay();
          });
          assert.equal(
            document.querySelector(".activity-title")?.textContent,
            "Rest",
          );
          assert.equal(
            document
              .querySelector('[role="timer"]')
              ?.getAttribute("aria-label"),
            "20 minutes 0 seconds remaining",
          );
          assert.equal(document.querySelector(".reminder-banner"), null);
          const restored = await readStored();
          assert.equal(restored.activities.length, 1);
          assert.equal(restored.activities[0].startedAt, dateAt(day, "11:10"));
          assert.equal(restored.activities[0].elapsedMs, 0);
          assert.equal(
            restored.activities[0].scheduledEndAt,
            dateAt(day, "11:30"),
          );
        } finally {
          await act(async () => root.unmount());
          assert.equal(clockIntervals.size, 0);
          window.setInterval = originalInterval;
          window.clearInterval = originalClear;
          // Leave a mounted root for the outer cleanup.
          root = createRoot(document.getElementById("root")!);
        }
      },
    );
    await t.test(
      "Phase 4 confirms interrupted work, resumes College, and persists overlap corrections without changing plans",
      async () => {
        await act(async () => root.unmount());
        const day = "2026-11-18";
        const at = (time: string) => dateAt(day, time);
        clock = at("10:55");
        let fixture = emptyData();
        fixture.schedules = [
          makeSchedule({
            name: "College",
            date: day,
            startTime: "09:00",
            durationMin: 240,
          }),
          makeSchedule({
            name: "Rest",
            date: day,
            startTime: "11:00",
            durationMin: 30,
          }),
        ];
        fixture = startScheduledActivity(
          fixture,
          occurrencesForDate(fixture, day)[0],
          at("09:00"),
        );
        const originalPlan = structuredClone(fixture.schedules);
        await saveData(fixture);
        savePreferences({
          ...defaultPreferences,
          speechEnabled: false,
          remindersEnabled: true,
          upcomingMinutes: 5,
        });
        const mount = async () => {
          root = createRoot(document.getElementById("root")!);
          await act(async () => {
            root.render(createElement(App));
            await delay();
          });
          await settle();
        };
        const tick = async (time: string) => {
          clock = at(time);
          await act(async () => {
            window.dispatchEvent(new window.Event("focus"));
            await delay();
          });
        };
        const input = (label: string) =>
          document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
        const submitDialog = async () => {
          await act(async () => {
            document
              .querySelector("dialog[open] form")!
              .dispatchEvent(
                new window.Event("submit", { bubbles: true, cancelable: true }),
              );
            await delay();
          });
        };
        await mount();
        await command("Yes");
        assert.equal(
          getConfirmedDay(await readStored(), day, clock).totalMs,
          0,
        );
        await tick("11:00");
        assert.equal(
          document.querySelector(".activity-title")?.textContent,
          "Rest",
        );
        assert.match(
          document.querySelector(".report-banner")?.textContent ?? "",
          /College/,
        );
        await click(
          button(
            "Report actual time",
            document.querySelector(".report-banner")!,
          ),
        );
        await click(button("Add outside-plan activity"));
        await fill(input("Outside-plan activity 1 name"), "Reels");
        await fill(input("Outside-plan activity 1 started"), `${day}T10:40`);
        await fill(input("Outside-plan activity 1 ended"), `${day}T10:50`);
        assert.equal(Number(input("Actual activity minutes").value), 110);
        await submitDialog();
        let state = await readStored();
        assert.equal(state.activities[0].elapsedMs, 120 * 60000);
        assert.equal(getConfirmedDay(state, day, clock).totalMs, 120 * 60000);
        assert.equal(
          getConfirmedDay(state, day, clock).unplannedMs,
          10 * 60000,
        );
        assert.equal(state.overrides.length, 0);
        await tick("11:30");
        assert.equal(
          document.querySelector(".activity-title")?.textContent,
          "College",
        );
        assert.equal(
          document.querySelector('[role="timer"]')?.getAttribute("aria-label"),
          "90 minutes 0 seconds remaining",
        );
        await click(
          button(
            "Report actual time",
            document.querySelector(".report-banner")!,
          ),
        );
        await click(button("Not now", document.querySelector("dialog[open]")!));
        assert.equal(
          getPendingReports(await readStored()).at(-1)?.activity.name,
          "Rest",
        );
        await act(async () => root.unmount());
        await mount();
        await click(
          button(
            "Report actual time",
            document.querySelector(".report-banner")!,
          ),
        );
        await submitDialog();
        assert.equal(
          getConfirmedDay(await readStored(), day, clock).totalMs,
          150 * 60000,
        );
        await navigate("My Day");
        assert.equal(
          document.querySelector('[data-testid="confirmed-total"]')
            ?.textContent,
          "2h 30m",
        );
        await click(button("Log actual activity"));
        await fill(input("Actual activity name"), "Phone call");
        await fill(input("Actual start"), `${day}T09:30`);
        await fill(input("Actual end"), `${day}T09:45`);
        await submitDialog();
        state = await readStored();
        assert.equal(getConfirmedDay(state, day, clock).totalMs, 150 * 60000);
        assert.equal(
          getConfirmedDay(state, day, clock).unplannedMs,
          25 * 60000,
        );
        await click(
          document.querySelector<HTMLButtonElement>(
            '[aria-label="Edit actual Phone call"]',
          )!,
        );
        await fill(input("Actual duration"), "30");
        await submitDialog();
        state = await readStored();
        assert.equal(getConfirmedDay(state, day, clock).totalMs, 150 * 60000);
        assert.equal(
          getConfirmedDay(state, day, clock).unplannedMs,
          40 * 60000,
        );
        await act(async () => root.unmount());
        await mount();
        await navigate("My Day");
        assert.equal(
          document.querySelector('[data-testid="confirmed-total"]')
            ?.textContent,
          "2h 30m",
        );
        await click(
          document.querySelector<HTMLButtonElement>(
            '[aria-label="Delete actual Phone call"]',
          )!,
        );
        await click(button("Delete record"));
        assert.equal(
          getConfirmedDay(await readStored(), day, clock).unplannedMs,
          10 * 60000,
        );
        await tick("13:00");
        await click(
          button(
            "Report actual time",
            document.querySelector(".report-banner")!,
          ),
        );
        await fill(input("Actual activity minutes"), "60");
        await submitDialog();
        state = await readStored();
        assert.deepEqual(state.schedules, originalPlan);
        assert.equal(state.activities.length, 2);
        assert.equal(state.activities[0].elapsedMs, 210 * 60000);
        assert.equal(state.activities[0].scheduledEndAt, at("13:00"));
        assert.equal(state.activities[0].status, "expired");
        assert.equal(getConfirmedDay(state, day, clock).totalMs, 210 * 60000);
        assert.equal(getConfirmedDay(state, day, clock).unconfirmedMs, 0);
        assert.equal(
          getConfirmedDay(state, day, clock).untrackedMs,
          570 * 60000,
        );
        assert.equal(state.overrides.length, 0);
        assert.equal(getPendingReports(state).length, 0);
      },
    );
    await t.test(
      "idle check-ins, confirmed gaps, DND and classification work through the app",
      async () => {
        await act(async () => root.unmount());
        const day = "2026-11-19";
        const at = (time: string) => dateAt(day, time);
        clock = at("14:30");
        const fixture = emptyData();
        fixture.timeRecords = [
          {
            id: "earlier",
            name: "Earlier activity",
            kind: "unplanned",
            categoryId: "other",
            start: at("13:00"),
            end: at("14:00"),
            confirmedAt: clock,
            updatedAt: clock,
          },
        ];
        fixture.schedules = [
          makeSchedule({
            name: "Appointment",
            date: day,
            startTime: "16:00",
            durationMin: 30,
          }),
        ];
        await saveData(fixture);
        savePreferences({ ...defaultPreferences, speechEnabled: false });
        const recognition = (
          window as unknown as { SpeechRecognition: { instances: unknown[] } }
        ).SpeechRecognition;
        const sessions = recognition.instances.length;
        const mount = async () => {
          root = createRoot(document.getElementById("root")!);
          await act(async () => {
            root.render(createElement(App));
            await delay();
          });
          await settle();
        };
        const tick = async (time: string) => {
          clock = at(time);
          await act(async () => {
            window.dispatchEvent(new window.Event("focus"));
            await delay();
          });
        };
        const question = () =>
          document.querySelector(".pending-question")?.textContent ?? "";
        await mount();
        await tick("14:35");
        assert.match(question(), /abhi kya kar rahe ho/);
        await tick("14:40");
        assert.match(question(), /tak kya kar rahe the/);
        await command("I was having lunch");
        assert.match(question(), /Should I record lunch/i);
        assert.equal((await readStored()).timeRecords?.length, 1);
        await click(button("Yes, record"));
        await command("yes");
        let snapshot = await readStored();
        assert.equal(snapshot.timeRecords?.length, 2);
        assert.equal(snapshot.timeRecords?.[1].start, at("14:00"));
        assert.equal(snapshot.timeRecords?.[1].end, at("14:40"));
        assert.equal(snapshot.activities.length, 0);
        await navigate("My Day");
        await select(
          document.querySelector('[aria-label="Classification for lunch"]')!,
          "necessary",
        );
        assert.equal(
          (await readStored()).timeRecords?.[1].classification,
          "necessary",
        );
        await navigate("Home");
        await command("Don't disturb me for 30 minutes");
        assert.equal(loadPreferences().dndUntil, at("15:10"));
        await act(async () => root.unmount());
        await mount();
        await tick("15:09");
        assert.equal(question(), "");
        await tick("15:10");
        assert.match(question(), /abhi kya kar rahe ho/);
        await command("I'm studying Python");
        assert.equal(question(), "");
        await tick("15:30");
        assert.equal(question(), "");
        snapshot = await readStored();
        assert.equal(snapshot.activities.length, 1);
        assert.equal(snapshot.activities[0].mode, "elapsed");
        assert.equal(snapshot.activities[0].runningSince, at("15:10"));
        assert.equal(snapshot.timeRecords?.length, 2);
        assert.equal(
          recognition.instances.length,
          sessions,
          "Unsolicited prompts and typed replies never open the mic",
        );
        await command("Pause");
        await tick("15:55");
        assert.match(question(), /abhi kya kar rahe ho/);
        await command("Stop reminding me for one hour");
        await tick("16:00");
        assert.match(question(), /Appointment/i);
        assert.ok(
          document.querySelector(".reminder-banner"),
          "Schedule reminders still arrive during DND",
        );
        await command("Resume reminders");
        assert.equal(loadPreferences().dndUntil, 0);
        assert.match(
          question(),
          /Appointment/,
          "Changing DND keeps a scheduled confirmation available",
        );
        await click(
          button("Dismiss", document.querySelector(".reminder-banner")!),
        );
        await navigate("Settings");
        await click(labelInput("Spoken responses"));
        await click(button("Pause proactive reminders"));
        assert.equal(loadPreferences().dndUntil, at("17:00"));
        await click(button("End Do Not Disturb"));
        await navigate("Home");
        const spoken: string[] = [];
        const beforeSpokenCheckIn = recognition.instances.length;
        const synth = window.speechSynthesis;
        const originalSpeak = synth.speak;
        synth.speak = (utterance) => {
          spoken.push(utterance.text);
          utterance.onend?.call(utterance, {} as SpeechSynthesisEvent);
        };
        try {
          await tick("16:05");
          await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 200));
          });
          assert.equal(spoken.length, 1);
          assert.match(spoken[0], /abhi kya kar rahe ho/);
          assert.equal(recognition.instances.length, beforeSpokenCheckIn);
          await click(button("Report earlier time"));
          assert.match(question(), /tak kya kar rahe the/);
          await command("I was having tea");
          assert.match(question(), /Should I record tea/);
          await command("No");
          assert.equal((await readStored()).timeRecords?.length, 2);
          assert.ok((await readStored()).accountability?.dismissedGaps.length);
        } finally {
          synth.speak = originalSpeak;
        }
      },
    );
    await t.test("an open session survives remount and earlier voice-style logs stay separate", async () => {
      await act(async () => root.unmount());
      const day = "2026-12-15";
      clock = dateAt(day, "10:00");
      await saveData(emptyData());
      savePreferences({ ...defaultPreferences, speechEnabled: false, proactiveEnabled: false });
      const mount = async () => {
        root = createRoot(document.getElementById("root")!);
        await act(async () => {
          root.render(createElement(App));
          await delay();
        });
        await settle();
      };
      await mount();
      await command("Main coding kar raha hoon");
      const first = (await readStored()).activities[0];
      assert.equal(first.mode, "elapsed");
      const timerLabel = () => document.querySelector('[role="timer"]')?.getAttribute("aria-label");
      assert.equal(timerLabel(), "0 minutes 0 seconds elapsed");
      assert.match(document.querySelector("body")!.textContent!, /Open-ended/);
      await act(async () => root.unmount());
      clock += 25 * 60_000;
      await mount();
      assert.equal(timerLabel(), "25 minutes 0 seconds elapsed");
      await command("Track coding");
      assert.equal((await readStored()).activities.length, 1);
      await command("Log intentional rest from 9 AM to 9:30 AM");
      assert.match(document.querySelector(".pending-question")?.textContent ?? "", /Record intentional rest/);
      assert.equal((await readStored()).timeRecords?.length ?? 0, 0);
      await command("Yes");
      await command("Yes");
      const active = await readStored();
      assert.equal(active.timeRecords?.length, 1);
      assert.equal(active.timeRecords?.[0].classification, "intentional-rest");
      assert.deepEqual(active.activities[0], first);
      await command("Switch to lunch");
      assert.match(document.querySelector(".paused-list")!.textContent!, /25 min elapsed/);
      clock += 10 * 60_000;
      await command("Go back to coding");
      clock += 5 * 60_000;
      await command("Coding khatam ho gayi");
      const finished = await readStored();
      assert.equal(finished.activities.length, 2);
      assert.equal(finished.activities[0].id, first.id);
      assert.equal(finished.activities[0].status, "finished");
      assert.equal(finished.activities[0].elapsedMs, 30 * 60_000);
      assert.equal(finished.activities[1].status, "paused");
      assert.equal(finished.activities[1].elapsedMs, 10 * 60_000);
      assert.equal(getConfirmedDay(finished, day, clock).unconfirmedMs, 40 * 60_000);
      assert.equal(getConfirmedDay(finished, day, clock).totalMs, 30 * 60_000);
    });
  } finally {
    await act(async () => {
      root.unmount();
    });
    Date.now = realNow;
    dom.window.close();
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  }
});
