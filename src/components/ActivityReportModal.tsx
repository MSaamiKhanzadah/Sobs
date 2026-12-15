import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { AppData } from "../types";
import {
  confirmActivityReport,
  getPendingReports,
  intervalDuration,
  subtractIntervals,
  type TimeRecordDraft,
} from "../lib/tracking";
import { formatDuration } from "../lib/history";
import Modal from "./Modal";

interface Props {
  data: AppData;
  activityId: string;
  through: number;
  onSave: (update: (data: AppData) => AppData) => void;
  onClose: () => void;
}
interface Extra {
  key: string;
  name: string;
  categoryId: string;
  start: string;
  end: string;
}
const pad = (value: number) => String(value).padStart(2, "0");
function localInput(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${String(date.getMilliseconds()).padStart(3, "0")}`;
}
const intervalLabel = (timestamp: number) =>
  new Date(timestamp).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

/** Reports are explicit claims. Closing this dialog leaves all timer estimates unconfirmed. */
export default function ActivityReportModal({
  data,
  activityId,
  through,
  onSave,
  onClose,
}: Props) {
  const [actual, setActual] = useState<string | null>(null);
  const [extras, setExtras] = useState<Extra[]>([]);
  const [error, setError] = useState("");
  const pending = getPendingReports(data).find(
    (report) => report.activity.id === activityId,
  );
  const activity =
    pending?.activity ?? data.activities.find((item) => item.id === activityId);
  const segments = (pending?.segments ?? [])
    .map((segment) => ({
      start: segment.start,
      end: Math.min(segment.end, through),
    }))
    .filter((segment) => segment.end > segment.start);
  const drafts: TimeRecordDraft[] = extras.map((extra) => ({
    name: extra.name,
    categoryId: extra.categoryId,
    start: new Date(extra.start).getTime(),
    end: new Date(extra.end).getTime(),
    kind: "unplanned",
  }));
  const available = subtractIntervals(segments, [
    ...(data.timeRecords ?? []),
    ...drafts.filter(
      (draft) =>
        Number.isFinite(draft.start) &&
        Number.isFinite(draft.end) &&
        draft.end > draft.start,
    ),
  ]);
  const availableMinutes = intervalDuration(available) / 60_000;
  // Six decimal places round back to the original millisecond in the ledger.
  // Use the displayed amount for submission too, never a hidden higher value.
  const suggestedMinutes = Math.floor(availableMinutes * 1_000_000) / 1_000_000;
  const displayedMinutes = actual ?? String(suggestedMinutes);
  const proposedMinutes = Number(displayedMinutes);
  const invalidActual =
    actual === "" ||
    !Number.isFinite(proposedMinutes) ||
    proposedMinutes < 0 ||
    Math.round(proposedMinutes * 60_000) > intervalDuration(available);
  const updateExtra = (key: string, patch: Partial<Extra>) =>
    setExtras((items) =>
      items.map((item) => (item.key === key ? { ...item, ...patch } : item)),
    );
  const addExtra = () => {
    const last = segments.at(-1);
    const end = last?.end ?? through;
    setExtras((items) => [
      ...items,
      {
        key: crypto.randomUUID(),
        name: "",
        categoryId: activity?.categoryId ?? data.categories[0]?.id ?? "other",
        start: localInput(
          Math.max(last?.start ?? end - 5 * 60_000, end - 5 * 60_000),
        ),
        end: localInput(end),
      },
    ]);
  };
  return (
    <Modal title="Confirm actual activity" onClose={onClose}>
      {!segments.length ? (
        <>
          <p className="modal-intro">
            There are no new timer intervals to report for this activity.
          </p>
          <div className="modal-actions">
            <button
              type="button"
              className="button secondary"
              onClick={onClose}
            >
              Close
            </button>
          </div>
        </>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setError("");
            if (invalidActual) {
              setError(
                "Enter an actual duration within the available timer intervals. Adjust the intervals in History if you worked at another time.",
              );
              return;
            }
            try {
              onSave((current) =>
                confirmActivityReport(
                  current,
                  activityId,
                  through,
                  proposedMinutes,
                  drafts,
                  Date.now(),
                ),
              );
              onClose();
            } catch (failure) {
              setError(
                failure instanceof Error
                  ? failure.message
                  : "The report could not be saved. Please try again.",
              );
            }
          }}
        >
          <p className="modal-intro">
            The timer suggests{" "}
            <strong>{formatDuration(intervalDuration(segments))}</strong> for{" "}
            <strong>{activity?.name}</strong>. This is an estimate, not
            confirmed work.
          </p>
          <ul
            className="mb-4 space-y-1 text-xs text-[var(--muted)]"
            aria-label="Unconfirmed timer intervals"
          >
            {segments.map((segment) => (
              <li key={`${segment.start}:${segment.end}`}>
                {intervalLabel(segment.start)} – {intervalLabel(segment.end)}
              </li>
            ))}
          </ul>
          <label className="field">
            How many minutes did you actually spend on {activity?.name}?
            <input
              className="input"
              aria-label="Actual activity minutes"
              type="number"
              min="0"
              step="any"
              required
              value={displayedMinutes}
              onFocus={() => {
                if (actual === null) setActual(displayedMinutes);
              }}
              onChange={(event) => setActual(event.target.value)}
            />
          </label>
          <p className="field-help mb-4">
            Up to {suggestedMinutes} minutes remain after outside-plan intervals
            and previously confirmed records. Enter 0 if none was done. A
            partial report uses the earliest available timer intervals; you can
            edit exact times in History.
          </p>
          <h3 className="mb-2 text-sm">
            Did you do anything outside your original plan?
          </h3>
          <p className="mb-3 text-xs leading-relaxed text-[var(--muted)]">
            Add each activity and when it happened. Overlapping time is assigned
            to the newly confirmed activity once, never counted twice.
          </p>
          <div className="space-y-3">
            {extras.map((extra, index) => {
              const duration =
                new Date(extra.end).getTime() - new Date(extra.start).getTime();
              return (
                <fieldset
                  key={extra.key}
                  className="rounded-xl border border-[var(--border)] p-3"
                >
                  <legend className="px-1 text-xs">
                    Outside-plan activity {index + 1}
                  </legend>
                  <label className="field">
                    Activity name
                    <input
                      className="input"
                      aria-label={`Outside-plan activity ${index + 1} name`}
                      required
                      maxLength={200}
                      value={extra.name}
                      onChange={(event) =>
                        updateExtra(extra.key, { name: event.target.value })
                      }
                    />
                  </label>
                  <label className="field">
                    Category
                    <select
                      className="input"
                      value={extra.categoryId}
                      onChange={(event) =>
                        updateExtra(extra.key, {
                          categoryId: event.target.value,
                        })
                      }
                    >
                      {data.categories.map((category) => (
                        <option key={category.id} value={category.id}>
                          {category.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="field min-w-0">
                      Started
                      <input
                        className="input min-w-0"
                        type="datetime-local"
                        step="0.001"
                        aria-label={`Outside-plan activity ${index + 1} started`}
                        required
                        value={extra.start}
                        onChange={(event) =>
                          updateExtra(extra.key, { start: event.target.value })
                        }
                      />
                    </label>
                    <label className="field min-w-0">
                      Ended
                      <input
                        className="input min-w-0"
                        type="datetime-local"
                        step="0.001"
                        aria-label={`Outside-plan activity ${index + 1} ended`}
                        required
                        value={extra.end}
                        onChange={(event) =>
                          updateExtra(extra.key, { end: event.target.value })
                        }
                      />
                    </label>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span>
                      {Number.isFinite(duration) && duration > 0
                        ? `${formatDuration(duration)} outside the plan`
                        : "Choose an end after the start"}
                    </span>
                    <button
                      type="button"
                      className="text-button"
                      aria-label={`Remove outside-plan activity ${index + 1}`}
                      onClick={() =>
                        setExtras((items) =>
                          items.filter((item) => item.key !== extra.key),
                        )
                      }
                    >
                      <Trash2 size={14} /> Remove
                    </button>
                  </div>
                </fieldset>
              );
            })}
          </div>
          <button
            type="button"
            className="button secondary mt-3"
            onClick={addExtra}
          >
            <Plus size={15} /> Add outside-plan activity
          </button>
          {invalidActual && (
            <p className="form-error mt-3" role="alert">
              Actual minutes must be between 0 and {suggestedMinutes}.
              Outside-plan time cannot also be counted for {activity?.name}.
            </p>
          )}
          {error && (
            <p className="form-error mt-3" role="alert">
              {error}
            </p>
          )}
          <div className="modal-actions">
            <button
              type="button"
              className="button secondary"
              onClick={onClose}
            >
              Not now
            </button>
            <button
              type="submit"
              className="button primary"
              disabled={invalidActual}
            >
              Confirm actual time
            </button>
          </div>
          <p className="mt-3 text-xs text-[var(--muted)]">
            Not now leaves this report pending. Confirming time does not mark
            the scheduled task complete.
          </p>
        </form>
      )}
    </Modal>
  );
}
