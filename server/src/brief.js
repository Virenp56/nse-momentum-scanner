// src/brief.js
// Morning brief: market context + company events, gathered before the day's
// picks. No AI: only structured exchange / market data and raw headlines.
//
// The brief does NOT change any recommendation. It adds risk FLAGS to picks
// (results today, ex-dates, F&O ban, fresh announcements, bulk/block deals)
// because event-driven gaps were never part of the tested strategies.

import { fetchNseJson, fetchAllIndices, withBrowserJob, timedFetch } from "./nse.js";
import { getDoc, setDoc } from "./db.js";
import { bseNews } from "./bseNews.js";
import { previousSession } from "./holidays.js";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
const MON = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

// ---- dates (IST) --------------------------------------------------------------
const istNow = () => new Date(Date.now() + 19800000); // shifted: use getUTC* for IST fields
const ymd = (d) => d.toISOString().slice(0, 10);
export const istToday = () => ymd(istNow());
const ddmmyyyy = (isoDate) => isoDate.split("-").reverse().join("-");
const addDays = (isoDate, n) => { const d = new Date(isoDate + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
// "01-Dec-2026" or "01-Dec-2026 21:32:45" -> "2026-12-01" (+ time)
function nseDate(s) {
  const m = String(s || "").match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})(?:\s+(\d{2}:\d{2}))?/);
  if (!m || MON[m[2]] === undefined) return null;
  const iso = `${m[3]}-${String(MON[m[2]] + 1).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return { date: iso, time: m[4] || null };
}

// ---- sources --------------------------------------------------------------------
async function yahoo(symbol, name) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=5d`;
  const res = await timedFetch(url, { headers: { "User-Agent": UA } }, 10000);
  if (!res.ok) throw new Error(`Yahoo ${symbol} HTTP ${res.status}`);
  const r = (await res.json())?.chart?.result?.[0];
  const closes = (r?.indicators?.quote?.[0]?.close || []).filter((c) => c != null);
  const last = r?.meta?.regularMarketPrice ?? closes.at(-1);
  const prev = closes.length >= 2 ? closes.at(-2) : null;
  return {
    name, symbol, last,
    changePct: prev ? Math.round(((last - prev) / prev) * 10000) / 100 : null,
    asOf: r?.meta?.regularMarketTime ? new Date(r.meta.regularMarketTime * 1000).toISOString() : null,
  };
}

const GLOBAL = [
  ["^GSPC", "S&P 500"], ["^IXIC", "Nasdaq"], ["^DJI", "Dow Jones"],
  ["^N225", "Nikkei 225"], ["^HSI", "Hang Seng"], ["BZ=F", "Brent crude"], ["USDINR=X", "USD/INR"],
];

async function banList() {
  const res = await timedFetch("https://nsearchives.nseindia.com/content/fo/fo_secban.csv", { headers: { "User-Agent": UA } }, 10000);
  if (!res.ok) throw new Error(`ban list HTTP ${res.status}`);
  const lines = (await res.text()).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // header: "Securities in Ban For Trade Date 02-DEC-2026:" (month in capitals)
  const m = lines[0]?.match(/(\d{2})-([A-Za-z]{3})-(\d{4})/);
  const forDate = m ? nseDate(`${m[1]}-${m[2][0].toUpperCase()}${m[2].slice(1).toLowerCase()}-${m[3]}`)?.date : null;
  return { forDate, symbols: lines.slice(1).map((l) => l.split(",")[1]?.trim()).filter(Boolean) };
}

// Run a source; keep going if it fails, but record the failure.
async function safe(name, fn, errors) {
  try { return await fn(); } catch (e) { errors.push(`${name}: ${e.message.slice(0, 120)}`); return null; }
}

// ---- NSE event lists (shared by the brief and the scan-time news check) ----------
const meetingsUrl = (lastSession, today) => `https://www.nseindia.com/api/corporate-board-meetings?index=equities&from_date=${ddmmyyyy(lastSession)}&to_date=${ddmmyyyy(addDays(today, 10))}`;
const ACTIONS_URL = "https://www.nseindia.com/api/corporates-corporateActions?index=equities";
const announcementsUrl = (lastSession, today) => `https://www.nseindia.com/api/corporate-announcements?index=equities&from_date=${ddmmyyyy(lastSession)}&to_date=${ddmmyyyy(today)}`;

const mapMeetings = (raw) => (Array.isArray(raw) ? raw : []).map((m) => ({
  symbol: m.bm_symbol, date: nseDate(m.bm_date)?.date, purpose: m.bm_purpose,
  desc: (m.bm_desc || "").slice(0, 220),
  results: /financial results|results/i.test(`${m.bm_purpose} ${m.bm_desc}`),
})).filter((m) => m.symbol && m.date);

