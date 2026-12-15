import { pronounceWords, type Language } from "./language.ts";

// Short numbers cover clock faces and the common timer and review amounts.
const small = {
  en: "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" "),
  hi: [
    "शून्य एक दो तीन चार पाँच छह सात आठ नौ दस ग्यारह बारह तेरह चौदह पंद्रह सोलह सत्रह अठारह उन्नीस",
    "बीस इक्कीस बाईस तेईस चौबीस पच्चीस छब्बीस सत्ताईस अट्ठाईस उनतीस तीस इकतीस बत्तीस तैंतीस चौंतीस पैंतीस छत्तीस सैंतीस अड़तीस उनतालीस",
    "चालीस इकतालीस बयालीस तैंतालीस चवालीस पैंतालीस छियालीस सैंतालीस अड़तालीस उनचास पचास इक्यावन बावन तिरपन चौवन पचपन छप्पन सत्तावन अट्ठावन उनसठ",
    "साठ इकसठ बासठ तिरसठ चौंसठ पैंसठ छियासठ सड़सठ अड़सठ उनहत्तर सत्तर इकहत्तर बहत्तर तिहत्तर चौहत्तर पचहत्तर छिहत्तर सतहत्तर अठहत्तर उन्नासी",
    "अस्सी इक्यासी बयासी तिरासी चौरासी पचासी छियासी सतासी अट्ठासी नवासी नब्बे इक्यानवे बानवे तिरानवे चौरानवे पचानवे छियानवे सत्तानवे अट्ठानवे निन्यानवे",
  ].join(" ").split(" "),
  ur: [
    "صفر ایک دو تین چار پانچ چھ سات آٹھ نو دس گیارہ بارہ تیرہ چودہ پندرہ سولہ سترہ اٹھارہ انیس",
    "بیس اکیس بائیس تئیس چوبیس پچیس چھبیس ستائیس اٹھائیس انتیس تیس اکتیس بتیس تینتیس چونتیس پینتیس چھتیس سینتیس اڑتیس انتالیس",
    "چالیس اکتالیس بیالیس تینتالیس چوالیس پینتالیس چھیالیس سینتالیس اڑتالیس انچاس پچاس اکیاون باون ترپن چوّن پچپن چھپن ستاون اٹھاون انسٹھ",
    "ساٹھ اکسٹھ باسٹھ تریسٹھ چونسٹھ پینسٹھ چھیاسٹھ سڑسٹھ اڑسٹھ انہتر ستر اکہتر بہتر تہتر چوہتر پچھتر چھہتر ستتر اٹھہتر اناسی",
    "اسی اکیاسی بیاسی تراسی چوراسی پچاسی چھیاسی ستاسی اٹھاسی نواسی نوے اکانوے بانوے ترانوے چورانوے پچانوے چھیانوے ستانوے اٹھانوے ننانوے",
  ].join(" ").split(" "),
};
const tens = "zero ten twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const units = {
  en: ["hour", "minute", "second", "hundred", "thousand", "and"],
  hi: ["घंटे", "मिनट", "सेकंड", "सौ", "हज़ार", "और"],
  ur: ["گھنٹے", "منٹ", "سیکنڈ", "سو", "ہزار", "اور"],
};

function number(n: number, lang: Language): string {
  if (n >= 10_000 || !Number.isInteger(n)) return String(n);
  if (n < small[lang].length) return small[lang][n];
  if (n < 100) return tens[Math.floor(n / 10)] + (n % 10 ? "-" + small.en[n % 10] : "");
  const scale = n >= 1000 ? 1000 : 100;
  return number(Math.floor(n / scale), lang) + " " + units[lang][scale === 100 ? 3 : 4] +
    (n % scale ? " " + number(n % scale, lang) : "");
}

function amount(n: number, unit: number, lang: Language, adjective = false) {
  let word = units[lang][unit];
  if (lang === "en" && n !== 1 && !adjective) word += "s";
  if (unit === 0 && n === 1 && lang !== "en") word = lang === "hi" ? "घंटा" : "گھنٹہ";
  return number(n, lang) + " " + word;
}

