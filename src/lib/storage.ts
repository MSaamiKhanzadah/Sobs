import type {
  Activity,
  AppData,
  Category,
  ConfirmedTimeRecord,
  ActivityReport,
  AccountabilityState,
  TimeClassification,
  OccurrenceOverride,
  Preferences,
  ReminderState,
  ScheduleItem,
} from "../types";
import { classificationLabels } from "../types.ts";

const DATABASE = "sobs-assistant";
const STORE = "app";
const PREFS_KEY = "sobs-preferences-v1";

export const defaultPreferences: Preferences = {
  assistantName: "Sobs",
  voiceURI: "",
  speechRate: 1,
  speechEnabled: true,
  remindersEnabled: true,
  upcomingMinutes: 0,
  reviewEnabled: false,
  adaptiveEnabled: true,
  planningStart: "08:00",
  planningEnd: "21:00",
  reviewTime: "21:00",
  lastReviewDate: "",
  theme: "light",
  proactiveEnabled: true,
  proactiveIntervalMinutes: 5,
  proactiveLimit: 3,
  proactiveUnlimited: false,
  proactiveVoice: true,
  dndUntil: 0,
};

export function emptyData(): AppData {
  return {
    version: 1,
    activities: [],
    schedules: [],
    overrides: [],
    reminders: [],
    categoryMemory: {},
    categories: [
      { id: "work", name: "Work", color: "#567d69" },
      { id: "learning", name: "Learning", color: "#7d79bd" },
      { id: "wellbeing", name: "Wellbeing", color: "#c39454" },
      { id: "personal", name: "Personal", color: "#7195b4" },
      { id: "other", name: "Other", color: "#92948b" },
    ],
  };
}

let databasePromise: Promise<IDBDatabase> | undefined;
let writerLockPromise: Promise<void> | undefined;

/** A second live tab must not overwrite a newer in-memory snapshot from this tab. */
function ensureWriterLock(): Promise<void> {
  if (typeof window === "undefined" || !navigator.locks?.request)
    return Promise.resolve();
  if (writerLockPromise) return writerLockPromise;
  writerLockPromise = new Promise<void>((resolve, reject) => {
    void navigator.locks
      .request(
        "sobs-assistant-writer",
        { mode: "exclusive", ifAvailable: true },
        async (lock) => {
          if (!lock) {
            reject(
              new Error(
                "Sobs is already open in another tab. Close that tab, then choose Try again here to keep your timers and data in sync.",
              ),
            );
            return;
          }
          resolve();
          // The browser releases the lock when this page closes or navigates away.
          await new Promise<void>(() => {});
        },
      )
      .catch(reject);
  }).catch((error) => {
    writerLockPromise = undefined;
    throw error;
  });
  return writerLockPromise;
}

function database(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise;
  databasePromise = ensureWriterLock()
    .then(
      () =>
        new Promise<IDBDatabase>((resolve, reject) => {
          if (!globalThis.indexedDB) {
            reject(
              new Error(
                "IndexedDB is unavailable. Enable local browser storage to save your activities.",
              ),
            );
            return;
          }
          const request = indexedDB.open(DATABASE, 1);
          request.onupgradeneeded = () => {
            if (!request.result.objectStoreNames.contains(STORE))
              request.result.createObjectStore(STORE);
          };
          request.onerror = () =>
            reject(
              new Error(
                "Your local data could not be opened. Check browser storage permissions.",
              ),
            );
          request.onblocked = () =>
            reject(
              new Error(
                "Close other Sobs tabs, then reload to open your local data.",
              ),
            );
          request.onsuccess = () => {
            const db = request.result;
            db.onversionchange = () => {
              db.close();
              databasePromise = undefined;
            };
            resolve(db);
          };
        }),
    )
    .catch((error) => {
      databasePromise = undefined;
      throw error;
    });
  return databasePromise;
}

export async function loadData(): Promise<AppData> {
  const db = await database();
  const value = await new Promise<unknown>((resolve, reject) => {
    const transaction = db.transaction(STORE, "readonly");
    const request = transaction.objectStore(STORE).get("state");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(
        new Error(
          "Your local data could not be read. Please reload and try again.",
        ),
      );
  });
  return value === undefined ? emptyData() : validateData(value);
}

