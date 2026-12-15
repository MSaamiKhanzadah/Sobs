import assert from "node:assert/strict";
import test from "node:test";
import { CHECK_IN_QUESTION } from "../src/lib/accountability.ts";
import { detectLanguage } from "../src/lib/tts/language.ts";
import { planSpeech, type Voice } from "../src/lib/tts/provider.ts";
import { speechText } from "../src/lib/tts/speechText.ts";

function voice(lang: string, name: string, localService = true): Voice {
  return { lang, name, voiceURI: name, localService, default: false };
}
const en = voice("en-IN", "English");
const hi = voice("hi-IN", "Hindi");
const ur = voice("ur-PK", "Urdu");
const voices = [en, hi, ur];
const prefs = { voiceURI: "", speechRate: 1 };

test("the displayed check-in and gap question have separate, single-voice speech input", () => {
  const parts = planSpeech(CHECK_IN_QUESTION, voices, prefs);
  assert.equal(parts.length, 1);
  assert.equal(parts[0].voice, hi);
  assert.equal(parts[0].text, "Boss, अभी क्या कर रहे हो, या क्या करना चाहते हो?");
  assert.equal(CHECK_IN_QUESTION, "Boss, abhi kya kar rahe ho, ya kya karna chahte ho?");
  assert.ok(parts[0].pitch > 1);
  const gap = planSpeech("Boss, 1:30 PM se 2:05 PM tak kya kar rahe the?", voices, prefs);
  assert.equal(gap.length, 1);
  assert.equal(gap[0].text, "Boss, दोपहर एक बजकर तीस मिनट से दोपहर दो बजकर पाँच मिनट तक क्या कर रहे थे?");
});

test("English terms, unfamiliar names and homographs survive mixed-language pronunciation", () => {
  const input = "Saami, 5 min mein the next React task shuru karo.";
  assert.equal(planSpeech(input, voices, prefs)[0].text, "सामी, पाँच मिनट में the next React task शुरू करो.");
  const mixed = planSpeech("Zarina, aapka Python timer 30 minutes ke liye shuru ho gaya hai.", voices, prefs);
  assert.equal(mixed.length, 1);
  assert.equal(mixed[0].text, "Zarina, आपका Python timer तीस मिनट के लिए शुरू हो गया है.");
  for (const text of [
    "Yes, boss?", "Today the main session is on AI at 4 PM.",
    "Read the Quran after Fajr namaz.", "Practice Python with Saami Khanzadah.",
    "Don't interrupt the main timer.", "Your day starts at 07:00.",
  ]) assert.equal(detectLanguage(text), "en", text);
});

test("Roman Urdu, common names and prayer terms use the selected script", () => {
  const sentence = "Saami, Maghrib ki namaz ka waqt shaam 6:30 baje hai.";
  const [part] = planSpeech(sentence, voices, prefs);
  assert.equal(part.voice, ur);
  assert.equal(part.text, "سامی, مغرب کی نماز کا وقت شام چھ بج کر تیس منٹ ہے.");
  assert.equal(planSpeech("Assalamu alaikum!", voices, prefs)[0].text, "السلام علیکم!");
  assert.equal(speechText("Qur’an, Zuhr, Isha, jummah, wudu, In sha Allah", "hi"),
    "क़ुरआन, ज़ुहर, इशा, जुमुआ, वुज़ू, इंशा अल्लाह");
  assert.equal(speechText("Qur'an, Fajr, Salah, Asr, dua, Alhamdulillah", "ur"),
    "قرآن, فجر, صلاۃ, عصر, دعا, الحمد للہ");
  assert.equal(speechText("Saami, Quran after Isha.", "en"), "Saa-mee, Qur'an after Ishaa.");
});

