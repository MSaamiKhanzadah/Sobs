import type { Activity, AppData, Segment } from "../types";
import { elapsedMs, liveSegment } from "./timer.ts";

export function localDateKey(value: Date | number = new Date()): string {
  const date = value instanceof Date ? value : new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function formatDuration(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${minutes % 60}m` : ""}`;
}

export interface DailyRecord {
  activity: Activity;
  durationMs: number;
  start: number;
  end: number;
  manuallyCorrected: boolean;
}

function allSegments(activity: Activity, now: number): Segment[] {
  const segments = activity.segments;
  const live = liveSegment(activity, now);
  return live ? [...segments, live] : segments;
}

/** Split actual intervals at local midnight, then allocate an explicit correction proportionally. */
export function getDailyRecords(
  data: AppData,
  date: string,
  now = Date.now(),
): DailyRecord[] {
  const dayStart = new Date(`${date}T00:00:00`).getTime();
  const next = new Date(dayStart);
  next.setDate(next.getDate() + 1);
  const dayEnd = next.getTime();
  if (!Number.isFinite(dayStart)) return [];
  return data.activities
    .flatMap((activity) => {
      const segments = allSegments(activity, now);
      const overlaps = segments
        .map((segment) => ({
          start: Math.max(segment.start, dayStart),
          end: Math.min(segment.end, dayEnd),
        }))
        .filter((segment) => segment.end > segment.start);
      const total = segments.reduce(
        (sum, segment) => sum + segment.end - segment.start,
        0,
      );
      const inDay = overlaps.reduce(
        (sum, segment) => sum + segment.end - segment.start,
        0,
      );
      const belongsWithoutSegments =
        !total && localDateKey(activity.startedAt) === date;
      if (!overlaps.length && !belongsWithoutSegments) return [];
      const corrected = activity.correctedMs !== undefined;
      // A correction adjusts the time already recorded; tracking afterward still adds real elapsed time.
      const correctedTotal = corrected
        ? activity.correctedMs! + elapsedMs(activity, now) - activity.elapsedMs
        : 0;
      return [
        {
          activity,
          durationMs: corrected
            ? total
              ? (correctedTotal * inDay) / total
              : correctedTotal
            : inDay,
          start: overlaps[0]?.start ?? activity.startedAt,
          end: overlaps.at(-1)?.end ?? activity.endedAt ?? activity.startedAt,
          manuallyCorrected: corrected,
        },
      ];
    })
    .sort((a, b) => a.start - b.start);
}

export function getDailySummary(data: AppData, date: string, now = Date.now()) {
  const records = getDailyRecords(data, date, now);
  const categories = data.categories.map((category) => ({
    ...category,
    durationMs: records
      .filter((record) => record.activity.categoryId === category.id)
      .reduce((sum, record) => sum + record.durationMs, 0),
  }));
  return {
    records,
    totalMs: records.reduce((sum, record) => sum + record.durationMs, 0),
    completed: records.filter((record) => record.activity.status === "finished")
      .length,
    unfinished: records.filter(
      (record) => record.activity.status !== "finished",
    ).length,
    categories,
  };
}