const mapActions = (raw, today) => (Array.isArray(raw) ? raw : []).map((a) => ({
  symbol: a.symbol, exDate: nseDate(a.exDate)?.date, subject: a.subject,
})).filter((a) => a.symbol && a.exDate && a.exDate >= today && a.exDate <= addDays(today, 10));

const mapAnnouncements = (raw, lastSession) => (Array.isArray(raw) ? raw : []).map((a) => {
  const when = nseDate(a.an_dt);
  return {
    symbol: a.symbol, date: when?.date, time: when?.time,
    subject: a.desc, text: (a.attchmntText || "").slice(0, 240), link: a.attchmntFile || null,
  };
}).filter((a) => a.symbol && a.date && (a.date > lastSession || (a.date === lastSession && (a.time || "00:00") >= "15:30")));

// The event lists alone, mapped; null where a source failed. Used on the PC
// (pcNews.js); must run inside withBrowserJob.
export async function fetchEventLists(today, lastSession, errors) {
  const meetings = await safe("board meetings", () => fetchNseJson(meetingsUrl(lastSession, today)), errors);
  const actions = await safe("corporate actions", () => fetchNseJson(ACTIONS_URL), errors);
  const announcements = await safe("announcements", () => fetchNseJson(announcementsUrl(lastSession, today)), errors);
  const ban = await safe("ban list", () => banList(), errors);
  // an answer that is not a list is a failure, not "no events"
  const ok = (name, raw, map) => { if (Array.isArray(raw)) return map(raw); if (raw != null) errors.push(`${name}: unexpected answer`); return null; };
  return {
    meetings: ok("board meetings", meetings, mapMeetings),
    actions: ok("corporate actions", actions, (x) => mapActions(x, today)),
    announcements: ok("announcements", announcements, (x) => mapAnnouncements(x, lastSession)),
    ban,
  };
}

// ---- build ----------------------------------------------------------------------
export async function buildBrief() {
  return withBrowserJob(buildBriefNow);
}

// ---- keeping the last good news -----------------------------------------------
// When NSE refuses a news list, the new brief keeps that list from the last
// brief (up to 4 days old: meetings and ex-dates are published 10 days ahead).
// newsAsOf says from which day each list is; null = not available at all.
// Before this, a blocked morning (2026-12-23) replaced good lists with empty
// ones, and the scans could not see results or ex-dates.
const NEWS_LISTS = ["meetings", "actions", "announcements"];
export function newsAsOf(brief, field) {
  if (!brief) return null;
  // briefs saved before newsAsOf existed: an empty list may be a failed one
  return brief.newsAsOf ? brief.newsAsOf[field] || null : brief[field]?.length ? brief.date : null;
}
// fresh: { meetings, actions, announcements } mapped lists, null where failed
export function keepLastGoodNews(fresh, prev, today, lastSession) {
  const still = {
    meetings: (m) => m.date >= lastSession,
    actions: (a) => a.exDate >= today,
    announcements: (a) => a.date > lastSession || (a.date === lastSession && (a.time || "00:00") >= "15:30"),
  };
  const lists = {}, asOf = {};
  for (const f of NEWS_LISTS) {
    const from = newsAsOf(prev, f);
    if (fresh[f]) { lists[f] = fresh[f]; asOf[f] = today; }
    else if (from && from >= addDays(today, -4)) { lists[f] = prev[f].filter(still[f]); asOf[f] = from; }
    else { lists[f] = []; asOf[f] = null; }
  }
  return { ...lists, newsAsOf: asOf };
}