test("counts, durations and wall-clock times expand without rewriting identifiers", () => {
  assert.equal(speechText("Your 30-minute Python session has started.", "en"),
    "I've started your thirty minute Python session.");
  assert.equal(speechText("Your 15-minute Focus session session has started.", "en"),
    "I've started your fifteen minute Focus session.");
  assert.equal(speechText("Your 30-minute timer session has started.", "en"),
    "I've started your thirty minute timer.");
  assert.equal(speechText("1h 5m; 0m; 1 min; 30s; 120 minutes.", "en"),
    "one hour and five minutes. zero minutes. one minute. thirty seconds. one hundred twenty minutes.");
  assert.equal(speechText("00:00, 12 PM, 13:05, 9:30 AM, 23:59.", "en"),
    "midnight, noon, one oh five P M, nine thirty A M, eleven fifty-nine P M.");
  assert.equal(speechText("React 18.2, CS101, A12, 123456, 1.5 hours.", "en"),
    "React 18.2, CS101, A12, 123456, 1.5 hours.");
  assert.equal(speechText("अभी १०:३० बजे हैं।", "hi"), "अभी दस बजकर तीस मिनट हैं।");
  assert.equal(speechText("शाम ५:३० बजे से ६:०० बजे तक।", "hi"),
    "शाम पाँच बजकर तीस मिनट से छह बजे तक।");
  assert.equal(speechText("صبح ۵:۰۵ بجے، ۳۵ منٹ۔", "ur"), "صبح پانچ بج کر پانچ منٹ، پینتیس منٹ۔");
  assert.equal(speechText("1h 15m", "hi"), "एक घंटा और पंद्रह मिनट");
  assert.equal(speechText("2h 1m", "ur"), "دو گھنٹے اور ایک منٹ");
});

test("language compatibility, user choice, locality and quality hints rank available voices", () => {
  const local = voice("hi_IN", "Hindi Enhanced");
  const online = voice("hi-IN", "Natural Neural Hindi", false);
  const list = [online, hi, en, local];
  const text = "अभी क्या कर रहे हो?";
  assert.equal(planSpeech(text, list, prefs)[0].voice, local);
  assert.equal(planSpeech(text, list, { ...prefs, voiceURI: en.voiceURI })[0].voice, local);
  assert.equal(planSpeech(text, list, { ...prefs, voiceURI: hi.voiceURI })[0].voice, hi);
  assert.equal(planSpeech(text, list, { ...prefs, voiceURI: "removed" })[0].voice, local);
  const preferred = planSpeech(CHECK_IN_QUESTION, voices, { ...prefs, voiceURI: ur.voiceURI })[0];
  assert.equal(preferred.voice, ur);
  assert.match(preferred.text, /ابھی کیا کر رہے ہو/);
  const selection = { ...prefs, voiceURI: hi.voiceURI };
  const sample = "Hi Boss, I’m Sobs. Ready when you are.";
  assert.equal(planSpeech(sample, voices, selection)[0].voice, en);
  assert.equal(planSpeech(sample, voices, selection, { previewVoice: true })[0].voice, hi);
});

test("unavailable voices retain Roman text or request the original script's locale", () => {
  assert.equal(planSpeech(CHECK_IN_QUESTION, [en, ur], prefs)[0].voice, ur);
  for (const available of [[], [en]]) {
    const [part] = planSpeech(CHECK_IN_QUESTION, available, prefs);
    assert.equal(part.text, CHECK_IN_QUESTION);
    assert.equal(part.lang, "en-IN");
    const [native] = planSpeech("آپ کیسے ہیں؟", available, prefs);
    assert.equal(native.voice, undefined);
    assert.equal(native.lang, "ur-PK");
    assert.equal(native.text, "آپ کیسے ہیں؟");
  }
  assert.equal(planSpeech("Yes, boss?", [], prefs)[0].lang, "en-US");
});

test("sentence transitions are bounded and custom pronunciation stays out of the display value", () => {
  const parts = planSpeech("अभी 5 मिनट बाकी हैं। Ready? آپ ٹھیک ہیں؟", voices, prefs);
  assert.deepEqual(parts.map((p) => p.voice), [hi, en, ur]);
  assert.equal(planSpeech("Ready. Let's begin.", voices, prefs).length, 1);
  const label = "Read SQL";
  const [custom] = planSpeech(label, voices, prefs, { spokenText: "Read sequel" });
  assert.equal(custom.text, "Read sequel");
  assert.equal(label, "Read SQL");
  const long = planSpeech("Reading at 10:00 AM; ".repeat(40), voices, prefs);
  assert.ok(long.length > 1);
  assert.equal(long.map((p) => p.text).join(" ").match(/Reading/g)?.length, 40);
  assert.deepEqual(planSpeech("  ", voices, prefs), []);
});
