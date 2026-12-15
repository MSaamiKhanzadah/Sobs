import type {
  Activity,
  AppData,
  ConfirmedTimeRecord,
  Segment,
  TimeClassification,
} from "../types";
import { liveSegment } from "./timer.ts";
import { dateAt, localDate, shiftDate } from "./schedule.ts";
import { classificationLabels } from "../types.ts";

export type TimeRecordDraft = Omit<
  ConfirmedTimeRecord,
  "id" | "confirmedAt" | "updatedAt"
> & { id?: string };
export interface PendingActivityReport {
  activity: Activity;
  segments: Segment[];
  through: number;
  durationMs: number;
}
export interface ConfirmedDayRecord extends Segment {
  record: ConfirmedTimeRecord;
  durationMs: number;
}

/** Half-open intervals: adjacent intervals meet without sharing a millisecond. */
export function mergeIntervals(segments: Segment[]): Segment[] {
  const merged: Segment[] = [];
  for (const interval of segments
    .filter((s) => s.end > s.start)
    .sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && interval.start <= last.end)
      last.end = Math.max(last.end, interval.end);
    else merged.push({ start: interval.start, end: interval.end });
  }
  return merged;
}
export const intervalDuration = (segments: Segment[]) =>
  mergeIntervals(segments).reduce((total, s) => total + s.end - s.start, 0);

export function subtractIntervals(
  segments: Segment[],
  removed: Segment[],
): Segment[] {
  const result: Segment[] = [];
  const exclusions = mergeIntervals(removed);
  let index = 0;
  for (const segment of mergeIntervals(segments)) {
    let start = segment.start;
    while (index < exclusions.length && exclusions[index].end <= start) index++;
    for (
      let i = index;
      i < exclusions.length && exclusions[i].start < segment.end;
      i++
    ) {
      const cut = exclusions[i];
      if (cut.start > start)
        result.push({ start, end: Math.min(cut.start, segment.end) });
      start = Math.max(start, cut.end);
      if (start >= segment.end) break;
    }
    if (start < segment.end) result.push({ start, end: segment.end });
  }
  return result;
}

function pendingSegments(data: AppData, activity: Activity): Segment[] {
  const reviewed =
    data.activityReports?.find((r) => r.activityId === activity.id)?.through ??
    -Infinity;
  return mergeIntervals(
    activity.segments.map((s) => ({
      start: Math.max(s.start, reviewed),
      end: s.end,
    })),
  );
}

export function getPendingReports(data: AppData): PendingActivityReport[] {
  return data.activities.flatMap((activity) => {
    const segments = pendingSegments(data, activity);
    return segments.length
      ? [
          {
            activity,
            segments,
            through: segments.at(-1)!.end,
            durationMs: intervalDuration(segments),
          },
        ]
      : [];
  });
}

function checkedDraft(
  data: AppData,
  draft: TimeRecordDraft,
  now: number,
): TimeRecordDraft {
  if (!draft.name.trim() || draft.name.trim().length > 200)
    throw new Error("Enter an activity name of up to 200 characters.");
  if (!data.categories.some((c) => c.id === draft.categoryId))
    throw new Error("Choose an existing category.");
  if (
    ![draft.start, draft.end, now].every(
      (n) => Number.isFinite(n) && n >= 0 && n <= 8_640_000_000_000_000,
    ) ||
    draft.end <= draft.start
  )
    throw new Error("Choose a valid start and end interval.");
  if (draft.end > now)
    throw new Error("Only confirm time that has already happened.");
  if (draft.kind !== "planned" && draft.kind !== "unplanned")
    throw new Error("Choose planned or unplanned time.");
  if (
    draft.classification !== undefined &&
    !Object.hasOwn(classificationLabels, draft.classification)
  )
    throw new Error("Choose a valid time classification.");
  if (
    draft.activityId !== undefined &&
    !data.activities.some((a) => a.id === draft.activityId)
  )
    throw new Error("That activity record no longer exists.");
  if (
    draft.scheduleKey !== undefined &&
    (!draft.scheduleKey.trim() || draft.scheduleKey.length > 200)
  )
    throw new Error("Choose a valid scheduled occurrence.");
  if (draft.id !== undefined && (!draft.id.trim() || draft.id.length > 240))
    throw new Error("Invalid time record ID.");
  return { ...draft, name: draft.name.trim() };
}

