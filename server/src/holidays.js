// src/holidays.js
// Is the NSE cash market open today? Before this, weekday timers ran on
// exchange holidays too (e.g. 25 Dec 2026, Christmas), and NSE's losers list
// then still shows the PREVIOUS session, which could produce a stale "pick".
// Two sources:
//   1. NSE's trading-holiday list (api/holiday-master), saved once a day
//   2. only if that list is unavailable: whether NIFTY 50 has any 1-minute
//      candles today after 09:18 (Upstox); none means no trading
// If both are unavailable the market is assumed open (old behaviour).

import { fetchNseJson, withBrowserJob, timedFetch } from "./nse.js";
import { getDoc, setDoc } from "./db.js";

const MON = { Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06", Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12" };
const istDate = () => new Date(Date.now() + 19800000).toISOString().slice(0, 10);
const istMin = () => { const d = new Date(Date.now() + 19800000); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
const toIso = (s) => { const m = String(s || "").match(/^(\d{2})-([A-Za-z]{3})-(\d{4})/); return m && MON[m[2]] ? `${m[3]}-${MON[m[2]]}-${m[1]}` : null; };

// Saves { day, list: [{ date, name }] } from NSE (cash market holidays).
export async function refreshHolidays() {
  const h = await withBrowserJob(() => fetchNseJson("https://www.nseindia.com/api/holiday-master?type=trading"));
  const list = (h?.CM || []).map((x) => ({ date: toIso(x.tradingDate), name: x.description })).filter((x) => x.date);
  if (!list.length) throw new Error("NSE holiday list empty");
  return saveHolidays(list);
}
export async function saveHolidays(list) {
  await setDoc("holidays", { day: istDate(), list });
  cache = { day: null, result: null }; // look again with the new list
  return list;
}

// Last trading day before `isoDate`: skips weekends and the known holidays,
// so results from the session before a holiday still count the day after it.
export async function previousSession(isoDate) {
  const off = new Set(((await getDoc("holidays").catch(() => null))?.list || []).map((x) => x.date));
  const d = new Date(isoDate + "T00:00:00Z");
  do d.setUTCDate(d.getUTCDate() - 1); while ([0, 6].includes(d.getUTCDay()) || off.has(d.toISOString().slice(0, 10)));
  return d.toISOString().slice(0, 10);
}

export async function holidayToday() {
  const saved = await getDoc("holidays").catch(() => null);
  return (saved?.list || []).find((x) => x.date === istDate()) || null;
}

// NIFTY 50 1-minute candles today (Upstox). true / false, or null if unknown.
async function niftyTradedToday() {
  try {
    const key = encodeURIComponent("NSE_INDEX|Nifty 50");
    const r = await timedFetch(`https://api.upstox.com/v3/historical-candle/intraday/${key}/minutes/1`, { headers: { Accept: "application/json" } }, 10000);
    if (!r.ok) return null;
    const j = await r.json();
    return (j?.data?.candles || []).some((c) => String(c[0]).slice(0, 10) === istDate());
  } catch {
    return null;
  }
}

// { open: boolean, reason, source } for today; cached per day.
// The NSE holiday list decides. Only if that list is not available, an empty
// NIFTY chart after 09:18 counts as closed (a feed hiccup must not cancel a
// normal trading day when the list says it is a working day).
let cache = { day: null, result: null };
export async function marketStatus() {
  const day = istDate();
  if (cache.day === day && cache.result && cache.result.source !== "assumed") return cache.result;
  const saved = await getDoc("holidays").catch(() => null);
  let result;
  // a list without any date in the current year is out of date (e.g. NSE
  // blocked the download around New Year): fall back to the price check
  const current = (saved?.list || []).some((x) => x.date.slice(0, 4) === day.slice(0, 4));
  if (current) {
    const h = saved.list.find((x) => x.date === day);
    result = h ? { open: false, reason: `NSE holiday: ${h.name}`, source: "NSE holiday list" } : { open: true, reason: "trading day", source: "NSE holiday list" };
  } else if (istMin() >= 9 * 60 + 18) {
    const traded = await niftyTradedToday();
    if (traded === false) result = { open: false, reason: "No trading today (no NIFTY prices since 9:15)", source: "prices" };
    else if (traded === true) result = { open: true, reason: "market open", source: "prices" };
  }
  result ||= { open: true, reason: "assumed open", source: "assumed" };
  cache = { day, result };
  return result;
}
