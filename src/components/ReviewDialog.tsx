import { useState } from "react";
import type { ReviewEntry } from "../types";
import { describe, words, type ReviewSession } from "../lib/review";
import { formatDuration } from "../lib/history";
import Modal from "./Modal";

interface Props {
  session: ReviewSession;
  history: ReviewEntry[];
  close: () => void;
  respond: (text: string) => void;
  read: (text: string) => void;
  listen?: () => void;
  listening: boolean;
  carry: (key: string, time: string) => void;
}
export default function ReviewDialog({
  session,
  history,
  close,
  respond,
  read,
  listen,
  listening,
  carry,
}: Props) {
  const { entry, report, language, prompt } = session;
  const [answer, setAnswer] = useState("");
  const [time, setTime] = useState("");
  const [key, setKey] = useState(report.overdue[0]?.key);
  const t = words.bind(null, language);
  const { facts } = describe(report, language);
  const title = entry.weekly
    ? t("Weekly review", "Hafte ka jaiza", "ہفتہ وار جائزہ")
    : t("Daily review", "Din ka jaiza", "روزانہ جائزہ");
  return (
    <Modal title={title} onClose={close}>
      <div className="daily-review" dir={language === "ur" ? "rtl" : "ltr"}>
        <div className="review-total">
          <span>
            {entry.weekly ? report.start + " – " : ""}
            {entry.end}
          </span>
          <strong>{formatDuration(report.reported)}</strong>
          <p>
            {t(
              "Confirmed tracked time · self-reported",
              "Aapka darj kiya hua waqt",
              "آپ کا درج کیا ہوا وقت",
            )}
          </p>
        </div>
        <p>{entry.brief}</p>
        <details open={session.detailed} className="day-breakdown">
          <summary>{t("Details", "Tafseel", "تفصیل")}</summary>
          {facts.map(([label, value]) => (
            <p key={label} className="field-help">
              <strong>{label}</strong> · {value}
            </p>
          ))}
          <button className="text-button" onClick={() => read(entry.detail)}>
            {t("Read details", "Tafseel sunao", "تفصیل سنائیں")}
          </button>
        </details>
        {entry.notes.map((note) => (
          <p key={note}>
            {t("Reflection", "Note", "نوٹ")} · {note}
          </p>
        ))}
        {entry.priorities.map((p) => (
          <p key={p.date + p.text}>
            {p.date} · {p.text}
          </p>
        ))}
        {prompt && <p role="status">{prompt}</p>}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (answer.trim()) {
              respond(answer);
              setAnswer("");
            }
          }}
        >
          <label className="field">
            {t("Reply or add a note", "Jawab ya note", "جواب یا نوٹ")}
            <input
              value={answer}
              maxLength={500}
              onChange={(e) => setAnswer(e.target.value)}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <button className="button secondary" disabled={!answer.trim()}>
              {t("Save reply", "Jawab rakhein", "جواب محفوظ کریں")}
            </button>
            {listen && (
              <button
                type="button"
                className="button secondary"
                onClick={listen}
              >
                {listening
                  ? t("Stop listening", "Ruko", "رکیں")
                  : t("Speak", "Boliye", "بولیں")}
              </button>
            )}
            <button
              type="button"
              className="text-button"
              onClick={() => respond("set priority")}
            >
              {t("Tomorrow’s priority", "Kal ki priority", "کل کی ترجیح")}
            </button>
          </div>
        </form>
        {key && (
          <details className="day-breakdown">
            <summary>
              {t(
                "Reschedule unfinished work",
                "Kal ke liye rakhein",
                "کل کے لیے رکھیں",
              )}
            </summary>
            <label className="field">
              {t("Activity", "Kaam", "کام")}
              <select value={key} onChange={(e) => setKey(e.target.value)}>
                {report.overdue.map((o) => (
                  <option key={o.key} value={o.key}>
                    {o.name} · {o.date} {o.startTime}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              {t("Tomorrow at", "Kal", "کل")}
              <input
                type="time"
                value={time}
                onChange={(e) => setTime(e.target.value)}
              />
            </label>
            <button
              className="button secondary"
              disabled={!time}
              onClick={() => carry(key, time)}
            >
              {t("Preview for tomorrow", "Kal ka preview", "کل کی جھلک")}
            </button>
          </details>
        )}
        {history.length > 1 && (
          <details className="day-breakdown">
            <summary>
              {t("Previous reviews", "Pichhle jaize", "پچھلے جائزے")}
            </summary>
            {history
              .filter((r) => r.id !== entry.id)
              .map((r) => (
                <details key={r.id}>
                  <summary>
                    {r.end} · {r.weekly ? "Weekly" : "Daily"}
                  </summary>
                  <p>{r.brief}</p>
                  <p>{r.detail}</p>
                  {r.notes.map((n) => (
                    <p key={n}>{n}</p>
                  ))}
                  {r.priorities.map((p) => (
                    <p key={p.date + p.text}>
                      {p.date} · {p.text}
                    </p>
                  ))}
                </details>
              ))}
          </details>
        )}
        <div className="modal-actions">
          <button
            className="button secondary"
            onClick={() => read(entry.brief)}
          >
            {t("Read aloud", "Sunao", "سنائیں")}
          </button>
          <button className="button primary" onClick={close}>
            {t("Done", "Bas", "مکمل")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
