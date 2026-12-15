import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { act, createElement } from "react";
import { build, stop } from "esbuild";
import { JSDOM } from "jsdom";
import "fake-indexeddb/auto";
import type { AppData } from "../src/types.ts";
import { emptyData, loadData, saveData } from "../src/lib/storage.ts";
import { dateAt } from "../src/lib/schedule.ts";
import { getConfirmedDay, getPendingReports } from "../src/lib/tracking.ts";

test("actual activity reports confirm only explicit amounts and outside-plan intervals", async (t) => {
  const output = path.resolve("artifacts/report-ui-test.mjs");
  await mkdir(path.dirname(output), { recursive: true });
  try {
    const result = await build({
      entryPoints: [path.resolve("src/components/ActivityReportModal.tsx")],
      bundle: true,
      write: false,
      platform: "node",
      format: "esm",
      packages: "external",
      tsconfigRaw: { compilerOptions: { jsx: "react-jsx" } },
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
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of [
    "window",
    "document",
    "navigator",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLDialogElement",
    "Event",
    "MouseEvent",
  ]) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      value: key === "window" ? browser : browser[key],
      configurable: true,
      writable: true,
    });
  }
  browser.HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  browser.HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const realNow = Date.now;
  const day = "2026-11-18";
  const now = dateAt(day, "12:00");
  Date.now = () => now;
  const { createRoot } = await import("react-dom/client");
  const { default: Report } = await import(pathToFileURL(output).href);
  const root = createRoot(document.getElementById("root")!);
  let current: AppData,
    closes = 0,
    commits = 0,
    serial = 0;
  let saveFailure = false;
  const fixture = (
    start = dateAt(day, "09:00"),
    end = dateAt(day, "10:00"),
  ) => {
    const data = emptyData();
    data.activities = [
      {
        id: "college",
        name: "College",
        categoryId: "learning",
        plannedMs: end - start,
        elapsedMs: end - start,
        status: "paused",
        startedAt: start,
        runningSince: null,
        segments: [{ start, end }],
        scheduleKey: `college:${day}`,
      },
    ];
    return data;
  };
  const mount = async (data = fixture()) => {
    current = data;
    closes = 0;
    commits = 0;
    saveFailure = false;
    const pending = getPendingReports(data)[0];
    await act(async () =>
      root.render(
        createElement(Report, {
          key: ++serial,
          data,
          activityId: pending.activity.id,
          through: pending.through,
          onSave: (update: (data: AppData) => AppData) => {
            if (saveFailure) throw new Error("Could not save this report.");
            current = update(current);
            commits++;
          },
          onClose: () => {
            closes++;
            root.render(null);
          },
        }),
      ),
    );
  };
  const input = (name: string) => {
    const element = document.querySelector<HTMLInputElement>(
      `input[aria-label="${name}"]`,
    );
    assert.ok(element, `Expected input ${name}`);
    return element;
  };
  const fill = async (name: string, value: string) => {
    await act(async () => {
      const element = input(name);
      element.focus();
      Object.getOwnPropertyDescriptor(
        browser.HTMLInputElement.prototype,
        "value",
      )!.set!.call(element, value);
      element.dispatchEvent(new browser.Event("input", { bubbles: true }));
    });
  };
  const button = (name: string) => {
    const element = [
      ...document.querySelectorAll<HTMLButtonElement>("button"),
    ].find(
      (item) =>
        (item.getAttribute("aria-label") ?? item.textContent?.trim()) === name,
    );
    assert.ok(element, `Expected button ${name}`);
    return element;
  };
  const click = async (name: string) => {
    await act(async () => button(name).click());
  };
  const submit = async (times = 1) => {
    const form = document.querySelector("form")!;
    assert.ok(form);
    await act(async () => {
      for (let i = 0; i < times; i++)
        form.dispatchEvent(
          new browser.Event("submit", { bubbles: true, cancelable: true }),
        );
    });
  };
  try {
    await t.test(
      "Not now and Escape leave timer work pending and never confirm it",
      async () => {
        await mount();
        await fill("Actual activity minutes", "30");
        await click("Not now");
        assert.equal(current.timeRecords, undefined);
        assert.equal(getPendingReports(current).length, 1);
        assert.equal(commits, 0);
        await mount();
        await act(async () =>
          document
            .querySelector("dialog")!
            .dispatchEvent(new browser.Event("cancel", { cancelable: true })),
        );
        assert.equal(commits, 0);
        assert.equal(closes, 1);
      },
    );
    await t.test(
      "blank is invalid, zero acknowledges without work, and partial work does not claim the remainder",
      async () => {
        await mount();
        await fill("Actual activity minutes", "");
        assert.equal(button("Confirm actual time").disabled, true);
        await submit();
        assert.equal(commits, 0);
        assert.ok(document.querySelector('[role="alert"]'));
        await fill("Actual activity minutes", "0");
        await submit();
        assert.equal(getPendingReports(current).length, 0);
        assert.equal(current.timeRecords?.length ?? 0, 0);
        assert.equal(current.overrides.length, 0);
        await mount();
        await fill("Actual activity minutes", "20");
        await submit();
        assert.equal(getConfirmedDay(current, day, now).totalMs, 20 * 60_000);
        assert.equal(getConfirmedDay(current, day, now).unconfirmedMs, 0);
        assert.equal(current.activities[0].elapsedMs, 60 * 60_000);
        assert.equal(current.overrides.length, 0);
      },
    );
    await t.test(
      "fractional-minute suggestions submit the displayed amount at millisecond precision",
      async () => {
        const start = dateAt(day, "09:00") + 321;
        await mount(fixture(start, start + 61_123));
        const displayed = Number(input("Actual activity minutes").value);
        assert.equal(Math.round(displayed * 60_000), 61_123);
        await submit();
        assert.equal(
          getConfirmedDay(current, day, now).totalMs,
          Math.round(displayed * 60_000),
        );
        assert.equal(current.timeRecords?.[0].start, start);
      },
    );
    await t.test(
      "outside-plan activity deducts its interval and survives storage without double-counting",
      async () => {
        await mount();
        await click("Add outside-plan activity");
        await fill("Outside-plan activity 1 name", "Phone call");
        await fill("Outside-plan activity 1 started", `${day}T09:20`);
        await fill("Outside-plan activity 1 ended", `${day}T09:35`);
        assert.equal(Number(input("Actual activity minutes").value), 45);
        await submit(2);
        assert.equal(current.timeRecords?.length, 3);
        const summary = getConfirmedDay(current, day, now);
        assert.equal(summary.totalMs, 60 * 60_000);
        assert.equal(summary.unplannedMs, 15 * 60_000);
        assert.equal(current.activityReports?.length, 1);
        assert.equal(current.activities[0].segments.length, 1);
        await saveData(current);
        const reloaded = await loadData();
        assert.deepEqual(reloaded, current);
        assert.equal(
          getConfirmedDay(reloaded, day, now).totalMs,
          summary.totalMs,
        );
        assert.equal(getPendingReports(reloaded).length, 0);
      },
    );
    await t.test(
      "manual actual amounts are not silently reduced and errors keep the report open",
      async () => {
        await mount();
        await fill("Actual activity minutes", "6");
        await fill("Actual activity minutes", "60");
        await click("Add outside-plan activity");
        assert.equal(input("Actual activity minutes").value, "60");
        assert.equal(button("Confirm actual time").disabled, true);
        await click("Remove outside-plan activity 1");
        saveFailure = true;
        await submit();
        assert.equal(commits, 0);
        assert.equal(closes, 0);
        assert.match(
          document.querySelector('[role="alert"]')?.textContent ?? "",
          /Could not save/,
        );
        saveFailure = false;
        await click("Add outside-plan activity");
        await fill("Actual activity minutes", "0");
        await fill("Outside-plan activity 1 name", "Future claim");
        await fill("Outside-plan activity 1 started", `${day}T13:00`);
        await fill("Outside-plan activity 1 ended", `${day}T13:05`);
        await submit();
        assert.equal(commits, 0);
        assert.equal(closes, 0);
        assert.match(
          document.querySelector('[role="alert"]')?.textContent ?? "",
          /already happened/,
        );
      },
    );
    await t.test(
      "local midnight boundaries split confirmed work into the right daily totals",
      async () => {
        await mount(
          fixture(dateAt("2026-11-17", "23:50"), dateAt(day, "00:10")),
        );
        await click("Add outside-plan activity");
        await fill("Outside-plan activity 1 name", "Snack");
        await fill("Outside-plan activity 1 started", `${day}T00:00`);
        await fill("Outside-plan activity 1 ended", `${day}T00:05`);
        assert.equal(Number(input("Actual activity minutes").value), 15);
        await submit();
        assert.equal(
          getConfirmedDay(current, "2026-11-17", now).totalMs,
          10 * 60_000,
        );
        assert.equal(getConfirmedDay(current, day, now).totalMs, 10 * 60_000);
        assert.equal(
          getConfirmedDay(current, day, now).unplannedMs,
          5 * 60_000,
        );
      },
    );
  } finally {
    await act(async () => root.unmount());
    Date.now = realNow;
    dom.window.close();
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