let saveQueue = Promise.resolve();
/** Ordered, atomic snapshots: older writes cannot overtake a newer state. */
export function saveData(data: AppData): Promise<void> {
  const snapshot = structuredClone(data);
  const write = saveQueue
    .catch(() => undefined)
    .then(async () => {
      const db = await database();
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(STORE, "readwrite");
        transaction.objectStore(STORE).put(snapshot, "state");
        transaction.oncomplete = () => resolve();
        transaction.onerror = () =>
          reject(
            new Error(
              "Changes could not be saved. Browser storage may be full; export your data before closing.",
            ),
          );
        transaction.onabort = () =>
          reject(
            new Error(
              "Saving was interrupted. Please export your data and try again.",
            ),
          );
      });
    });
  saveQueue = write;
  return write;
}

export function loadPreferences(): Preferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw
      ? validatePreferences(JSON.parse(raw))
      : { ...defaultPreferences };
  } catch {
    return { ...defaultPreferences };
  }
}

export function savePreferences(preferences: Preferences): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(preferences));
  } catch {
    throw new Error(
      "Preferences could not be saved. Check your browser storage settings.",
    );
  }
}

function fail(message: string): never {
  throw new Error(`Invalid Sobs backup: ${message}`);
}
function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail(`${label} must be an object.`);
  return value as Record<string, unknown>;
}
function textValue(
  value: unknown,
  label: string,
  max = 200,
  allowEmpty = false,
): string {
  if (
    typeof value !== "string" ||
    value.length > max ||
    (!allowEmpty && !value.trim())
  )
    fail(`${label} must be a valid text value.`);
  return value as string;
}
function numberValue(
  value: unknown,
  label: string,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < min ||
    value > max
  )
    fail(`${label} is out of range.`);
  return value as number;
}
const timestampValue = (value: unknown, label: string, min = 0) =>
  numberValue(value, label, min, 8_640_000_000_000_000);
function bool(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") fail(`${label} must be true or false.`);
  return value as boolean;
}
function list(value: unknown, label: string, max = 100_000): unknown[] {
  if (!Array.isArray(value) || value.length > max)
    fail(`${label} must be a valid list.`);
  return value as unknown[];
}
function dateValue(value: unknown, label: string): string {
  const string = textValue(value, label, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(string))
    fail(`${label} must use YYYY-MM-DD.`);
  const parsed = new Date(`${string}T12:00:00`);
  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.getFullYear() !== Number(string.slice(0, 4)) ||
    parsed.getMonth() + 1 !== Number(string.slice(5, 7)) ||
    parsed.getDate() !== Number(string.slice(8))
  )
    fail(`${label} is not a real date.`);
  return string;
}
function timeValue(value: unknown, label: string): string {
  const string = textValue(value, label, 5);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(string))
    fail(`${label} must use HH:MM.`);
  return string;
}
function unique<T>(items: T[], key: (item: T) => string, label: string): T[] {
  if (new Set(items.map(key)).size !== items.length)
    fail(`${label} contains duplicate IDs.`);
  return items;
}

function validatePreferences(value: unknown): Preferences {
  const input = object(value, "preferences");
  const merged = { ...defaultPreferences, ...input };
  const theme = merged.theme;
  if (!["light", "dark", "system"].includes(theme))
    fail("theme is not supported.");
  const proactiveLimit = numberValue(
    merged.proactiveLimit,
    "proactive reminder limit",
    1,
    100,
  );
  if (!Number.isInteger(proactiveLimit))
    fail("proactive reminder limit must be a whole number.");
  return {
    assistantName: textValue(merged.assistantName, "assistant name", 40),
    voiceURI: textValue(merged.voiceURI, "voice", 1000, true),
    speechRate: numberValue(merged.speechRate, "speech rate", 0.5, 2),
    speechEnabled: bool(merged.speechEnabled, "speech enabled"),
    remindersEnabled: bool(merged.remindersEnabled, "reminders enabled"),
    upcomingMinutes: numberValue(
      merged.upcomingMinutes,
      "upcoming reminder minutes",
      0,
      60,
    ),
    reviewEnabled: bool(merged.reviewEnabled, "daily review enabled"),
    adaptiveEnabled: bool(merged.adaptiveEnabled, "adaptive planning"),
    planningStart: timeValue(merged.planningStart, "planning start"),
    planningEnd: timeValue(merged.planningEnd, "planning end"),
    reviewTime: timeValue(merged.reviewTime, "review time"),
    lastReviewDate:
      merged.lastReviewDate === ""
        ? ""
        : dateValue(merged.lastReviewDate, "last review date"),
    theme,
    proactiveEnabled: bool(merged.proactiveEnabled, "proactive check-ins"),
    proactiveIntervalMinutes: numberValue(
      merged.proactiveIntervalMinutes,
      "proactive reminder interval",
      1,
      1440,
    ),
    proactiveLimit,
    proactiveUnlimited: bool(
      merged.proactiveUnlimited,
      "unlimited proactive reminders",
    ),
    proactiveVoice: bool(merged.proactiveVoice, "voice check-ins"),
    dndUntil: timestampValue(merged.dndUntil, "do not disturb expiration"),
  };
}