/** An explicit edit replaces one claim. Projection resolves overlap; timer evidence is never rewritten. */
export function saveTimeRecord(
  data: AppData,
  draft: TimeRecordDraft,
  now = Date.now(),
): AppData {
  const input = checkedDraft(data, draft, now);
  const prior = input.id
    ? data.timeRecords?.find((r) => r.id === input.id)
    : undefined;
  const latestUpdate = (data.timeRecords ?? []).reduce(
    (latest, r) => Math.max(latest, r.updatedAt),
    now,
  );
  const record: ConfirmedTimeRecord = {
    ...input,
    id: input.id ?? crypto.randomUUID(),
    confirmedAt: prior?.confirmedAt ?? now,
    updatedAt: latestUpdate,
  };
  return {
    ...data,
    timeRecords: [
      ...(data.timeRecords ?? []).filter((r) => r.id !== record.id),
      record,
    ],
  };
}

export function deleteTimeRecord(data: AppData, id: string): AppData {
  const records = data.timeRecords ?? [];
  if (!records.some((r) => r.id === id)) return data;
  return { ...data, timeRecords: records.filter((r) => r.id !== id) };
}

/** A user's classification does not change interval ownership or existing activity categories. */
export function classifyTimeRecord(
  data: AppData,
  id: string,
  classification?: TimeClassification,
): AppData {
  if (
    classification !== undefined &&
    !Object.hasOwn(classificationLabels, classification)
  )
    throw new Error("Choose a valid time classification.");
  if (!data.timeRecords?.some((r) => r.id === id)) return data;
  return {
    ...data,
    timeRecords: data.timeRecords.map((r) => {
      if (r.id !== id) return r;
      const next = { ...r };
      if (classification === undefined) delete next.classification;
      else next.classification = classification;
      return next;
    }),
  };
}

/** Confirm only the reported amount; omitted time stays untracked, not completed. */
export function confirmActivityReport(
  data: AppData,
  activityId: string,
  through: number,
  actualMinutes: number,
  extras: TimeRecordDraft[] = [],
  now = Date.now(),
): AppData {
  const previous = data.activityReports?.find(
    (r) => r.activityId === activityId,
  );
  // Replayed confirmation cannot create duplicate intervals or overwrite later corrections.
  if (previous && through <= previous.through) return data;
  const pending = getPendingReports(data).find(
    (r) => r.activity.id === activityId,
  );
  if (
    !pending ||
    !Number.isFinite(through) ||
    through > pending.through ||
    through <= pending.segments[0].start
  )
    throw new Error(
      "That timer report changed. Reopen it and review the current intervals.",
    );
  if (through > now || !Number.isFinite(now))
    throw new Error("Only confirm time that has already happened.");
  const candidates = mergeIntervals(
    pending.segments.map((s) => ({
      start: s.start,
      end: Math.min(s.end, through),
    })),
  );
  const outsidePlan = extras.map((draft) => {
    if (draft.kind !== "unplanned" || draft.id !== undefined)
      throw new Error(
        "Report additional activities as new unplanned intervals.",
      );
    return checkedDraft(data, draft, now);
  });
  const available = subtractIntervals(candidates, [
    ...(data.timeRecords ?? []),
    ...outsidePlan,
  ]);
  let amount = Math.round(actualMinutes * 60_000);
  if (
    !Number.isFinite(actualMinutes) ||
    actualMinutes < 0 ||
    amount > intervalDuration(available)
  )
    throw new Error(
      "Confirmed activity time cannot exceed the timer intervals left after outside-plan activities.",
    );
  const activity = pending.activity;
  let next = data;
  let index = 0;
  for (const interval of available) {
    if (amount <= 0) break;
    const duration = Math.min(interval.end - interval.start, amount);
    next = saveTimeRecord(
      next,
      {
        id: `report:${activity.id}:${through}:${index++}`,
        name: activity.name,
        categoryId: activity.categoryId,
        kind: activity.scheduleKey ? "planned" : "unplanned",
        activityId,
        ...(activity.scheduleKey ? { scheduleKey: activity.scheduleKey } : {}),
        start: interval.start,
        end: interval.start + duration,
      },
      now,
    );
    amount -= duration;
  }
  for (const draft of outsidePlan)
    next = saveTimeRecord(
      next,
      { ...draft, id: `report:${activity.id}:${through}:extra:${index++}` },
      now,
    );
  return {
    ...next,
    activityReports: [
      ...(data.activityReports ?? []).filter(
        (r) => r.activityId !== activityId,
      ),
      { activityId, through, reportedAt: now },
    ],
  };
}

