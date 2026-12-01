// server/backtest/newsdata.js
// Historical NSE news / event data for backtesting news factors:
//   - corporate announcements, per calendar day (filings happen on weekends too)
//   - board meetings (results dates), per month
//   - corporate actions (ex-dates), per month
//   - F&O ban list, per trading day (NSE archives)
// Everything is cached in the backtest cache (past periods for good).
//
// Download:  node backtest/newsdata.js [from=2022-11-20] [to=today]

import { pathToFileURL } from "url";
import { cached } from "./lib.js";
import { getSharedContext } from "../src/nse.js";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
const MON = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
const ymd = (d) => d.toISOString().slice(0, 10);
const ddmmyyyy = (iso) => iso.split("-").reverse().join("-");
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
const today = () => ymd(new Date(Date.now() + 19800000));
const isPast = (iso) => iso < addDays(today(), -3);
function nseDate(s) {
  const m = String(s || "").match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})(?:\s+(\d{2}:\d{2}))?/);
  if (!m || MON[m[2]] === undefined) return null;
  return { date: `${m[3]}-${String(MON[m[2]] + 1).padStart(2, "0")}-${m[1].padStart(2, "0")}`, time: m[4] || null };
}

// ---- NSE session with re-warm on 401/403 --------------------------------------
let warmed = false, lastCall = 0;
async function warm(ctx) {
  const p = await ctx.newPage();
  try { await p.goto("https://www.nseindia.com", { waitUntil: "domcontentloaded", timeout: 30000 }); await p.waitForTimeout(2500); }
  finally { await p.close().catch(() => {}); }
  warmed = true;
}
async function nse(url) {
  const ctx = await getSharedContext();
  for (let attempt = 0; attempt < 5; attempt++) {
    if (!warmed) await warm(ctx);
    const wait = Math.max(0, lastCall + 700 - Date.now());
    if (wait) await new Promise((r) => setTimeout(r, wait));
    lastCall = Date.now();
    const r = await ctx.request.get(url, { headers: { Referer: "https://www.nseindia.com/", "X-Requested-With": "XMLHttpRequest" }, timeout: 30000 }).catch(() => null);
    if (r?.ok()) {
      const t = await r.text();
      if (!t.trim()) return [];
      try { return JSON.parse(t); } catch { return []; }
    }
    if (r && (r.status() === 401 || r.status() === 403)) warmed = false;
    await new Promise((res) => setTimeout(res, 3000 * (attempt + 1)));
  }
  throw new Error(`NSE request failed: ${url}`);
}

// ---- per-period fetchers (cached) --------------------------------------------------
// past periods cached for good; recent ones only "as of today"
const key = (base, last) => (isPast(last) ? base : `${base}_asof_${today()}`);

const monthRange = (ym) => {
  const [y, m] = ym.split("-").map(Number);
  return [`${ym}-01`, ymd(new Date(Date.UTC(y, m, 0)))];
};

// One request per calendar month (a single day is just as slow as a month).
const annMonths = new Map();
export async function announcementsIn(ym) {
  if (annMonths.has(ym)) return annMonths.get(ym);
  const [a, b] = monthRange(ym);
  const rows = await cached(key(`nseam_${ym}`, b), async () => {
    const raw = await nse(`https://www.nseindia.com/api/corporate-announcements?index=equities&from_date=${ddmmyyyy(a)}&to_date=${ddmmyyyy(b)}`);
    return (Array.isArray(raw) ? raw : []).map((x) => {
      const w = nseDate(x.an_dt);
      return { s: x.symbol, d: w?.date, t: w?.time, subj: x.desc || "", txt: (x.attchmntText || "").slice(0, 160) };
    }).filter((x) => x.s && x.d);
  });
  annMonths.set(ym, rows);
  return rows;
}

export async function announcementsOn(day) {
  return (await announcementsIn(day.slice(0, 7))).filter((a) => a.d === day);
}

export async function boardMeetingsIn(ym) {
  const [a, b] = monthRange(ym);
  return cached(key(`nseb_${ym}`, b), async () => {
    const rows = await nse(`https://www.nseindia.com/api/corporate-board-meetings?index=equities&from_date=${ddmmyyyy(a)}&to_date=${ddmmyyyy(b)}`);
    return (Array.isArray(rows) ? rows : []).map((m) => ({
      s: m.bm_symbol, d: nseDate(m.bm_date)?.date, purpose: m.bm_purpose || "",
      results: /financial results|results/i.test(`${m.bm_purpose} ${m.bm_desc}`),
    })).filter((m) => m.s && m.d);
  });
}

export async function corporateActionsIn(ym) {
  const [a, b] = monthRange(ym);
  return cached(key(`nsec_${ym}`, b), async () => {
    const rows = await nse(`https://www.nseindia.com/api/corporates-corporateActions?index=equities&from_date=${ddmmyyyy(a)}&to_date=${ddmmyyyy(b)}`);
    return (Array.isArray(rows) ? rows : []).map((c) => ({ s: c.symbol, d: nseDate(c.exDate)?.date, subj: c.subject || "" }))
      .filter((c) => c.s && c.d);
  });
}

export async function banListOn(day) {
  return cached(key(`ban_${day}`, day), async () => {
    const res = await fetch(`https://nsearchives.nseindia.com/archives/fo/sec_ban/fo_secban_${ddmmyyyy(day).replace(/-/g, "")}.csv`, { headers: { "User-Agent": UA } }).catch(() => null);
    if (!res || res.status === 404) return [];
    if (!res.ok) throw new Error(`ban list ${day} HTTP ${res.status}`);
    return (await res.text()).split(/\r?\n/).slice(1).map((l) => l.split(",")[1]?.trim()).filter(Boolean);
  });
}

// ---- loader for backtests (cache only unless allowed to download) -------------
// Returns lookups keyed by trading day for the 09:30 decision.
export async function loadNewsHistory(tradingDays) {
  const ann = new Map(); // day -> [{s,d,t,subj,txt}]
  const months = new Set();
  const first = addDays(tradingDays[0], -5), last = tradingDays.at(-1);
  for (let d = first; d <= last; d = addDays(d, 1)) {
    ann.set(d, await announcementsOn(d));
    months.add(d.slice(0, 7));
  }
  const meetings = [], actions = [];
  for (const ym of months) {
    meetings.push(...(await boardMeetingsIn(ym)));
    actions.push(...(await corporateActionsIn(ym)));
  }
  const ban = new Map();
  for (const d of tradingDays) ban.set(d, new Set(await banListOn(d)));
  return { ann, meetings, actions, ban };
}

// ---- CLI downloader -----------------------------------------------------------------
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const from = process.argv[2] || "2022-11-20";
  const to = process.argv[3] || today();
  const months = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (!months.includes(d.slice(0, 7))) months.push(d.slice(0, 7));
  let rows = 0;
  for (const ym of months) {
    rows += (await announcementsIn(ym)).length;
    await boardMeetingsIn(ym);
    await corporateActionsIn(ym);
    console.log(`  ${ym}: ${rows} announcements so far`);
  }
  // ban lists: plain archive files, fetched a few at a time
  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (![0, 6].includes(new Date(d + "T00:00:00Z").getUTCDay())) days.push(d);
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => { while (next < days.length) await banListOn(days[next++]); }));
  console.log(`Done: ${months.length} months, ${rows} announcements, ${days.length} ban lists.`);
  process.exit(0);
}