function validateData(value: unknown): AppData {
  const input = object(value, "data");
  if (input.version !== 1) fail("unsupported data version.");
  const categories: Category[] = unique(
    list(input.categories, "categories", 1000).map((entry, index) => {
      const category = object(entry, `category ${index + 1}`);
      const color = textValue(category.color, "category color", 9);
      if (!/^#[0-9a-fA-F]{6}$/.test(color))
        fail("category colors must be six-digit hex colors.");
      return {
        id: textValue(category.id, "category ID", 100),
        name: textValue(category.name, "category name", 50),
        color,
      };
    }),
    (category) => category.id,
    "categories",
  );
  if (
    !categories.length ||
    !categories.some((category) => category.id === "other")
  )
    fail("categories must include the Other fallback category.");
  const categoryIds = new Set(categories.map((category) => category.id));
  const categoryValue = (value: unknown) => {
    const id = textValue(value, "category ID", 100);
    if (!categoryIds.has(id)) fail(`unknown category ${id}.`);
    return id;
  };
  const activities: Activity[] = unique(
    list(input.activities, "activities").map((entry, index) => {
      const activity = object(entry, `activity ${index + 1}`);
      const status = activity.status as Activity["status"];
      if (!["running", "paused", "expired", "finished"].includes(status))
        fail("unknown timer state.");
      const startedAt = timestampValue(activity.startedAt, "activity start");
      const open = activity.mode === "elapsed";
      if (activity.mode !== undefined && !open) fail("unknown tracking mode.");
      if (open && (status === "expired" || activity.scheduleKey !== undefined))
        fail("an elapsed activity cannot expire or have a schedule.");
      const plannedMs = open
        ? numberValue(activity.plannedMs, "elapsed session target", 0, 0)
        : numberValue(activity.plannedMs, "planned duration", 1);
      const scheduledEndAt =
        activity.scheduledEndAt === undefined
          ? undefined
          : timestampValue(activity.scheduledEndAt, "scheduled deadline", 1);
      if (scheduledEndAt !== undefined && activity.scheduleKey === undefined)
        fail("a scheduled deadline needs an occurrence key.");
      const elapsedMs = numberValue(
        activity.elapsedMs,
        "elapsed duration",
        0,
        open ||
          scheduledEndAt !== undefined ||
          status === "expired" ||
          status === "finished"
          ? Number.MAX_SAFE_INTEGER
          : plannedMs,
      );
      const runningSince =
        activity.runningSince === null
          ? null
          : timestampValue(
              activity.runningSince,
              "running timestamp",
              startedAt,
            );
      if ((status === "running") !== (runningSince !== null))
        fail("running state and timestamp disagree.");
      if (
        status === "expired" &&
        scheduledEndAt === undefined &&
        elapsedMs < plannedMs
      )
        fail("expired timer has remaining time.");
      const segments = list(activity.segments, "activity intervals").map(
        (segmentValue) => {
          const segment = object(segmentValue, "activity interval");
          const start = timestampValue(
            segment.start,
            "interval start",
            startedAt,
          );
          return {
            start,
            end: timestampValue(segment.end, "interval end", start),
          };
        },
      );
      if (
        segments.some(
          (segment, i) => i > 0 && segment.start < segments[i - 1].end,
        )
      )
        fail("activity intervals overlap.");
      if (
        Math.abs(
          segments.reduce(
            (sum, segment) => sum + segment.end - segment.start,
            0,
          ) - elapsedMs,
        ) > 1
      )
        fail("elapsed duration does not match activity intervals.");
      if (
        runningSince !== null &&
        segments.length &&
        runningSince < segments[segments.length - 1].end
      )
        fail("running interval overlaps saved time.");
      const endedAt =
        activity.endedAt === undefined
          ? undefined
          : timestampValue(activity.endedAt, "activity end", startedAt);
      if (status === "finished" && endedAt === undefined)
        fail("finished activity is missing its end timestamp.");
      if (status !== "finished" && endedAt !== undefined)
        fail("an unfinished activity cannot have an end timestamp.");
      if (
        endedAt !== undefined &&
        segments.some((segment) => segment.end > endedAt)
      )
        fail("activity intervals extend beyond the finish timestamp.");
      return {
        id: textValue(activity.id, "activity ID", 100),
        name: textValue(activity.name, "activity name"),
        categoryId: categoryValue(activity.categoryId),
        status,
        ...(open ? { mode: "elapsed" as const } : {}),
        plannedMs,
        elapsedMs,
        startedAt,
        runningSince,
        segments,
        ...(scheduledEndAt !== undefined ? { scheduledEndAt } : {}),
        ...(activity.resumeActivityId !== undefined
          ? {
              resumeActivityId: textValue(
                activity.resumeActivityId,
                "resume activity ID",
                100,
              ),
            }
          : {}),
        ...(endedAt !== undefined ? { endedAt } : {}),
        ...(activity.correctedMs !== undefined
          ? {
              correctedMs: numberValue(
                activity.correctedMs,
                "corrected duration",
                0,
                31 * 86_400_000,
              ),
            }
          : {}),
        ...(activity.scheduleKey !== undefined
          ? {
              scheduleKey: textValue(
                activity.scheduleKey,
                "schedule occurrence",
                200,
              ),
            }
          : {}),
      };
    }),
    (activity) => activity.id,
    "activities",
  );
  if (activities.filter((activity) => activity.status === "running").length > 1)
    fail("only one timer can run at a time.");
  const activityIds = new Set(activities.map((a) => a.id));
  for (const activity of activities) {
    if (!activity.resumeActivityId) continue;
    const parent = activities.find((a) => a.id === activity.resumeActivityId);
    if (
      !parent ||
      parent.id === activity.id ||
      !parent.scheduleKey ||
      activity.scheduledEndAt === undefined ||
      parent.scheduledEndAt === undefined ||
      parent.scheduledEndAt <= activity.scheduledEndAt
    )
      fail("invalid scheduled resume relationship.");
  }
  const schedules: ScheduleItem[] = unique(
    list(input.schedules, "schedules").map((entry, index) => {
      const schedule = object(entry, `schedule ${index + 1}`);
      const priority = schedule.priority as ScheduleItem["priority"];
      if (priority !== undefined && !["high", "normal", "low"].includes(priority))
        fail("invalid priority.");
      const repeat = schedule.repeat as ScheduleItem["repeat"];
      if (
        !["none", "daily", "weekdays", "weekends", "weekly", "custom"].includes(
          repeat,
        )
      )
        fail("unknown recurrence.");
      const weekdays = list(schedule.weekdays, "weekdays", 7).map((day) => {
        const n = numberValue(day, "weekday", 0, 6);
        if (!Number.isInteger(n)) fail("weekdays must be whole numbers.");
        return n;
      });
      if (
        new Set(weekdays).size !== weekdays.length ||
        (repeat === "custom" && !weekdays.length)
      )
        fail("select valid weekdays for recurrence.");
      const endDate =
        schedule.endDate === undefined
          ? undefined
          : dateValue(schedule.endDate, "recurrence end date");
      if (endDate && endDate < dateValue(schedule.date, "schedule date"))
        fail("recurrence ends before its start date.");
      return {
        id: textValue(schedule.id, "schedule ID", 100),
        name: textValue(schedule.name, "schedule name"),
        date: dateValue(schedule.date, "schedule date"),
        startTime: timeValue(schedule.startTime, "schedule time"),
        durationMin: numberValue(
          schedule.durationMin,
          "schedule duration",
          schedule.startOnly === true ? 0 : 1,
          schedule.startOnly === true ? 0 : 1440,
        ),
        ...(schedule.startOnly === true ? { startOnly: true } : {}),
        ...(schedule.remindBeforeMin !== undefined
          ? {
              remindBeforeMin: numberValue(
                schedule.remindBeforeMin,
                "advance reminder",
                0,
                1440,
              ),
            }
          : {}),
        repeat,
        weekdays,
        categoryId: categoryValue(schedule.categoryId),
        ...(priority ? { priority } : {}),
        ...(schedule.deadline !== undefined
          ? { deadline: timeValue(schedule.deadline, "task deadline") }
          : {}),
        fixed: bool(schedule.fixed, "fixed commitment"),
        ...(endDate ? { endDate } : {}),
        ...(schedule.endTime !== undefined
          ? { endTime: timeValue(schedule.endTime, "schedule end time") }
          : {}),
      };
    }),
    (schedule) => schedule.id,
    "schedules",
  );
  const overrides: OccurrenceOverride[] = unique(
    list(input.overrides, "occurrence changes").map((entry) => {
      const override = object(entry, "occurrence change");
      return {
        key: textValue(override.key, "occurrence key", 200),
        ...(override.skipped !== undefined
          ? { skipped: bool(override.skipped, "skipped") }
          : {}),
        ...(override.remindBeforeMin !== undefined
          ? {
              remindBeforeMin: numberValue(
                override.remindBeforeMin,
                "changed reminder",
                0,
                1440,
              ),
            }
          : {}),
        ...(override.completed !== undefined
          ? { completed: bool(override.completed, "completed") }
          : {}),
        ...(override.startTime !== undefined
          ? { startTime: timeValue(override.startTime, "changed time") }
          : {}),
        ...(override.durationMin !== undefined
          ? {
              durationMin: numberValue(
                override.durationMin,
                "changed duration",
                1,
                1440,
              ),
            }
          : {}),
        ...(override.name !== undefined
          ? { name: textValue(override.name, "changed name") }
          : {}),
      };
    }),
    (override) => override.key,
    "occurrence changes",
  );
  const reminders: ReminderState[] = unique(
    list(input.reminders, "reminders").map((entry) => {
      const reminder = object(entry, "reminder");
      const confirmedStartAt =
        reminder.confirmedStartAt === undefined
          ? undefined
          : timestampValue(reminder.confirmedStartAt, "confirmed start");
      const confirmedEndAt =
        reminder.confirmedEndAt === undefined
          ? undefined
          : timestampValue(reminder.confirmedEndAt, "confirmed end");
      if (
        (confirmedStartAt === undefined) !== (confirmedEndAt === undefined) ||
        (confirmedStartAt !== undefined && confirmedEndAt! <= confirmedStartAt)
      )
        fail("confirmed start and end must form a valid scheduled interval.");
      return {
        key: textValue(reminder.key, "reminder key", 200),
        nextAt: timestampValue(reminder.nextAt, "reminder time"),
        ...(confirmedStartAt !== undefined
          ? { confirmedStartAt, confirmedEndAt }
          : {}),
        ...(reminder.dismissed !== undefined
          ? { dismissed: bool(reminder.dismissed, "dismissed") }
          : {}),
      };
    }),
    (reminder) => reminder.key,
    "reminders",
  );
  const memory = object(input.categoryMemory, "category preferences");
  if (Object.keys(memory).length > 100_000)
    fail("too many category preferences.");
  const categoryMemory = Object.fromEntries(
    Object.entries(memory).map(([name, category]) => {
      return [textValue(name, "remembered activity"), categoryValue(category)];
    }),
  );
  const timeRecords: ConfirmedTimeRecord[] | undefined =
    input.timeRecords === undefined
      ? undefined
      : unique(
          list(input.timeRecords, "confirmed time records").map((entry) => {
            const r = object(entry, "confirmed time record");
            const start = timestampValue(r.start, "confirmed interval start");
            const end = timestampValue(r.end, "confirmed interval end", start);
            const confirmedAt = timestampValue(
              r.confirmedAt,
              "confirmation time",
            );
            const updatedAt = timestampValue(
              r.updatedAt,
              "record update",
              confirmedAt,
            );
            if (end <= start || end > updatedAt)
              fail("invalid confirmed interval.");
            if (r.kind !== "planned" && r.kind !== "unplanned")
              fail("invalid confirmed record kind.");
            if (
              r.classification !== undefined &&
              (typeof r.classification !== "string" ||
                !Object.hasOwn(classificationLabels, r.classification))
            )
              fail("invalid time classification.");
            const activityId =
              r.activityId === undefined
                ? undefined
                : textValue(r.activityId, "record activity ID", 100);
            if (activityId !== undefined && !activityIds.has(activityId))
              fail("unknown record activity.");
            return {
              id: textValue(r.id, "time record ID", 240),
              name: textValue(r.name, "time record name", 200),
              categoryId: categoryValue(r.categoryId),
              start,
              end,
              confirmedAt,
              updatedAt,
              kind: r.kind,
              ...(r.classification !== undefined
                ? { classification: r.classification as TimeClassification }
                : {}),
              ...(activityId !== undefined ? { activityId } : {}),
              ...(r.scheduleKey !== undefined
                ? {
                    scheduleKey: textValue(
                      r.scheduleKey,
                      "record schedule key",
                      200,
                    ),
                  }
                : {}),
            };
          }),
          (r) => r.id,
          "confirmed time records",
        );
  const activityReports: ActivityReport[] | undefined =
    input.activityReports === undefined
      ? undefined
      : unique(
          list(input.activityReports, "activity reports").map((entry) => {
            const r = object(entry, "activity report");
            const activityId = textValue(
              r.activityId,
              "reported activity ID",
              100,
            );
            const activity = activities.find((a) => a.id === activityId);
            const through = timestampValue(r.through, "report through");
            const reportedAt = timestampValue(
              r.reportedAt,
              "report time",
              through,
            );
            if (
              !activity ||
              through <= activity.startedAt ||
              through > (activity.segments.at(-1)?.end ?? 0)
            )
              fail("invalid activity report boundary.");
            return { activityId, through, reportedAt };
          }),
          (r) => r.activityId,
          "activity reports",
        );
  let accountability: AccountabilityState | undefined;
  if (input.accountability !== undefined) {
    const a = object(input.accountability, "accountability state");
    const attempts = numberValue(
      a.attempts,
      "check-in attempts",
      0,
      Number.MAX_SAFE_INTEGER,
    );
    if (!Number.isInteger(attempts))
      fail("check-in attempts must be a whole number.");
    accountability = {
      day: dateValue(a.day, "accountability date"),
      nextAt: timestampValue(a.nextAt, "next check-in"),
      attempts,
      idleToken: textValue(a.idleToken, "idle token", 500, true),
      dismissedGaps: list(a.dismissedGaps, "dismissed gaps", 5000).map(
        (entry) => {
          const gap = object(entry, "dismissed gap");
          const start = timestampValue(gap.start, "dismissed gap start"),
            end = timestampValue(gap.end, "dismissed gap end", start);
          if (end <= start) fail("dismissed gap must have positive duration.");
          return { start, end };
        },
      ),
    };
  }
  return {
    version: 1,
    activities,
    schedules,
    overrides,
    categories,
    categoryMemory,
    reminders,
    ...(input.reviews !== undefined
      ? {
          reviews: unique(
            list(input.reviews, "reviews").map((value) => {
              const r = object(value, "review");
              const end = dateValue(r.end, "review date");
              const weekly = bool(r.weekly, "weekly review");
              const id = (weekly ? "week/" : "day/") + end;
              if (r.id !== id) fail("Invalid review identifier.");
              return {
                id,
                end,
                weekly,
                at: timestampValue(r.at, "review timestamp"),
                asked: bool(r.asked, "review prompt"),
                brief: textValue(r.brief, "review summary", 5000),
                detail: textValue(r.detail, "review details", 1000000),
                notes: list(r.notes, "reflections").map((n) =>
                  textValue(n, "reflection", 500),
                ),
                priorities: list(r.priorities, "priorities").map((v) => {
                  const priority = object(v, "priority");
                  return {
                    date: dateValue(priority.date, "priority date"),
                    text: textValue(priority.text, "priority", 500),
                  };
                }),
              };
            }),
            (r) => r.id,
            "reviews",
          ),
        }
      : {}),
    ...(timeRecords !== undefined ? { timeRecords } : {}),
    ...(activityReports !== undefined ? { activityReports } : {}),
    ...(accountability !== undefined ? { accountability } : {}),
  };
}

export function validateImport(value: unknown): {
  data: AppData;
  preferences?: Preferences;
} {
  const input = object(value, "backup");
  const data = validateData(input.data);
  return {
    data,
    ...(input.preferences !== undefined
      ? { preferences: validatePreferences(input.preferences) }
      : {}),
  };
}

export function exportPayload(data: AppData, preferences: Preferences) {
  return {
    format: "sobs-assistant",
    exportedAt: new Date().toISOString(),
    data,
    preferences,
  };
}
