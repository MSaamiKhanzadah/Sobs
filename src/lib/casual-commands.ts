/** Translate only explicit control phrases. Leave activity names and other speech intact. */
export function normalizeCasualCommand(input: string): string {
  const text = input.trim();
  const control = /^(?:(?:zara|please)\s+)?(.+?)(?:\s+(?:zara|please))?$/i.exec(text)?.[1] ?? text;
  if (/^(?:ruk(?:o| jao)?|rok do|pause karo|thodi der (?:ke liye )?rok do)$/i.test(control))
    return "pause";
  if (/^pause (?:that|this)(?: (?:timer|activity|session))?$/i.test(control)) return "pause";
  if (/^(?:wapas (?:chalu|shuru) karo|phir se (?:chalu|shuru) karo|resume karo|continue karo)$/i.test(control))
    return "resume";
  if (/^(?:i (?:got|was) interrupted|i need to (?:pause|step away)|brb|i'll be (?:right )?back|thoda ruk(?:o)?|break lena hai)$/i.test(control))
    return "pause";
  if (/^(?:i'm back|i am back|back to it|main wapas aa gay[ai])$/i.test(control))
    return "resume";
  const returnTo = control.match(/^(?:(?:go |switch |i'm |i am )?back to|carry on with|return to|wapas)\s+(.+?)(?:\s+(?:shuru|chalu|resume) karo)?$/i);
  if (returnTo) return `resume ${returnTo[1]}`;
  if (/^(?:band karo|khatam karo|finish karo|stop karo|ho gay[ai]|khatam ho gay[ai])$/i.test(control))
    return "finish";
  if (/^(?:stop|finish|end) (?:that|this)$/i.test(control)) return "finish";
  const extend = control.match(/^(?:(?:aur|extra)\s+(.+?)\s+(?:add|badha)\s+do|(.+?)\s+(?:aur|extra)\s+(?:de do|badha do))$/i);
  if (extend) return `add ${extend[1] ?? extend[2]}`;
  const start = control.match(/^(?:mujhe\s+)?(.+?)\s+(?:ke liye|for)\s+(.+?)\s+(?:padhna|karna|padhai karni|shuru karna)\s+hai$/i);
  if (start) return `start ${start[1]} for ${start[2]}`;
  const imperative = control.match(/^(?:shuru|start)\s+karo\s+(.+?)\s+(?:ke liye|for)\s+(.+)$/i);
  if (imperative) return `start ${imperative[1]} for ${imperative[2]}`;
  const hindi = control.replace(/^(?:ab |abhi )?(?:mai[n]? )?(?:ab |abhi )?/i, "");
  if (/\b(?:nahi|nahin|mat|kal|baad mein|phir|aur)\b/i.test(hindi)) return text;
  const timed = hindi.match(/^(.+?)\s+(.+? (?:minutes?|mins?|hours?|ghant[ae])) ke liye (?:shuru|start|track) karo$/i);
  if (timed) return "start " + timed[1] + " for " + timed[2];
  const finished = hindi.match(/^(.+?)\s+(?:khatam(?: ho gay[ai])?|ho gay[ai]|poora hua|band karo)$/i);
  if (finished) return "finish " + finished[1];
  const resume = hindi.match(/^(.+?)\s+(?:resume|continue|wapas (?:shuru|chalu)) karo$/i);
  if (resume) return "resume " + resume[1];
  if (/\b(?:mins?|minutes?|ghant[ae]) se\b/i.test(hindi)) return text;
  const doing = hindi.match(/^(.+?)\s+(?:(?:(?:shuru |start )?kar|le|padh|khel|dekh) rah[ai](?: (?:hu|hoon|hun))?|(?:shuru|start|track) (?:karo|kar do))$/i);
  if (doing) return "start " + doing[1];
  const want = hindi.match(/^(?:mujhe )?(.+?) (?:karn[ai]|padhna) hai$/i);
  if (want) return "start " + want[1];
  if (/^padh rah[ai](?: (?:hu|hoon|hun))?$/i.test(hindi)) return "start padhai";
  const begin = hindi.match(/^(?:shuru|start|track) karo (.+)$/i);
  if (begin) return "start " + begin[1];
  return text;
}
