import { clockToken, parseClock, parseDuration } from "./commands.ts";
import { scheduleLanguage } from "./schedule-language.ts";
import type { Intent, Task } from "./adaptive-planning.ts";

export function planningText(input: string) {
  return input
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 1776))
    .replace(/؟$/, "")
    .replace(/منٹ/g, "minutes")
    .replace(/گھنٹ[ہے]/g, "hours")
    .replace(/اہم کام/g, "high priority")
    .replace(/شام (\d+) بجے تک/g, "by $1 pm")
    .replace(/صبح (\d+) بجے تک/g, "by $1 am")
    .replace(
      /\b(shaam|sham|subah) (\d+) baje tak\b/gi,
      (_, period, n) => "by " + n + (/^subah$/i.test(period) ? " am" : " pm"),
    )
    .replace(/(\d+ (?:minutes?|mins?|ghant[ae])) ke liye/gi, "for $1")
    .replace(/صبح (\d+) بجے/g, "at $1 am")
    .replace(/شام (\d+) بجے/g, "at $1 pm")
    .replace(/(\d+ (?:minutes|hours)) کے لیے/g, "for $1")
    .replace(/روزانہ/g, "daily")
    .replace(/ہر ہفتے/g, "weekly")
    .replace(
      /^(?:میرا )?(.+?) (?:کا )?روٹین (?:بناؤ|بنا دو)$/,
      "create routine $1",
    )
    .replace(/^(.+?) (?:ka )?plan (?:karo|kar do|banao)$/i, "plan $1")
    .replace(/^(.+?) (?:کا )?پلان (?:بناؤ|بنا دو|کرو)$/, "plan $1")
    .replace(
      /^(.+?) (?:ki |ka )?routine (?:banao|bana do|set karo)$/i,
      "create routine $1",
    )
    .replace(
      /^(.+?) (?:ke liye )?(?:time|slot) (?:batao|dhundo|nikalo)$/i,
      "find time for $1",
    );
}
export function routineCommand(raw: string, now: number) {
  const m = planningText(raw).match(
    /^(?:set up|create|add|set|make) (?:my |a )?(?:(daily|weekly|weekday|weekend) )?routine (?:for )?(.+)$/i,
  );
  if (!m) return;
  const repeat =
    m[1]?.toLowerCase().replace(/^(weekday|weekend)$/, "$1s") ?? "";
  return scheduleLanguage("schedule " + repeat + " " + m[2], now);
}

export function planningIntent(
  raw: string,
  now: number,
  follow = false,
): Intent | undefined {
  let text = planningText(raw);
  if (
    /^(?:(?:can you |help me )?(?:replan|adjust|plan|organize) (?:the )?(?:rest of (?:my |the )?|my remaining |remaining |what's left of my )(?:day|today)|replan my day|what should i do next|plan (?:aaj ka |mera )?(?:baaki|baki) (?:ka )?din|ab kya karun|plan (?:آج کا )?باقی دن|اب کیا کروں)$/i.test(
      text,
    )
  )
    return { kind: "remaining" };
  const infer = text.match(
    /^(?:suggest (?:a |my )?routine|routine (?:suggest karo|batao)|روٹین بتاؤ)(?: for (.+))?$/i,
  );
  if (infer) return { kind: "routine", name: infer[1] };
  const m = text.match(
    /^(?:can you |help me )?(?:find (?:a )?(?:time|slot) for|fit in|when (?:can|should) i|plan) (.+)$/i,
  );
  if (
    !m &&
    (!follow ||
      /^(?:start|stop|schedule|cancel|move|pause|show|what|delete|yes|no|help|review)\b/i.test(
        text,
      ))
  )
    return;
  text = m?.[1] ?? text;
  if (
    /^(?:my |the )?(?:day|morning|evening|afternoon|remaining day)\b/i.test(
      text,
    )
  )
    return;
  text = scheduleLanguage(text, now)
    .replace(/\btoday\b/gi, "")
    .trim();
  if (/\b(?:tomorrow|every|daily|weekly|from|on|next|in \d+)\b/i.test(text))
    return;
  const priority = text.match(/\b(high|normal|low) priority\b/i);
  const task: Task = { name: "" };
  if (priority) {
    task.priority = priority[1].toLowerCase() as Task["priority"];
    text = text.replace(priority[0], " ");
  }
  if (/\bfixed\b/i.test(text)) task.fixed = true;
  text = text.replace(/\b(?:fixed|flexible)\b/gi, " ").trim();
  const requested = text.match(
    new RegExp("\\bat (" + clockToken + ")\\b", "i"),
  );
  if (requested) {
    task.startTime = parseClock(requested[1]) ?? undefined;
    if (!task.startTime)
      throw new Error("Include the start time with AM or PM.");
    text = text.replace(requested[0], " ");
  }
  const deadline = text.match(
    new RegExp("\\b(?:by|before|deadline) (" + clockToken + ")\\b", "i"),
  );
  if (deadline) {
    task.deadline = parseClock(deadline[1]) ?? undefined;
    text = text.replace(deadline[0], " ");
  }
  if ((deadline && !task.deadline) || /\b(?:by|before|deadline)\b/i.test(text))
    throw new Error("Include the deadline with AM or PM, like by 6 PM.");
  text = text.replace(/\s+/g, " ").trim();
  if (!/\bfor\b/i.test(text))
    text = text.replace(
      /\b(\d+ (?:min(?:ute)?s?|hours?|ghant[ae]))$/i,
      "for $1",
    );
  const duration = text.match(/\s+for\s+(.+)$/i);
  if (duration) {
    task.durationMin = parseDuration(duration[1]) ?? undefined;
    if (!task.durationMin)
      throw new Error("Include a duration like for 30 minutes.");
    text = text.replace(duration[0], "");
  }
  task.name = text.replace(/[, ]+/g, " ").trim();
  if (!task.name || parseDuration(task.name))
    throw new Error("Which activity should I fit in?");
  return { kind: "task", task };
}
