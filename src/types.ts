export type TimerStatus = "running" | "paused" | "expired" | "finished";
export type Repeat =
  "none" | "daily" | "weekdays" | "weekends" | "weekly" | "custom";
export interface Category {
  id: string;
  name: string;
  color: string;
}
export interface Segment {
  start: number;
  end: number;
}
export type TimeClassification =
  "productive" | "necessary" | "intentional-rest" | "wasted" | "other";
export const classificationLabels: Record<TimeClassification, string> = {
  productive: "Productive",
  necessary: "Necessary",
  "intentional-rest": "Intentional Rest",
  wasted: "Wasted",
  other: "Other",
};
export interface AccountabilityState {
  day: string;
  nextAt: number;
  attempts: number;
  idleToken: string;
  dismissedGaps: Segment[];
}
export interface Activity {
  id: string;
  name: string;
  categoryId: string;
  /** Absent on legacy and scheduled countdowns. Elapsed sessions have no target (plannedMs = 0). */
  mode?: "elapsed";
  plannedMs: number;
  elapsedMs: number;
  status: TimerStatus;
  startedAt: number;
  runningSince: number | null;
  segments: Segment[];
  endedAt?: number;
  correctedMs?: number;
  scheduleKey?: string;
  /** Absolute deadline captured for this scheduled occurrence, independent of tracked intervals. */
  scheduledEndAt?: number;
  /** Scheduled activity to resume after this explicitly started interruption ends. */
  resumeActivityId?: string;
}
/** User-confirmed interval. Timer segments remain separate estimates. */
export interface ConfirmedTimeRecord extends Segment {
  id: string;
  name: string;
  categoryId: string;
  kind: "planned" | "unplanned";
  activityId?: string;
  scheduleKey?: string;
  confirmedAt: number;
  updatedAt: number;
  classification?: TimeClassification;
}
export interface ActivityReport {
  activityId: string;
  through: number;
  reportedAt: number;
}
export interface ScheduleItem {
  id: string;
  name: string;
  date: string;
  startTime: string;
  durationMin: number;
  repeat: Repeat;
  weekdays: number[];
  categoryId: string;
  fixed: boolean;
  priority?: "high" | "normal" | "low";
  deadline?: string;
  /** Zero minutes is reserved for explicit start-only reminders. */
  startOnly?: boolean;
  remindBeforeMin?: number;
  endDate?: string;
  endTime?: string;
}
export interface OccurrenceOverride {
  remindBeforeMin?: number;
  key: string;
  skipped?: boolean;
  startTime?: string;
  durationMin?: number;
  name?: string;
  completed?: boolean;
}
export interface Occurrence extends ScheduleItem {
  key: string;
  start: number;
  end: number;
  completed: boolean;
}
export interface ReminderState {
  key: string;
  nextAt: number;
  dismissed?: boolean;
  /** User-approved future start; not an actual tracked interval. */
  confirmedStartAt?: number;
  confirmedEndAt?: number;
}
export interface ReviewEntry {
  id: string;
  end: string;
  weekly: boolean;
  at: number;
  brief: string;
  detail: string;
  notes: string[];
  priorities: {date:string; text:string}[];
  asked: boolean;
}
export interface AppData {
  reviews?: ReviewEntry[];
  version: 1;
  activities: Activity[];
  schedules: ScheduleItem[];
  overrides: OccurrenceOverride[];
  categories: Category[];
  categoryMemory: Record<string, string>;
  reminders: ReminderState[];
  /** Optional for backward-compatible loading; legacy timers are not automatically confirmed. */
  timeRecords?: ConfirmedTimeRecord[];
  activityReports?: ActivityReport[];
  accountability?: AccountabilityState;
}
export interface Preferences {
  assistantName: string;
  voiceURI: string;
  speechRate: number;
  speechEnabled: boolean;
  remindersEnabled: boolean;
  upcomingMinutes: number;
  adaptiveEnabled: boolean;
  planningStart: string;
  planningEnd: string;
  reviewEnabled: boolean;
  reviewTime: string;
  lastReviewDate: string;
  theme: "light" | "dark" | "system";
  proactiveEnabled: boolean;
  proactiveIntervalMinutes: number;
  proactiveLimit: number;
  proactiveUnlimited: boolean;
  proactiveVoice: boolean;
  dndUntil: number;
}
export interface ScheduleDraft {
  name: string;
  date: string;
  startTime: string;
  durationMin: number;
}
