export type Language = "en" | "hi" | "ur";
export const locales = { en: "en-US", hi: "hi-IN", ur: "ur-PK" } as const;

// A deliberately bounded pronunciation dictionary. Unknown names, product names
// and English words pass through. Never transliterate a whole string by sound.
const words: Record<string, [string, string]> = {
  ab: ["अब", "اب"], abhi: ["अभी", "ابھی"], aaj: ["आज", "آج"],
  kal: ["कल", "کل"], kya: ["क्या", "کیا"], kab: ["कब", "کب"],
  kaise: ["कैसे", "کیسے"], kyun: ["क्यों", "کیوں"], kahan: ["कहाँ", "کہاں"],
  kitna: ["कितना", "کتنا"], kitne: ["कितने", "کتنے"], kitni: ["कितनी", "کتنی"],
  aap: ["आप", "آپ"], aapka: ["आपका", "آپ کا"], aapki: ["आपकी", "آپ کی"],
  aapne: ["आपने", "آپ نے"], aapko: ["आपको", "آپ کو"], ne: ["ने", "نے"],
  apna: ["अपना", "اپنا"], apni: ["अपनी", "اپنی"], apne: ["अपने", "اپنے"],
  aapke: ["आपके", "آپ کے"], tum: ["तुम", "تم"], tumhara: ["तुम्हारा", "تمہارا"],
  mujhe: ["मुझे", "مجھے"], maine: ["मैंने", "میں نے"], mera: ["मेरा", "میرا"],
  meri: ["मेरी", "میری"], hum: ["हम", "ہم"], yeh: ["ये", "یہ"],
  woh: ["वो", "وہ"], bhi: ["भी", "بھی"], ya: ["या", "یا"],
  aur: ["और", "اور"], lekin: ["लेकिन", "لیکن"], nahi: ["नहीं", "نہیں"],
  haan: ["हाँ", "ہاں"], theek: ["ठीक", "ٹھیک"], achha: ["अच्छा", "اچھا"],
  ka: ["का", "کا"], ki: ["की", "کی"], ke: ["के", "کے"], ko: ["को", "کو"],
  liye: ["लिए", "لیے"], se: ["से", "سے"], tak: ["तक", "تک"],
  mein: ["में", "میں"], par: ["पर", "پر"], baad: ["बाद", "بعد"],
  pehle: ["पहले", "پہلے"], phir: ["फिर", "پھر"], wapas: ["वापस", "واپس"],
  hai: ["है", "ہے"], hain: ["हैं", "ہیں"], ho: ["हो", "ہو"],
  hoon: ["हूँ", "ہوں"], tha: ["था", "تھا"], thi: ["थी", "تھی"],
  kar: ["कर", "کر"], karo: ["करो", "کرو"], karna: ["करना", "کرنا"],
  karni: ["करनी", "کرنی"], karte: ["करते", "کرتے"], karein: ["करें", "کریں"],
  karun: ["करूँ", "کروں"], kiya: ["किया", "کیا"], diya: ["दिया", "دیا"],
  rahe: ["रहे", "رہے"], raha: ["रहा", "رہا"], rahi: ["रही", "رہی"],
  chahte: ["चाहते", "چاہتے"], chahti: ["चाहती", "چاہتی"],
  gaya: ["गया", "گیا"], gayi: ["गई", "گئی"], gaye: ["गए", "گئے"],
  shuru: ["शुरू", "شروع"], chalu: ["चालू", "چالو"], khatam: ["ख़त्म", "ختم"],
  poora: ["पूरा", "پورا"], bacha: ["बचा", "بچا"], baaki: ["बाकी", "باقی"],
  hue: ["हुए", "ہوئے"], hua: ["हुआ", "ہوا"], hui: ["हुई", "ہوئی"],
  der: ["देर", "دیر"], waqt: ["वक़्त", "وقت"], samay: ["समय", "سمے"],
  baje: ["बजे", "بجے"], ghanta: ["घंटा", "گھنٹہ"], ghante: ["घंटे", "گھنٹے"],
  subah: ["सुबह", "صبح"], shaam: ["शाम", "شام"], raat: ["रात", "رات"],
  din: ["दिन", "دن"], kaam: ["काम", "کام"], padhai: ["पढ़ाई", "پڑھائی"],
  padh: ["पढ़", "پڑھ"], padhna: ["पढ़ना", "پڑھنا"], aaram: ["आराम", "آرام"],
  padha: ["पढ़ा", "پڑھا"], padhi: ["पढ़ी", "پڑھی"], padhne: ["पढ़ने", "پڑھنے"],
  karne: ["करने", "کرنے"], chahenge: ["चाहेंगे", "چاہیں گے"], sakte: ["सकते", "سکتے"],
  ek: ["एक", "ایک"], paanch: ["पाँच", "پانچ"], das: ["दस", "دس"],
  pandrah: ["पंद्रह", "پندرہ"], bees: ["बीस", "بیس"], aadha: ["आधा", "آدھا"],
  shukriya: ["शुक्रिया", "شکریہ"], meherbani: ["मेहरबानी", "مہربانی"],
  baraye: ["बराए", "براہ"], janab: ["जनाब", "جناب"], zaroor: ["ज़रूर", "ضرور"],
  bataiye: ["बताइए", "بتائیے"], batao: ["बताओ", "بتاؤ"],
  yaad: ["याद", "یاد"], dila: ["दिला", "دلا"], dein: ["दें", "دیں"],
  naam: ["नाम", "نام"], haal: ["हाल", "حال"], liya: ["लिया", "لیا"],
  lagaya: ["लगाया", "لگایا"], laga: ["लगा", "لگا"],
  agla: ["अगला", "اگلا"], agli: ["अगली", "اگلی"], taiyar: ["तैयार", "تیار"],
  chaliye: ["चलिए", "چلیے"], chalo: ["चलो", "چلو"], bas: ["बस", "بس"],
  kijiye: ["कीजिए", "کیجیے"], lijiye: ["लीजिए", "لیجیے"], li: ["ली", "لی"],
  dobara: ["दोबारा", "دوبارہ"], padhiye: ["पढ़िए", "پڑھیے"],
  mubarak: ["मुबारक", "مبارک"], khair: ["ख़ैर", "خیر"],
};

