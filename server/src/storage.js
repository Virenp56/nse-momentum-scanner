// src/storage.js
// Day records (scans + picks), one per trading day, kept in the key-value
// store (MongoDB in production, local files in development). Earlier days are
// kept, so History can show previous days after restarts.
import { getDoc, setDoc, listKeys } from "./db.js";

const dateKey = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

const keyFor = (date) => `day:${date}`;

function createEmptyDay(date = dateKey()) {
  return { date, scans: [], recommendations: {}, archived: false };
}

export async function getToday() {
  const date = dateKey();
  return (await getDoc(keyFor(date))) || createEmptyDay(date);
}

export async function saveToday(data) {
  const date = dateKey();
  const day = {
    ...createEmptyDay(date),
    scans: data.scans || [],
    recommendations: data.recommendations || {},
    failed: data.failed || {}, // slot scans that failed after retries
    likely: data.likely || null, // 09:28 preview of the 09:30 pick
    closed: data.closed || null, // exchange holiday: { reason, at }
  };
  return setDoc(keyFor(date), day);
}

export async function clearToday() {
  return setDoc(keyFor(dateKey()), createEmptyDay());
}

export async function getDay(date) {
  return getDoc(keyFor(date));
}

// Recent days with their picks (newest first), for the History tab
export async function getHistory(limit = 30) {
  const keys = await listKeys("day:", limit);
  const days = await Promise.all(keys.map((k) => getDoc(k)));
  return days.filter(Boolean).map((d) => ({
    date: d.date,
    routine: d.routine || null, // the day's trade replayed (outcomes.js)
    scans: (d.scans || []).map((s) => ({
      time: s.time,
      timestamp: s.timestamp,
      note: s.recommendations?.note || null,
      picks: (s.recommendations?.topPicks || []).map((p) => ({
        symbol: p.symbol, signal: p.signal, side: p.side, entry: p.entry,
        stopLoss: p.trade?.stopLossPrice, change: p.currentChange, newsBasis: p.newsBasis ?? null,
        pickTime: p.pickTime || null, outcome: p.outcome || null,
      })),
    })),
  }));
}