function clock(hour: number, minute: number, lang: Language, label?: string) {
  // A bare “6:00” after “shaam 5:30” must not acquire a conflicting morning label.
  if (lang !== "en") {
    const suffix = lang === "hi" ? ["बजे", "बजकर "] : ["بجے", "بج کر "];
    const period = hour < 4 || hour >= 20 ? 3 : hour < 12 ? 0 : hour < 17 ? 1 : 2;
    const periods = lang === "hi" ? ["सुबह", "दोपहर", "शाम", "रात"] : ["صبح", "دوپہر", "شام", "رات"];
    return [label ?? periods[period], number(hour % 12 || 12, lang),
      minute ? suffix[1] + amount(minute, 1, lang) : suffix[0]].filter(Boolean).join(" ");
  }
  if (minute === 0 && (hour === 0 || hour === 12)) {
    return hour === 12 ? "noon" : "midnight";
  }
  return [number(hour % 12 || 12, lang), minute > 0 && minute < 10 ? "oh" : "",
    minute ? number(minute, lang) : "", hour >= 12 ? "P M" : "A M"].filter(Boolean).join(" ");
}

function expandNumbers(text: string, lang: Language) {
  const dateFormat = (iso: string) => {
    const date = new Date(iso + "T00:00:00Z");
    if (!Number.isFinite(+date) || !date.toISOString().startsWith(iso)) return iso;
    return date.toLocaleDateString(lang, {
      month: "long", day: "numeric", year: "numeric", timeZone: "UTC", numberingSystem: "latn",
    });
  };
  return text
    .replace(/[०-९٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) - (d >= "०" ? 0x966 : d >= "۰" ? 0x6f0 : 0x660)))
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, dateFormat)
    .replace(/(?:(सुबह|दोपहर|शाम|रात|صبح|دوپہر|شام|رات)\s+)?\b(\d{1,2})(?::([0-5]\d)(?:\s*([ap])\.?m\b)?|\s*([ap])\.?m\b)(?!:\d)(?:\s+(?:बजे|بجے))?/gi,
      (raw, period, hours, mins, tag, shortTag) => {
        let hour = Number(hours);
        const ampm = tag || shortTag;
        if (hour > 23 || (ampm && (hour < 1 || hour > 12))) return raw;
        const label = period ?? (!ampm && hour >= 1 && hour <= 12 ? "" : undefined);
        if (ampm) hour = hour % 12 + (ampm.toLowerCase() === "p" ? 12 : 0);
        return clock(hour, Number(mins ?? 0), lang, label);
      })
    .replace(/\b(\d{1,4})\s*h\s*(\d{1,2})\s*m\b/gi,
      (_, h, m) => [amount(+h, 0, lang), units[lang][5], amount(+m, 1, lang)].join(" "))
    .replace(/(?<!\d\.)\b(\d{1,4})([-\s]?)(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/gi,
      (_, count, sep, unit) => amount(+count, "hms".indexOf(unit[0].toLowerCase()), lang, sep === "-"))
    // Keep product identifiers, decimals, signed values and long digit strings intact.
    .replace(/(?<![\w:+-]|\d[.,])\d{1,4}(?![\w:]|[.,]\d)/g, (n) => number(+n, lang));
}

/** Formatting is confined to playback. The response and all user records keep their original spelling. */
export function speechText(input: string, lang: Language): string {
  const text = input.trim().replace(/\s+/g, " ")
    .replace(/^Your (\d+)-minute (.+) session has started\.$/, (_, minutes, name) =>
      "I've started your " + minutes + "-minute " + name +
      (/\b(?:timer|session)$/i.test(name) ? "." : " session."))
    .replace(/^You have no active activity\./, "Nothing's running.")
    .replace(/^There isn[’']t a running timer to pause\.$/, "No timer is running.")
    .replace(/[ \t]*[;•][ \t]*/g, ". ")
    .replace(/\s+[–—]\s+/g, ", ")
    .replace(/\b(API|HTML|CSS|JS|UI|UX|AI|PDF)\b/g, (s) => s.split("").join(" "));
  return expandNumbers(pronounceWords(text, lang), lang);
}