/** Sweep interval endpoints; the most recently edited claim owns each instant. */
export function effectiveRecords(
  records: ConfirmedTimeRecord[],
  start: number,
  end: number,
): ConfirmedDayRecord[] {
  const ranked = records
    .map((record, index) => ({ record, index }))
    .filter(({ record }) => record.start < end && record.end > start)
    .sort(
      (a, b) => a.record.updatedAt - b.record.updatedAt || a.index - b.index,
    );
  const events = ranked
    .flatMap(({ record }, rank) => [
      { at: Math.max(start, record.start), rank, entering: true },
      { at: Math.min(end, record.end), rank, entering: false },
    ])
    .sort((a, b) => a.at - b.at);
  const active = new Set<number>();
  const heap: number[] = [];
  const push = (rank: number) => {
    heap.push(rank);
    let i = heap.length - 1;
    while (i > 0) {
      const parent = Math.floor((i - 1) / 2);
      if (heap[parent] >= heap[i]) break;
      [heap[parent], heap[i]] = [heap[i], heap[parent]];
      i = parent;
    }
  };
  const pop = () => {
    const last = heap.pop();
    if (!heap.length || last === undefined) return;
    heap[0] = last;
    let i = 0;
    while (true) {
      const left = i * 2 + 1,
        right = left + 1;
      let larger = i;
      if (left < heap.length && heap[left] > heap[larger]) larger = left;
      if (right < heap.length && heap[right] > heap[larger]) larger = right;
      if (larger === i) break;
      [heap[i], heap[larger]] = [heap[larger], heap[i]];
      i = larger;
    }
  };
  const output: ConfirmedDayRecord[] = [];
  let previous = start,
    i = 0;
  while (i < events.length) {
    const at = events[i].at;
    while (heap.length && !active.has(heap[0])) pop();
    if (at > previous && heap.length) {
      const record = ranked[heap[0]].record;
      const last = output.at(-1);
      if (last?.record.id === record.id && last.end === previous) {
        last.end = at;
        last.durationMs += at - previous;
      } else
        output.push({
          record,
          start: previous,
          end: at,
          durationMs: at - previous,
        });
    }
    while (i < events.length && events[i].at === at) {
      const event = events[i++];
      if (event.entering) {
        active.add(event.rank);
        push(event.rank);
      } else active.delete(event.rank);
    }
    previous = at;
  }
  return output;
}

export function getConfirmedDay(data: AppData, date: string, now = Date.now()) {
  const dayStart = dateAt(date, "00:00");
  const dayEnd = dateAt(shiftDate(date, 1), "00:00");
  if (
    !Number.isFinite(dayStart) ||
    localDate(dayStart) !== date ||
    !Number.isFinite(now)
  )
    throw new Error("Choose a valid local date.");
  const elapsedEnd = Math.max(dayStart, Math.min(dayEnd, now));
  const clip = (segments: Segment[]) =>
    mergeIntervals(
      segments.map((s) => ({
        start: Math.max(dayStart, s.start),
        end: Math.min(elapsedEnd, s.end),
      })),
    );
  const records = effectiveRecords(
    data.timeRecords ?? [],
    dayStart,
    elapsedEnd,
  );
  const confirmed = records.map(({ start, end }) => ({ start, end }));
  const estimates: Segment[] = [];
  const pauses: Segment[] = [];
  for (const activity of data.activities) {
    estimates.push(...pendingSegments(data, activity));
    const live = liveSegment(activity, now);
    if (live) estimates.push(live);
    const segments = mergeIntervals(activity.segments);
    for (let i = 1; i < segments.length; i++)
      pauses.push({ start: segments[i - 1].end, end: segments[i].start });
    const tail = segments.at(-1)?.end;
    if (tail !== undefined) {
      const until =
        activity.runningSince ??
        Math.min(
          now,
          activity.scheduledEndAt ?? Infinity,
          activity.status === "paused"
            ? now
            : (activity.endedAt ?? activity.scheduledEndAt ?? tail),
        );
      pauses.push({ start: tail, end: until });
    }
  }
  const unconfirmed = subtractIntervals(clip(estimates), confirmed);
  const gaps = subtractIntervals(
    [{ start: dayStart, end: elapsedEnd }],
    [...confirmed, ...unconfirmed],
  );
  const paused = clip(pauses);
  return {
    records,
    totalMs: intervalDuration(confirmed),
    unplannedMs: records
      .filter((r) => r.record.kind === "unplanned")
      .reduce((sum, r) => sum + r.durationMs, 0),
    unconfirmedMs: intervalDuration(unconfirmed),
    untrackedMs: intervalDuration(gaps),
    // Informational overlay: paused time may be confirmed under another activity.
    pausedMs: intervalDuration(paused),
    dayStart,
    dayEnd,
    elapsedEnd,
    gaps,
    unconfirmed,
    paused,
    categories: data.categories.map((category) => ({
      ...category,
      durationMs: records
        .filter((r) => r.record.categoryId === category.id)
        .reduce((sum, r) => sum + r.durationMs, 0),
    })),
  };
}
