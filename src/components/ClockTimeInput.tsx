import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { Clock3 } from "lucide-react";

interface Props {
  label: string;
  /** Local wall-clock time, unchanged from the schedule's HH:mm format. */
  value: string;
  onChange: (value: string) => void;
}
type Mode = "hours" | "minutes";
const pad = (n: number) => String(n).padStart(2, "0");

export default function ClockTimeInput({ label, value, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [hour, minute] = value.split(":").map(Number);
  const display = `${hour % 12 || 12}:${pad(minute)} ${hour >= 12 ? "PM" : "AM"}`;
  return (
    <>
      <label className="field" htmlFor={id}>
        {label}
        <button
          ref={trigger}
          id={id}
          type="button"
          className="input flex w-full items-center justify-between gap-3 text-left"
          aria-label={`${label}: ${display}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen(true)}
        >
          <span>{display}</span>
          <Clock3
            size={17}
            aria-hidden="true"
            className="shrink-0 text-[var(--muted)]"
          />
        </button>
      </label>
      {open &&
        createPortal(
          <ClockDialog
            label={label}
            value={value}
            onCancel={() => setOpen(false)}
            onConfirm={(next) => {
              onChange(next);
              setOpen(false);
            }}
            restoreFocus={() => {
              if (trigger.current?.isConnected) trigger.current.focus();
            }}
          />,
          document.body,
        )}
    </>
  );
}

function ClockDialog({
  label,
  value,
  onCancel,
  onConfirm,
  restoreFocus,
}: {
  label: string;
  value: string;
  onCancel: () => void;
  onConfirm: (value: string) => void;
  restoreFocus: () => void;
}) {
  const [initialHour, initialMinute] = value.split(":").map(Number);
  const [hour, setHour] = useState(String(initialHour % 12 || 12));
  const [minute, setMinute] = useState(pad(initialMinute));
  const [period, setPeriod] = useState(initialHour >= 12 ? "PM" : "AM");
  const [mode, setMode] = useState<Mode>("hours");
  const dialog = useRef<HTMLDialogElement>(null);
  const dial = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const id = useId();
  const valid =
    /^\d{1,2}$/.test(hour) &&
    +hour >= 1 &&
    +hour <= 12 &&
    /^\d{1,2}$/.test(minute) &&
    +minute >= 0 &&
    +minute <= 59;
  const selected = mode === "hours" ? +hour : +minute;
  const angle = selected * (mode === "hours" ? 30 : 6);
  const values = Array.from({ length: 12 }, (_, i) =>
    mode === "hours" ? i || 12 : i * 5,
  );

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    // Start on the clock so opening it does not summon a mobile keyboard.
    dial.current?.focus();
    return () => {
      element.close();
      restoreFocus();
    };
  }, []);

  const confirm = () => {
    if (valid)
      onConfirm(
        `${pad((+hour % 12) + (period === "PM" ? 12 : 0))}:${pad(+minute)}`,
      );
  };
  const setPart = (next: number, part = mode) => {
    if (part === "hours") setHour(String(next));
    else setMinute(pad(next));
  };
  const advance = () => {
    if (mode === "hours") setMode("minutes");
    dial.current?.focus();
  };
  const keys = (event: KeyboardEvent, part = mode) => {
    const max = part === "hours" ? 12 : 59;
    const min = part === "hours" ? 1 : 0;
    const current = part === "hours" ? +hour : +minute;
    const delta = ["ArrowUp", "ArrowRight"].includes(event.key)
      ? 1
      : ["ArrowDown", "ArrowLeft"].includes(event.key)
        ? -1
        : 0;
    if (delta || event.key === "Home" || event.key === "End") {
      event.preventDefault();
      setPart(
        event.key === "Home"
          ? min
          : event.key === "End"
            ? max
            : ((current - min + delta + max - min + 1) % (max - min + 1)) + min,
        part,
      );
    } else if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (event.currentTarget === dial.current && mode === "hours") advance();
      else confirm();
    }
  };
  const point = (event: PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - bounds.left - bounds.width / 2;
    const y = event.clientY - bounds.top - bounds.height / 2;
    if (Math.hypot(x, y) < 12) return;
    const degrees = ((Math.atan2(x, -y) * 180) / Math.PI + 360) % 360;
    const count = mode === "hours" ? 12 : 60;
    const next = Math.round((degrees / 360) * count) % count;
    setPart(mode === "hours" ? next || 12 : next);
  };

  return (
    <dialog
      ref={dialog}
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-help`}
      className="native-modal w-[min(352px,calc(100%-24px))] rounded-[24px] p-5 text-[var(--text)]"
      onCancel={(event) => {
        event.preventDefault();
        // Portals still bubble React events to the Schedule editor's dialog.
        event.stopPropagation();
        onCancel();
      }}
    >
      <h2 id={`${id}-title`} className="mb-4 text-base">
        Choose {label.toLowerCase()}
      </h2>
      <div className="mb-5 flex items-center justify-center gap-2">
        {(["hours", "minutes"] as const).map((part, index) => (
          <div key={part} className="flex items-center gap-2">
            {index === 1 && (
              <span aria-hidden="true" className="text-3xl">
                :
              </span>
            )}
            <input
              type="number"
              inputMode="numeric"
              aria-label={part === "hours" ? "Hours" : "Minutes"}
              min={part === "hours" ? 1 : 0}
              max={part === "hours" ? 12 : 59}
              step={1}
              value={part === "hours" ? hour : minute}
              onFocus={(event) => {
                setMode(part);
                event.currentTarget.select();
              }}
              onChange={(event) =>
                part === "hours"
                  ? setHour(event.target.value)
                  : setMinute(event.target.value)
              }
              onKeyDown={(event) => keys(event, part)}
              className={`h-16 w-[72px] min-w-0 appearance-none rounded-xl border-2 text-center text-3xl tabular-nums [-moz-appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none ${mode === part ? "border-[var(--accent)] bg-[var(--green-light)]" : "border-transparent bg-[var(--soft)]"}`}
            />
          </div>
        ))}
        <div
          className="ml-1 flex flex-col overflow-hidden rounded-lg border border-[var(--border)]"
          aria-label="AM or PM"
          role="group"
        >
          {["AM", "PM"].map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={period === p}
              onClick={() => setPeriod(p)}
              className={`min-h-9 px-3 text-xs font-semibold ${period === p ? "bg-[var(--accent)] text-[var(--accent-contrast)]" : "bg-[var(--surface)]"}`}
            >
              {p}
            </button>
          ))}
        </div>
      </div>
      <div
        ref={dial}
        role="group"
        tabIndex={0}
        aria-label={`Choose ${mode}`}
        aria-describedby={`${id}-selection ${id}-help`}
        onKeyDown={keys}
        className="relative mx-auto size-[min(256px,70vw)] touch-none rounded-full bg-[var(--soft)] select-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--accent)]"
        onPointerDown={(event) => {
          if (
            event.button !== 0 ||
            (event.target as HTMLElement).closest("button")
          )
            return;
          event.preventDefault();
          dragging.current = true;
          event.currentTarget.setPointerCapture(event.pointerId);
          event.currentTarget.focus();
          point(event);
        }}
        onPointerMove={(event) => {
          if (dragging.current) point(event);
        }}
        onPointerUp={(event) => {
          if (!dragging.current) return;
          point(event);
          dragging.current = false;
          event.currentTarget.releasePointerCapture(event.pointerId);
          advance();
        }}
        onPointerCancel={() => {
          dragging.current = false;
        }}
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-1/2 top-1/2 h-[38%] w-0.5 origin-top bg-[var(--accent)]"
          style={{ transform: `translateX(-50%) rotate(${angle + 180}deg)` }}
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-1/2 top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--accent)]"
        />
        {mode === "minutes" && selected % 5 !== 0 && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--accent)]"
            style={{
              left: `${50 + 38 * Math.sin((angle * Math.PI) / 180)}%`,
              top: `${50 - 38 * Math.cos((angle * Math.PI) / 180)}%`,
            }}
          />
        )}
        {values.map((n, i) => (
          <button
            key={`${mode}-${n}`}
            type="button"
            tabIndex={-1}
            aria-label={
              mode === "hours"
                ? `${n} ${n === 1 ? "hour" : "hours"}`
                : `${pad(n)} minutes`
            }
            aria-pressed={selected === n}
            onClick={() => {
              setPart(n);
              advance();
            }}
            className={`absolute grid size-10 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full text-sm font-medium ${selected === n ? "bg-[var(--accent)] text-[var(--accent-contrast)]" : "hover:bg-[var(--green-light)]"}`}
            style={{
              left: `${50 + 38 * Math.sin((i * Math.PI) / 6)}%`,
              top: `${50 - 38 * Math.cos((i * Math.PI) / 6)}%`,
            }}
          >
            {mode === "hours" ? n : pad(n)}
          </button>
        ))}
      </div>
      <span id={`${id}-selection`} className="sr-only" aria-live="polite">
        {mode === "hours" ? hour : minute} {mode} selected
      </span>
      <p
        id={`${id}-help`}
        className="mt-4 text-center text-xs leading-relaxed text-[var(--muted)]"
      >
        Tap or drag the clock, or type a time above. Arrow keys adjust the
        selected value.
      </p>
      {!valid && (
        <p role="alert" className="mt-2 text-center text-xs text-[var(--text)]">
          Use an hour from 1 to 12 and minutes from 00 to 59.
        </p>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className="button secondary" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="button primary"
          disabled={!valid}
          onClick={confirm}
        >
          OK
        </button>
      </div>
    </dialog>
  );
}