// Names and prayer terms alone shouldn't switch an otherwise English response.
const names: typeof words = {
  sobs: ["सॉब्स", "سوبز"], saami: ["सामी", "سامی"], khanzadah: ["ख़ानज़ादा", "خانزادہ"],
  muhammad: ["मुहम्मद", "محمد"], aisha: ["आयशा", "عائشہ"], ahmed: ["अहमद", "احمد"],
  ali: ["अली", "علی"], fatima: ["फ़ातिमा", "فاطمہ"],
  allah: ["अल्लाह", "اللہ"], quran: ["क़ुरआन", "قرآن"], salah: ["सलात", "صلاۃ"],
  namaz: ["नमाज़", "نماز"], fajr: ["फ़ज्र", "فجر"], dhuhr: ["ज़ुहर", "ظہر"],
  asr: ["अस्र", "عصر"], maghrib: ["मग़रिब", "مغرب"], isha: ["इशा", "عشاء"],
  jummah: ["जुमुआ", "جمعہ"], wudu: ["वुज़ू", "وضو"], dua: ["दुआ", "دعا"],
  hadith: ["हदीस", "حدیث"], dhikr: ["ज़िक्र", "ذکر"], ramadan: ["रमज़ान", "رمضان"],
  suhoor: ["सुहूर", "سحور"], iftar: ["इफ़्तार", "افطار"], taraweeh: ["तरावीह", "تراویح"],
  sehri: ["सहरी", "سحری"], masjid: ["मस्जिद", "مسجد"], surah: ["सूरह", "سورہ"],
  sunnah: ["सुन्नत", "سنت"], zakat: ["ज़कात", "زکوٰۃ"], tahajjud: ["तहज्जुद", "تہجد"],
  inshallah: ["इंशा अल्लाह", "ان شاء اللہ"], alhamdulillah: ["अल्हम्दुलिल्लाह", "الحمد للہ"],
  mashallah: ["माशा अल्लाह", "ما شاء اللہ"], assalamualaikum: ["अस्सलामु अलैकुम", "السلام علیکم"],
};

