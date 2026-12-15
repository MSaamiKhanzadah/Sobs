import { parseDuration } from "./commands.ts";
import { dateAt, localDate, shiftDate, timeOf } from "./schedule.ts";

export const days = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
];
const months =
  "january february march april may june july august september october november december".split(
    " ",
  );
const monthToken = months
  .map((m) => m.slice(0, 3) + "(?:" + m.slice(3) + ")?")
  .join("|");
const calendar = new RegExp(
  `\\b(?:on )?(?:(\\d{1,2})(?:st|nd|rd|th)? (${monthToken})|(${monthToken}) (\\d{1,2})(?:st|nd|rd|th)?)(?:,? (\\d{4}))?\\b`,
  "i",
);

export function extractDate(text: string, now: number) {
  const today = localDate(now);
  const relative = text.match(
    /\b(?:on )?(\d{4}-\d{2}-\d{2}|today|day after tomorrow|tomorrow|in (\d{1,3}) days?|next week)(?:'s)?\b/i,
  );
  const named = text.match(calendar);
  const weekday = text.match(
    new RegExp(
      `\\b(?:on )?(?:(next|this) )?(${days.join("|")})(?:'s)?\\b`,
      "i",
    ),
  );
  let date = today;
  const match = relative ?? named ?? weekday;
  if (relative) {
    const key = relative[1].toLowerCase();
    date = key.includes("-")
      ? key
      : shiftDate(
          today,
          relative[2]
            ? Number(relative[2])
            : key === "today"
              ? 0
              : key === "tomorrow"
                ? 1
                : key === "next week"
                  ? 7
                  : 2,
        );
  } else if (named) {
    const month =
      months.findIndex((m) =>
        m.startsWith((named[2] ?? named[3]).toLowerCase()),
      ) + 1;
    const suffix =
      String(month).padStart(2, "0") +
      "-" +
      (named[1] ?? named[4]).padStart(2, "0");
    const year = Number(today.slice(0, 4)) + (suffix < today.slice(5) ? 1 : 0);
    date = (named[5] ?? year) + "-" + suffix;
  } else if (weekday) {
    const offset =
      (days.indexOf(weekday[2].toLowerCase()) - new Date(now).getDay() + 7) % 7;
    date = shiftDate(today, offset || (/^next$/i.test(weekday[1]) ? 7 : 0));
  }
  if (localDate(dateAt(date, "12:00")) !== date)
    throw new Error("Please give a valid calendar date.");
  return {
    date,
    explicit: !!match,
    text: match ? text.replace(match[0], " ").trim() : text,
  };
}

const numbers: Record<string, number> = {
  ek: 1,
  do: 2,
  teen: 3,
  char: 4,
  chaar: 4,
  panch: 5,
  paanch: 5,
  chhe: 6,
  che: 6,
  saat: 7,
  aath: 8,
  nau: 9,
  das: 10,
  gyarah: 11,
  barah: 12,
};
export function scheduleLanguage(input: string, now: number) {
  let text = input
    .replace(/^(?:mujhe|mera|meri)\s+/i, "")
    .replace(/\b(?:hafte ka har din|har roz)\b/gi, "daily")
    .replace(
      /\b(?:somvaar|somvar|mangalwar|budh|jumeraat|jumerat|jumma|juma|hafta|itwar|itvaar|ravivar)\b/gi,
      (day) => {
        const weekdays: Record<string, string> = {
          somvaar: "Monday",
          somvar: "Monday",
          mangalwar: "Tuesday",
          budh: "Wednesday",
          jumeraat: "Thursday",
          jumerat: "Thursday",
          jumma: "Friday",
          juma: "Friday",
          hafta: "Saturday",
          itwar: "Sunday",
          itvaar: "Sunday",
          ravivar: "Sunday",
        };
        return weekdays[day.toLowerCase()];
      },
    )
    .replace(
      /\b(?:aaj|kal|parso)\s+ki\s+/gi,
      (word) => word.split(" ")[0] + " ",
    )
    .replace(
      /\b(\d+) (minutes?|mins?) (?:ki|ka) (.+?) (?:schedule|set) (?:kar do|karo)$/i,
      "$3 for $1 $2 schedule karo",
    )
    .replace(
      /\b(?:aur )?(\d+) (minutes?|mins?) pehle (?:yaad dila dena|yaad dilana|reminder lagana)$/i,
      "remind me $1 $2 before",
    )
    .replace(/^(.+?) (?:ka )?naam (.+?) (?:kar do|kardo)$/i, "rename $1 to $2")
    .replace(
      /^(?:main|mein) (\d+) (minutes?|mins?) late (?:hoon|hun)$/i,
      "I am $1 $2 late",
    )
    .replace(/\b(?:for|on) (tomorrow|today|the day after tomorrow)\b/i, "$1")
    .replace(/\bthe day after tomorrow\b/i, "day after tomorrow")
    .replace(
      /^(.+?) (?:ko )?(?:postpone|delay) (?:kar do|karo) (\d+ (?:minutes?|mins?|ghant[ae]))$/i,
      "postpone $1 by $2",
    )
    .replace(/\bhar peer\b/i, "every Monday")
    .replace(/^zara\s+/i, "")
    .replace(/\b(aaj|kal|parso|parson)\b/gi, (word) =>
      /^aaj$/i.test(word)
        ? "today"
        : /^kal$/i.test(word)
          ? "tomorrow"
          : "day after tomorrow",
    )
    .replace(/\b(?:roz|rozaana|rozana|har din)\b/gi, "daily")
    .replace(/\bhar\b/gi, "every")
    .replace(/\b(?:isko|ise|usko|usey)\b/gi, "it")
    .replace(
      /\b(?:subah|shaam|sham|raat|dopahar)\s+(?:ko\s+)?(\d{1,2}(?::\d\d)?)\s*(?:am|pm)\b/gi,
      (_, h) => "at " + h + (/^subah/i.test(_) ? " AM" : " PM"),
    )
    .replace(
      /\b(?:subah|savera|shaam|sham|raat|dopahar|dupehar)\s+(?:ko\s+)?(\w+(?::\d\d)?)\s*baj[eay]+/gi,
      (all, n) =>
        "at " +
        (numbers[n.toLowerCase()] ?? n) +
        (/^(subah|savera)/i.test(all) ? " AM" : " PM"),
    )
    .replace(
      /\b(\d{1,2}(?::\d{2})?|ek|do|teen|chaar|paanch|saat|aath|nau|das)\s*baj[eay]+\b/gi,
      (_, n) => "at " + (numbers[n.toLowerCase()] ?? n),
    )
    .replace(
      /\b(\d+|ek|do|aadha|dedh|bees|pandrah|das)\s+(ghant[ae]|minutes?|minut|mins?) ke liye\b/gi,
      "for $1 $2",
    )
    .replace(
      /\b(\d+|ek|do|aadha|dedh|bees|pandrah|das) (minutes?|mins?|ghant[ae]|hours?) (?:ke )?baad\b/gi,
      "in $1 $2",
    )
    .replace(
      /\b(\d+) (minutes?|mins?|ghant[ae]) pehle yaad (?:dila dena|dilana|dilao)/i,
      "remind me $1 $2 before",
    )
    .replace(/^(.+?) (?:ko )?cancel (?:kar do|karo|kardo)$/i, "cancel $1")
    .replace(
      /^(.+?) (\d+ (?:minutes?|mins?|ghant[ae])) (?:late|delay|postpone|aage) (?:kar do|karo|kardo|badha do)$/i,
      "delay $1 by $2",
    )
    .replace(
      /^(.+?) (?:schedule|set|add|plan) (?:kar do|karo|kardo|karna hai)(.*)$/i,
      "schedule $1 $2",
    )
    .replace(
      /^(.+?) (?:ko )?((?:(?:today|tomorrow) )?at .+?) (?:kar do|kardo|shift karo|shift kar do|reschedule karo)$/i,
      "move $1 to $2",
    )
    .replace(
      /^(.+?) (?:yaad dilana|yaad dila dena|yaad dilao)$/i,
      "schedule $1 without duration",
    )
    .replace(
      /^(.+?) (?:ka )?(?:kya plan hai|plan kya hai|schedule kya hai|kya schedule hai|schedule batao|kya karna hai)$/i,
      "show my schedule $1",
    )
    .replace(
      /^(?:agla kya hai|ab kya hai|ab kya karna hai|next kya hai)$/i,
      "what is coming up",
    )
    .replace(
      /^(?:add|book|arrange|set up|put) (.+?)(?: to my calendar| on my calendar)?$/i,
      (all, body) =>
        /\b(at|tomorrow|today|every|daily|on|in)\b/i.test(body)
          ? "schedule " + body
          : all,
    )
    .replace(/^(?:can you |could you )?(?:please )?schedule\s+/i, "schedule ")
    .replace(
      /\b(?:at )?(\d{1,2}(?::\d\d)?) (?:in the )?(morning|afternoon|evening|night)\b/i,
      (_, h, p) => "at " + h + (/^morning$/i.test(p) ? " AM" : " PM"),
    )
    .replace(/\s+/g, " ")
    .trim();
  text = text
    .replace(
      /^(?:schedule )?(today|tomorrow|day after tomorrow) (at .+?) (.+?) (?:rakh do|laga do|rakhna|hai)$/i,
      "schedule $1 $2 $3",
    )
    .replace(/^schedule (?:kar do|karo) /i, "schedule ")
    .replace(
      /^schedule (?:a |an )?(.+?) for (\d{1,2}(?::\d\d)?\s*[ap]m)\b/i,
      "schedule $1 at $2",
    )
    .replace(
      /^schedule (.+?) (tomorrow|today) (morning|evening|afternoon|night) at (\d{1,2})(?![:\d]|\s*[ap]m)/i,
      (_, name, date, period, hour) =>
        "schedule " +
        name +
        " " +
        date +
        " at " +
        hour +
        (/^morning$/i.test(period) ? " AM" : " PM"),
    )
    .replace(
      /^schedule (.+?) (?:at )?(\d{1,2}(?::\d\d)?\s*[ap]m)\b/i,
      (all, name, clock) =>
        /\b(?:from|to|at)\b/i.test(name)
          ? all
          : "schedule " + name + " at " + clock,
    )
    .replace(/\bat at\b/gi, "at")
    .replace(
      /^(?:schedule|book) (.+?) (?:for )?(today|tomorrow) (\d{1,2}(?::\d\d)?\s*[ap]m)\b/i,
      "schedule $1 $2 at $3",
    )
    .replace(
      /^(?:move|reschedule) (.+?) (?:to )?(today|tomorrow) at (.+)$/i,
      (_, name, date, time) => "move " + name + " to " + date + " at " + time,
    )
    .replace(/^(.+?) ko (cancel|delay|postpone)$/i, "$2 $1");
  if (
    /^(?:schedule|remind me to|move|reschedule|every|daily|weekly|in)\b/i.test(
      text,
    )
  ) {
    text = text.replace(
      /\bin ((?:\d+|\w+) (?:minutes?|mins?|hours?|ghant[ae])|half an hour)\b/i,
      (all, value) => {
        const duration = parseDuration(value);
        if (!duration) return all;
        const at = now + duration * 60000;
        if (
          dateAt(localDate(at), timeOf(at)) !==
          Math.floor(at / 60000) * 60000
        )
          throw new Error(
            "That clock time occurs twice. Choose a different local time.",
          );
        return localDate(at) + " at " + timeOf(at);
      },
    );
  }
  if (/^(?:move|reschedule) /i.test(text))
    text = text.replace(
      /^(move|reschedule) (.+?)(?<! to) (\d{4}-\d{2}-\d{2}) at /i,
      "$1 $2 to $3 at ",
    );
  if (
    /^remind me to /i.test(text) &&
    /\d{4}-\d{2}-\d{2}|\bevery\b|\bbefore\b/i.test(text)
  )
    text =
      text.replace(/^remind me to /i, "schedule ") +
      (/\bfor\b/i.test(text) ? "" : " without duration");
  return text.replace(/\s+/g, " ").trim();
}
