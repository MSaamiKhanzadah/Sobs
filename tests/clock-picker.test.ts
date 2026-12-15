import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { act, createElement, useState } from "react";
import { build, stop } from "esbuild";
import { JSDOM } from "jsdom";

// Interaction tests; native focus trapping, pointer geometry, and mobile rendering still need a browser.
test("clock time fields stage accessible 12-hour selections and commit only on OK", async (t) => {
  const output = path.resolve("artifacts/clock-picker-test.mjs");
  await mkdir(path.dirname(output), { recursive: true });
  try {
    const bundled = await build({
      entryPoints: [path.resolve("src/components/ClockTimeInput.tsx")],
      bundle: true,
      write: false,
      platform: "node",
      format: "esm",
      packages: "external",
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
    {
      url: "http://localhost:5173",
      pretendToBeVisual: true,
    },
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
    "KeyboardEvent",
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
  const { createRoot } = await import("react-dom/client");
  const { default: ClockTimeInput } = await import(pathToFileURL(output).href);
  const root = createRoot(document.getElementById("root")!);
  const changes: string[] = [];
  function Fixture() {
    const [start, setStart] = useState("09:15");
    const [end, setEnd] = useState("13:30");
    return createElement(
      "form",
      {
        onSubmit: (event) => {
          event.preventDefault();
          assert.fail("Picker buttons must not submit the schedule form");
        },
      },
      createElement(ClockTimeInput, {
        label: "Start time",
        value: start,
        onChange: (value: string) => {
          changes.push(value);
          setStart(value);
        },
      }),
      createElement(ClockTimeInput, {
        label: "End time",
        value: end,
        onChange: (value: string) => {
          changes.push(value);
          setEnd(value);
        },
      }),
    );
  }
  const click = async (element: HTMLElement) => {
    await act(async () => element.click());
  };
  const trigger = (label: string) => {
    const element = [
      ...document.querySelectorAll<HTMLButtonElement>(
        'button[aria-haspopup="dialog"]',
      ),
    ].find((button) =>
      button.getAttribute("aria-label")?.startsWith(`${label}:`),
    );
    assert.ok(element, `Expected picker field ${label}`);
    return element;
  };
  const dialog = () => {
    const element = document.querySelector<HTMLDialogElement>("dialog[open]");
    assert.ok(element, "Clock dialog is open");
    return element;
  };
  const button = (name: string) => {
    const element = [
      ...dialog().querySelectorAll<HTMLButtonElement>("button"),
    ].find(
      (item) =>
        (item.getAttribute("aria-label") ?? item.textContent?.trim()) === name,
    );
    assert.ok(element, `Expected clock button ${name}`);
    return element;
  };
  const input = (name: string) => {
    const element = dialog().querySelector<HTMLInputElement>(
      `[aria-label="${name}"]`,
    );
    assert.ok(element, `Expected numeric ${name} field`);
    return element;
  };
  const fill = async (name: string, value: string) => {
    await act(async () => {
      const element = input(name);
      Object.getOwnPropertyDescriptor(
        browser.HTMLInputElement.prototype,
        "value",
      )!.set!.call(element, value);
      element.dispatchEvent(new browser.Event("input", { bubbles: true }));
    });
  };
  try {
    await act(async () => root.render(createElement(Fixture)));
    await t.test(
      "both full fields open the circular dialog without a native time input",
      async () => {
        assert.equal(document.querySelector('input[type="time"]'), null);
        for (const label of ["Start time", "End time"]) {
          const field = trigger(label);
          await click(field);
          assert.equal(
            document.activeElement,
            dialog().querySelector('[aria-label="Choose hours"]'),
          );
          const name =
            dialog().getAttribute("aria-label") ??
            document.getElementById(dialog().getAttribute("aria-labelledby")!)
              ?.textContent;
          assert.equal(name, `Choose ${label.toLowerCase()}`);
          assert.equal(
            dialog().querySelectorAll(
              'button[aria-label$=" hour"], button[aria-label$=" hours"]',
            ).length,
            12,
          );
          await click(button("Cancel"));
          assert.equal(document.activeElement, field);
          // The displayed value is part of the trigger, not a separate icon hit target.
          const textTarget = [
            ...field.querySelectorAll<HTMLElement>("span"),
          ].find((node) => /\d+:\d+/.test(node.textContent ?? ""));
          assert.ok(textTarget);
          await click(textTarget);
          assert.ok(dialog());
          await click(button("Cancel"));
        }
        assert.deepEqual(changes, []);
      },
    );
    await t.test(
      "hour and minute dial selections, AM/PM, and OK commit HH:mm only once",
      async () => {
        await click(trigger("Start time"));
        assert.equal(button("9 hours").getAttribute("aria-pressed"), "true");
        await click(button("10 hours"));
        assert.equal(input("Hours").value, "10");
        await click(button("25 minutes"));
        assert.equal(button("25 minutes").getAttribute("aria-pressed"), "true");
        await click(button("PM"));
        assert.equal(button("PM").getAttribute("aria-pressed"), "true");
        assert.deepEqual(changes, []);
        await click(button("OK"));
        assert.deepEqual(changes, ["22:25"]);
        assert.equal(
          trigger("Start time").getAttribute("aria-label"),
          "Start time: 10:25 PM",
        );
        assert.equal(document.activeElement, trigger("Start time"));
      },
    );
    await t.test(
      "Cancel and Escape discard edits and preserve the other field",
      async () => {
        await click(trigger("Start time"));
        await fill("Hours", "4");
        await fill("Minutes", "17");
        await click(button("AM"));
        await click(button("Cancel"));
        assert.deepEqual(changes, ["22:25"]);
        await click(trigger("Start time"));
        assert.equal(input("Hours").value, "10");
        assert.equal(Number(input("Minutes").value), 25);
        await fill("Hours", "8");
        // Native dialog Escape dispatches cancel; jsdom does not synthesize it from keydown.
        await act(async () => {
          dialog().dispatchEvent(
            new browser.Event("cancel", { cancelable: true }),
          );
        });
        assert.equal(document.querySelector("dialog[open]"), null);
        assert.equal(document.activeElement, trigger("Start time"));
        assert.equal(
          trigger("End time").getAttribute("aria-label"),
          "End time: 1:30 PM",
        );
        assert.deepEqual(changes, ["22:25"]);
      },
    );
    await t.test(
      "arbitrary minutes, keyboard adjustments, midnight and noon use the existing 24-hour value format",
      async () => {
        await click(trigger("End time"));
        await fill("Hours", "12");
        await fill("Minutes", "0");
        await click(button("AM"));
        await click(button("OK"));
        assert.equal(changes.at(-1), "00:00");
        assert.equal(
          trigger("End time").getAttribute("aria-label"),
          "End time: 12:00 AM",
        );
        await click(trigger("End time"));
        await fill("Minutes", "16");
        await act(async () => {
          input("Minutes").focus();
          input("Minutes").dispatchEvent(
            new browser.KeyboardEvent("keydown", {
              key: "ArrowUp",
              bubbles: true,
              cancelable: true,
            }),
          );
        });
        assert.equal(Number(input("Minutes").value), 17);
        await click(button("PM"));
        await click(button("OK"));
        assert.equal(changes.at(-1), "12:17");
        assert.equal(
          trigger("Start time").getAttribute("aria-label"),
          "Start time: 10:25 PM",
        );
      },
    );
    await t.test(
      "pointer positions select exact minutes and invalid typed values cannot be confirmed",
      async () => {
        await click(trigger("End time"));
        await act(async () => input("Minutes").focus());
        const face = dialog().querySelector<HTMLDivElement>(
          '[aria-label="Choose minutes"]',
        )!;
        face.getBoundingClientRect = () => ({
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          width: 256,
          height: 256,
          right: 256,
          bottom: 256,
          toJSON() {},
        });
        face.setPointerCapture = () => {};
        face.releasePointerCapture = () => {};
        const point = async (type: string, minute: number) => {
          const angle = (minute * Math.PI) / 30;
          await act(async () => {
            face.dispatchEvent(
              new browser.MouseEvent(type, {
                bubbles: true,
                cancelable: true,
                button: 0,
                clientX: 128 + 100 * Math.sin(angle),
                clientY: 128 - 100 * Math.cos(angle),
              }),
            );
          });
        };
        await point("pointerdown", 18);
        await point("pointermove", 19);
        await point("pointerup", 19);
        assert.equal(Number(input("Minutes").value), 19);
        await click(button("OK"));
        assert.equal(changes.at(-1), "12:19");
        const count = changes.length;
        await click(trigger("End time"));
        await fill("Hours", "13");
        assert.equal(button("OK").disabled, true);
        await click(button("OK"));
        assert.equal(changes.length, count);
        await fill("Hours", "12");
        await fill("Minutes", "60");
        assert.equal(button("OK").disabled, true);
        await click(button("Cancel"));
        assert.equal(changes.length, count);
      },
    );
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
