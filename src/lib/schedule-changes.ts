import type {
  AppData,
  Occurrence,
  OccurrenceOverride,
  ScheduleItem,
} from "../types";
import {
  conflictsFor,
  occurrencesForDate,
  seriesConflicts,
  shiftDate,
  updateOverride,
  firstOccurrenceForSeries,
} from "./schedule.ts";
import { validateImport } from "./storage.ts";

export type ScheduleAction =
  | { kind: "add"; item: ScheduleItem }
  | { kind: "update-series"; item: ScheduleItem }
  | { kind: "occurrence"; key: string; patch: Partial<OccurrenceOverride> }
  | { kind: "delete-series"; id: string };
export interface ScheduleProposal {
  stamp: string;
  actions: ScheduleAction[];
  keep: string[];
}
export interface PlanConflict {
  a: Occurrence;
  b: Occurrence;
  target: Occurrence;
  pair: string;
}
export const scheduleStamp = (data: AppData) =>
  JSON.stringify([data.schedules, data.overrides]);
export const conflictPair = (a: Occurrence, b: Occurrence) =>
  [a.key, b.key].sort().join("|");
export const preferredConflictTarget = (a: Occurrence, b: Occurrence) =>
  !a.fixed && b.fixed ? a : b;

function applyActions(data: AppData, actions: ScheduleAction[]): AppData {
  let next = data;
  for (const action of actions) {
    if (action.kind === "add") {
      if (next.schedules.some((s) => s.id === action.item.id))
        throw new Error("This schedule has already been saved.");
      const item = action.item;
      if (
        next.schedules.some(
          (s) =>
            s.name.trim().toLowerCase() === item.name.trim().toLowerCase() &&
            s.date === item.date &&
            s.startTime === item.startTime &&
            s.repeat === item.repeat &&
            [...s.weekdays].sort().join() ===
              [...item.weekdays].sort().join() &&
            !next.overrides.some(
              (o) =>
                o.key === s.id + ":" + s.date &&
                (o.skipped || (o.startTime && o.startTime !== item.startTime)),
            ),
        )
      )
        throw new Error("That activity is already scheduled at that time.");
      next = { ...next, schedules: [...next.schedules, item] };
    } else if (action.kind === "update-series") {
      if (!next.schedules.some((s) => s.id === action.item.id))
        throw new Error("That series is no longer available.");
      next = {
        ...next,
        schedules: next.schedules.map((s) =>
          s.id === action.item.id ? action.item : s,
        ),
      };
    } else if (action.kind === "delete-series") {
      if (!next.schedules.some((s) => s.id === action.id))
        throw new Error("That series is no longer available.");
      next = {
        ...next,
        schedules: next.schedules.filter((s) => s.id !== action.id),
        overrides: next.overrides.filter(
          (o) => !o.key.startsWith(action.id + ":"),
        ),
      };
    } else {
      if (!next.schedules.some((s) => action.key.startsWith(s.id + ":")))
        throw new Error("That activity is no longer available.");
      next = updateOverride(next, action.key, action.patch);
    }
  }
  // Reuse the existing complete data validator; timer records and preferences never come from a proposal.
  return validateImport({ data: next }).data;
}

export function inspectProposal(data: AppData, proposal: ScheduleProposal) {
  if (proposal.stamp !== scheduleStamp(data))
    throw new Error(
      "Your schedule changed. Please review the request again before saving.",
    );
  const next = applyActions(data, proposal.actions);
  for (const action of proposal.actions)
    if (
      (action.kind === "add" || action.kind === "update-series") &&
      !firstOccurrenceForSeries(next, action.item.id)
    ) {
      // An explicit skip of the first week is valid; validate the unskipped recurrence bounds below instead.
      const bounds = { ...next, overrides: [] };
      if (!firstOccurrenceForSeries(bounds, action.item.id))
        throw new Error(
          "The selected repeat days have no occurrence before the recurrence end date.",
        );
    }
  const initial = applyActions(
    data,
    proposal.actions.filter((a) => a.kind !== "occurrence"),
  );
  const conflicts = new Map<string, PlanConflict>();
  for (const action of proposal.actions) {
    if (
      action.kind === "delete-series" ||
      (action.kind === "occurrence" &&
        !action.patch.startTime &&
        !action.patch.durationMin)
    )
      continue;
    const id =
      action.kind === "occurrence" ? action.key.slice(0, -11) : action.item.id;
    const dates = action.kind === "occurrence" ? [action.key.slice(-10)] : [];
    const candidates = dates.flatMap((date) =>
      occurrencesForDate(next, date).filter((o) => o.id === id),
    );
    const pairs: [Occurrence, Occurrence][] = candidates.flatMap((a) =>
      conflictsFor(next, a).map((b) => [a, b] as [Occurrence, Occurrence]),
    );
    if (action.kind !== "occurrence") {
      for (const originalOther of seriesConflicts(
        initial,
        id,
        action.item.date,
      )) {
        const originalOwn = [-2, -1, 0, 1, 2]
          .flatMap((n) =>
            occurrencesForDate(initial, shiftDate(originalOther.date, n)),
          )
          .find(
            (o) =>
              o.id === id &&
              o.start < originalOther.end &&
              originalOther.start < o.end,
          );
        const a =
          originalOwn &&
          occurrencesForDate(next, originalOwn.date).find(
            (o) => o.key === originalOwn.key,
          );
        const b = occurrencesForDate(next, originalOther.date).find(
          (o) => o.key === originalOther.key,
        );
        if (a && b && a.start < b.end && b.start < a.end) pairs.push([a, b]);
      }
    }
    for (const [a, b] of pairs) {
      const pair = conflictPair(a, b);
      if (!proposal.keep.includes(pair))
        conflicts.set(pair, {
          a,
          b,
          target: preferredConflictTarget(a, b),
          pair,
        });
    }
  }
  return {
    data: next,
    conflicts: [...conflicts.values()].sort((a, b) => a.a.start - b.a.start),
  };
}

export function commitProposal(
  data: AppData,
  proposal: ScheduleProposal,
): AppData {
  const result = inspectProposal(data, proposal);
  if (result.conflicts.length)
    throw new Error("Resolve the overlapping activities before confirming.");
  // Changed occurrences can be reminded at their new time; explicit dismissals for unchanged ones stay intact.
  const reminders = data.reminders.filter((r) => {
    const before = occurrencesForDate(data, r.key.slice(-10)).find(
      (o) => o.key === r.key,
    );
    const after = occurrencesForDate(result.data, r.key.slice(-10)).find(
      (o) => o.key === r.key,
    );
    return (
      before &&
      after &&
      before.start === after.start &&
      before.end === after.end &&
      before.remindBeforeMin === after.remindBeforeMin
    );
  });
  return { ...result.data, reminders };
}