async function buildBriefNow() {
  const today = istToday();
  const lastSession = await previousSession(today);
  const errors = [];
  // Once NSE refuses the session, the other NSE lists would each spend ~30 s
  // on the same refusal (a 203 s brief on 2026-12-23): skip them instead.
  let refused = false;
  const nse = (name, fn) => safe(name, async () => {
    if (refused) throw new Error("skipped, NSE is blocking");
    try { return await fn(); } catch (e) { refused ||= /Warmup Failed/.test(e.message); throw e; }
  }, errors);

  // One source at a time: the NSE ones share one browser, and running them
  // together pushed a 512 MB host (Render free plan) out of memory.
  const global = await safe("global", async () => (await Promise.all(GLOBAL.map(([s, n]) => yahoo(s, n).catch(() => ({ name: n, symbol: s, last: null, changePct: null }))))), errors);
  const indices = await nse("indices", () => fetchAllIndices());
  const preopen = await nse("pre-open", () => fetchNseJson("https://www.nseindia.com/api/market-data-pre-open?key=FO"));
  const fiidii = await nse("FII/DII", () => fetchNseJson("https://www.nseindia.com/api/fiidiiTradeReact"));
  const ban = await safe("ban list", () => banList(), errors);
  const meetings = await nse("board meetings", () => fetchNseJson(meetingsUrl(lastSession, today)));
  const actions = await nse("corporate actions", () => fetchNseJson(ACTIONS_URL));
  const announcements = await nse("announcements", () => fetchNseJson(announcementsUrl(lastSession, today)));
  const deals = await nse("bulk/block deals", () => fetchNseJson("https://www.nseindia.com/api/snapshot-capital-market-largedeal"));
  // Results and ex-dates also exist at BSE: used when NSE's lists failed
  const backup = meetings && actions ? null : await safe("BSE backup news", () => bseNews(today, lastSession), errors);

  const prev = await getBrief().catch(() => null); // may hold today's news from the PC

  const idx = (name) => {
    const i = (indices || []).find((x) => (x.index || "").trim() === name);
    return i ? { name, last: Number(i.last), changePct: Number(i.percentChange), previousClose: Number(i.previousClose) } : null;
  };

  // Pre-open (09:00-09:08): only meaningful when stamped today
  const preRows = (preopen?.data || []).map((r) => r.metadata).filter(Boolean)
    .map((m) => ({ symbol: m.symbol, price: m.lastPrice, changePct: m.pChange }));
  const preStamp = nseDate(preopen?.timestamp)?.date || null;
  const preSorted = [...preRows].sort((a, b) => b.changePct - a.changePct);

  const brief = {
    builtAt: new Date().toISOString(),
    date: today,
    lastSession,
    global: global || [],
    india: [idx("NIFTY 50"), idx("NIFTY BANK"), idx("INDIA VIX")].filter(Boolean),
    preopen: {
      date: preStamp,
      isToday: preStamp === today,
      topGainers: preSorted.slice(0, 5),
      topLosers: preSorted.slice(-5).reverse(),
    },
    fiiDii: (Array.isArray(fiidii) ? fiidii : []).map((r) => ({
      category: r.category, date: nseDate(r.date)?.date || r.date,
      buyCr: Number(r.buyValue), sellCr: Number(r.sellValue), netCr: Number(r.netValue),
    })),
    ban: ban || (prev?.ban?.forDate >= today ? prev.ban : { forDate: null, symbols: [] }),
    ...keepLastGoodNews({
      meetings: meetings ? mapMeetings(meetings) : backup?.meetings || null,
      actions: actions ? mapActions(actions, today) : backup?.actions || null,
      announcements: announcements && mapAnnouncements(announcements, lastSession),
    }, prev, today, lastSession),
    deals: [
      ...(deals?.BULK_DEALS_DATA || []).map((d) => ({ type: "Bulk", ...d })),
      ...(deals?.BLOCK_DEALS_DATA || []).map((d) => ({ type: "Block", ...d })),
    ].map((d) => ({
      type: d.type, symbol: d.symbol, side: d.buySell, client: d.clientName,
      qty: Number(d.qty), price: Number(d.watp), valueCr: Math.round((Number(d.qty) * Number(d.watp)) / 1e5) / 100,
      date: nseDate(d.date)?.date || d.date,
    })),
    newsSource: meetings && actions ? "NSE" : backup ? "BSE" : prev?.newsSource || null,
    pcNewsAt: prev?.pcNewsAt || null,
    errors,
  };

  await setDoc("brief", brief); // MongoDB in production, local file in development
  return brief;
}

export async function getBrief() {
  return getDoc("brief");
}

// Latest brief, rebuilt if it is not from today.
export async function getTodaysBrief() {
  const b = await getBrief();
  if (b && b.date === istToday()) return b;
  try { return await buildBrief(); } catch (e) { console.error("Brief build failed:", e.message); return b; }
}