const aliases: Record<string, string> = {
  nhi: "nahi", nahin: "nahi", kr: "kar", krna: "karna", hu: "hoon", hun: "hoon",
  acha: "achha", accha: "achha", thik: "theek", gya: "gaya", gyi: "gayi",
  khatm: "khatam", wqt: "waqt", vakt: "waqt", vaapas: "wapas", aram: "aaram",
  parhai: "padhai", padhayi: "padhai", baki: "baaki", liey: "liye",
  zuhr: "dhuhr", zohar: "dhuhr", zuhar: "dhuhr", namaaz: "namaz",
  jumuah: "jummah", jumma: "jummah", salat: "salah", hadees: "hadith",
  ramzan: "ramadan", zikr: "dhikr", wuzu: "wudu", wudhu: "wudu",
  mohammad: "muhammad", mohammed: "muhammad",
};

const roman = /\b[a-z]+(?:['’][a-z]+)?\b/gi;
const phrases = (text: string) => text
  .replace(/\b(?:as[ -]?sal[a]+m[u]?)\s+(?:al[ae]i?kum|alaykum)\b/gi, "Assalamualaikum")
  .replace(/\bin[ -]?sha+[ -]?allah\b/gi, "Inshallah")
  .replace(/\bm[a]+[ -]?sha[ -]?allah\b/gi, "Mashallah");
const keyOf = (word: string) => {
  const key = word.toLowerCase().replace(/['’]/g, "");
  return Object.hasOwn(aliases, key) ? aliases[key] : key;
};

export function detectLanguage(text: string, preferred?: Language): Language {
  const hi = text.match(/\p{Script=Devanagari}/gu)?.length ?? 0;
  const ur = text.match(/\p{Script=Arabic}/gu)?.length ?? 0;
  if (hi || ur) return hi >= ur ? "hi" : "ur";
  const tokens = (phrases(text).match(roman) ?? []).map(keyOf);
  const known = tokens.filter((k) => Object.hasOwn(words, k));
  const greeting = tokens.length === 1 && /^(?:assalamualaikum|inshallah|mashallah|alhamdulillah)$/.test(tokens[0]);
  const cue = known.some((k) => !/^(?:ab|par|se|ki|ko|ka|ya|hum|ho|li|ne|bas|das)$/.test(k));
  if (!greeting && (!cue || (known.length < 2 && tokens.length > 1))) return "en";
  if (preferred === "ur" || preferred === "hi") return preferred;
  return tokens.some((k) => /^(?:waqt|janab|shukriya|meherbani|baraye|assalamualaikum|alhamdulillah|inshallah)$/.test(k))
    ? "ur" : "hi";
}

export function pronounceWords(text: string, language: Language) {
  const phrase = phrases(text);
  if (language === "en")
    return phrase
      .replace(/\bqur['’]?an\b/gi, "Qur'an")
      .replace(/\b(?:dhuhr|zuhr)\b/gi, "Zuhr")
      .replace(/\bSaami\b/gi, "Saa-mee")
      .replace(/\bIsha\b/gi, "Ishaa")
      .replace(/\bsalah\b/gi, "Salaah")
      .replace(/\bInshallah\b/g, "In sha Allah")
      .replace(/\bMashallah\b/g, "Ma sha Allah")
      .replace(/\bAssalamualaikum\b/g, "Assalamu alaikum");
  const index = language === "hi" ? 0 : 1;
  return phrase.replace(roman, (word, offset) => {
    // “the” and “main” are homographs in the app's mixed-language prompts.
    const key = keyOf(word);
    if (key === "the" && /\b(?:rahe|karte|hue)\s+$/i.test(phrase.slice(0, offset)))
      return index ? "تھے" : "थे";
    if (key === "main" && /^\s+(?:abhi|aaj|kal|aap|padh|kaam|kar|python|coding|hoon)\b/i.test(phrase.slice(offset + word.length)))
      return index ? "میں" : "मैं";
    if (Object.hasOwn(names, key) && word !== "ASR") return names[key][index];
    if (!Object.hasOwn(words, key) || /^[A-Z]{2,3}$/.test(word)) return word;
    return words[key][index];
  });
}
