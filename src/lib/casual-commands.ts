/** Translate only explicit control phrases. Leave activity names and other speech intact. */
export function normalizeCasualCommand(input: string): string {
  const text = input.trim();
  const control = /^(?:(?:zara|please)\s+)?(.+?)(?:\s+(?:zara|please))?$/i.exec(text)?.[1] ?? text;
  if (/^(?:ruk(?:o| jao)?|rok do|pause karo|thodi der (?:ke liye )?rok do)$/i.test(control))
    return "pause";
  if (/^pause (?:that|this)(?: (?:timer|activity|session))?$/i.test(control)) return "pause";
  if (/^(?:wapas (?:chalu|shuru) karo|phir se (?:chalu|shuru) karo|resume karo|continue karo)$/i.test(control))
    return "resume";
  const returnTo = control.match(/^(?:go back to|carry on with)\s+(.+)$/i);
  if (returnTo) return `resume ${returnTo[1]}`;
  if (/^(?:band karo|khatam karo|finish karo|stop karo|ho gaya)$/i.test(control))
    return "finish";
  if (/^(?:stop|finish|end) (?:that|this)$/i.test(control)) return "finish";
  const extend = control.match(/^(?:(?:aur|extra)\s+(.+?)\s+(?:add|badha)\s+do|(.+?)\s+(?:aur|extra)\s+(?:de do|badha do))$/i);
  if (extend) return `add ${extend[1] ?? extend[2]}`;
  const start = control.match(/^(?:mujhe\s+)?(.+?)\s+(?:ke liye|for)\s+(.+?)\s+(?:padhna|karna|padhai karni|shuru karna)\s+hai$/i);
  if (start) return `start ${start[1]} for ${start[2]}`;
  const imperative = control.match(/^(?:shuru|start)\s+karo\s+(.+?)\s+(?:ke liye|for)\s+(.+)$/i);
  if (imperative) return `start ${imperative[1]} for ${imperative[2]}`;
  return text;
}