// ---- scan-time news check ---------------------------------------------------------
// Fresh copy of the event lists at the moment of a scan (4 quick fetches), so
// announcements made after the 09:10 brief are seen. Same URLs and same
// mapping as the brief, so the pick logic (results today / last session,
// ex-date today) reads exactly the same fields. If a list cannot be fetched,
// it comes from the latest saved brief (which covers the next 10 days, so a
// brief up to 4 days old still covers today). Does not overwrite the brief.
// Must run inside withBrowserJob (the scan already does).
export async function scanNews({ live = true } = {}) {
  const today = istToday();
  const lastSession = await previousSession(today);
  const errors = live ? [] : ["NSE blocked: news from the saved brief"];
  let saved = await getBrief().catch(() => null);
  if (!live && (newsAsOf(saved, "meetings") !== today || newsAsOf(saved, "actions") !== today)) {
    // the 09:10 brief has no lists from today: ask BSE now, for 10 s at most
    const b = await safe("BSE backup news", () => Promise.race([bseNews(today, lastSession), new Promise((_, no) => setTimeout(() => no(new Error("took over 10 s")), 10000))]), errors);
    if (b) saved = { ...(saved || {}), ...b, date: today, announcements: saved?.announcements || [], newsAsOf: { ...(saved?.newsAsOf || {}), meetings: today, actions: today }, newsSource: "BSE" };
  }
  // usable when the brief itself or any of its news lists (from the PC, e.g. the
  // evening before) is at most 4 days old; choose() below checks each list
  const fallback = [saved?.date, ...NEWS_LISTS.map((f) => newsAsOf(saved, f))].some((d) => d && d >= addDays(today, -4)) ? saved : null;

  const meetings = live ? await safe("board meetings", () => fetchNseJson(meetingsUrl(lastSession, today)), errors) : null;
  const actions = live ? await safe("corporate actions", () => fetchNseJson(ACTIONS_URL), errors) : null;
  const announcements = live ? await safe("announcements", () => fetchNseJson(announcementsUrl(lastSession, today)), errors) : null;
  const ban = live ? await safe("ban list", () => banList(), errors) : null;

  const choose = (fresh, map, field) =>
    fresh != null ? { v: map(fresh), live: true } : newsAsOf(fallback, field) >= addDays(today, -4) ? { v: fallback[field], live: false, from: newsAsOf(fallback, field) } : null;
  const m = choose(meetings, mapMeetings, "meetings");
  const a = choose(actions, (x) => mapActions(x, today), "actions");
  const n = choose(announcements, (x) => mapAnnouncements(x, lastSession), "announcements");
  const parts = [m, a, n];
  const source = parts.every((x) => x?.live) ? "live" : parts.some((x) => x?.live) ? "partial" : m ? "saved" : "none";

  return {
    date: today,
    lastSession,
    // null when there is neither a live list nor a saved brief: the pick then
    // runs without news factors, as it did when the brief was unavailable
    meetings: m ? m.v : null,
    actions: a ? a.v : [],
    announcements: n ? n.v : [],
    ban: ban || (fallback?.ban?.forDate === today ? fallback.ban : { forDate: null, symbols: [] }),
    deals: fallback?.date === today ? fallback.deals || [] : [],
    check: { at: new Date().toISOString(), source, savedBrief: m?.from || a?.from || null, from: live ? "NSE" : fallback?.newsSource || null, errors },
  };
}

// ---- risk flags -----------------------------------------------------------------
// level: "high" (event today / cannot trade normally), "medium" (event soon /
// fresh news), "info" (context). horizonDays: how far ahead to look.
export function flagsFor(symbol, brief, { horizonDays = 0 } = {}) {
  if (!brief || !symbol) return [];
  const today = brief.date, until = addDays(today, horizonDays);
  const flags = [];
  for (const m of brief.meetings || []) {
    if (m.symbol !== symbol || m.date < today || m.date > until) continue;
    const what = m.results ? "Results / board meeting" : "Board meeting";
    flags.push({ level: m.date === today ? "high" : "medium", text: m.date === today ? `${what} today` : `${what} on ${m.date}` });
  }
  for (const a of brief.actions || []) {
    if (a.symbol !== symbol || a.exDate > until) continue;
    flags.push({ level: a.exDate === today ? "high" : "medium", text: `Ex-date ${a.exDate === today ? "today" : a.exDate}: ${a.subject}` });
  }
  if ((brief.ban?.symbols || []).includes(symbol)) flags.push({ level: "high", text: "In F&O ban period" });
  const news = (brief.announcements || []).filter((a) => a.symbol === symbol);
  if (news.length) flags.push({ level: "medium", text: `${news.length} new announcement${news.length > 1 ? "s" : ""}: ${news[0].subject}`, link: news[0].link });
  const deals = (brief.deals || []).filter((d) => d.symbol === symbol);
  if (deals.length) flags.push({ level: "info", text: `${deals[0].type} deal: ${deals[0].side} ₹${deals[0].valueCr} Cr by ${deals[0].client}` });
  return flags;
}
