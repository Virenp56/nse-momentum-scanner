// server/backtest/lib.js
// Historical data loading + replay of the live strategy. The rules themselves
// come from src/recommendations.js (stockFeatures / checkRules / marketSide),
// so the backtest and the live server cannot drift apart.
//
// Data reconstruction (the live app keeps no scan history):
//   - F&O universe        : NSE fo_mktlots.csv (current list)
//   - Intraday bars       : Upstox public historical API, 5m candles (years)
//   - Previous close      : Upstox daily candles
//   - FOSec gainers list  : top 20 F&O stocks by % change at each scan time
//   - VWAP / day high-low : computed from 5m bars up to the scan time
//   - Delivery %          : NSE sec_bhavdata_full of the previous trading day
//   - NIFTY               : Nifty 50 5m bars (% change and above/below its open).
//                           Sector indices are not replayed -> sector RS falls
//                           back to NIFTY, as the live code does when missing.

import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import {
  stockFeatures,
  checkRules,
  marketSide,
  rankKey,
} from "../src/recommendations.js";
import { SCAN_TIMES, EXCLUDE_EARLIER_PICKS } from "../src/strategyConfig.js";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
// Downloaded market data (about 1 GB, not in git). Override with the
// NSE_BACKTEST_CACHE environment variable to keep it somewhere else.
export const CACHE_DIR =
  process.env.NSE_BACKTEST_CACHE ||
  path.join(path.dirname(fileURLToPath(import.meta.url)), "cache");
export const COST_PCT = 0.1; // round-trip brokerage + STT + charges (approx)

export const toMin = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
export const fmtMin = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

// ---------------------------------------------------------------- fetching --
const cacheFile = (key) => path.join(CACHE_DIR, key.replace(/[^a-z0-9._-]/gi, "_"));
async function readCache(key) {
  try { return JSON.parse(await fs.readFile(cacheFile(key), "utf-8")); } catch { return null; }
}
async function writeCache(key, data) {
  await fs.mkdir(CACHE_DIR, { recursive: true });
  await fs.writeFile(cacheFile(key), JSON.stringify(data));
}

export async function cached(key, fetcher) {
  await fs.mkdir(CACHE_DIR, { recursive: true });
  const file = path.join(CACHE_DIR, key.replace(/[^a-z0-9._-]/gi, "_"));
  try { return JSON.parse(await fs.readFile(file, "utf-8")); } catch {}
  const data = await fetcher();
  await fs.writeFile(file, JSON.stringify(data));
  return data;
}

async function getText(url) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, { headers: { "User-Agent": UA } });
    if (res.ok) return res.text();
    if (res.status === 404) return null;
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
  }
  return null;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: limit }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

export async function fnoSymbols() {
  const csv = await cached("fo_mktlots.csv.json", () => getText("https://nsearchives.nseindia.com/content/fo/fo_mktlots.csv"));
  return csv.split(/\r?\n/).slice(1)
    .map((l) => (l.split(",")[1] || "").trim())
    .filter((s) => s && s !== "SYMBOL" && !/NIFTY/.test(s));
}

// Upstox public historical-candle API (no login needed). 5m candles are served
// in chunks of up to one month; history goes back several years.
// Polite client: at most ~4 requests/second overall, long backoff on 429.
let nextSlot = 0;
async function throttle(minGapMs = 250) {
  const now = Date.now();
  const wait = Math.max(0, nextSlot - now);
  nextSlot = Math.max(now, nextSlot) + minGapMs;
  if (wait) await new Promise((r) => setTimeout(r, wait));
}

export async function upstoxJson(url) {
  let lastStatus = 0;
  for (let attempt = 0; attempt < 8; attempt++) {
    await throttle();
    const res = await fetch(url, { headers: { Accept: "application/json", "User-Agent": UA } }).catch(() => null);
    if (res?.ok) return res.json();
    lastStatus = res?.status || 0;
    if (lastStatus === 400 || lastStatus === 404) return null;
    const retryAfter = Number(res?.headers.get("retry-after")) || 0;
    await new Promise((r) => setTimeout(r, Math.max(retryAfter * 1000, 3000 * (attempt + 1))));
  }
  throw new Error(`Upstox request failed (HTTP ${lastStatus}): ${url}`);
}

const ymd = (d) => d.toISOString().slice(0, 10);

// Calendar months overlapping [start, end] as [firstDay, lastDay, "YYYY-MM"].
// Cache keys use the calendar month, so a new date never invalidates past data.
export function calendarMonths(start, end) {
  const out = [];
  let y = start.getUTCFullYear(), m = start.getUTCMonth();
  while (Date.UTC(y, m, 1) <= end.getTime()) {
    const first = new Date(Date.UTC(y, m, 1)), last = new Date(Date.UTC(y, m + 1, 0));
    out.push([ymd(first), ymd(last), ymd(first).slice(0, 7)]);
    if (++m === 12) { m = 0; y++; }
  }
  return out;
}

// Returns { bars: Map<date, [{t,o,h,l,c,v}]>, daily: Map<date, close> }
async function upstoxSeries(name, instrumentKey, start, end) {
  const key = encodeURIComponent(instrumentKey);
  const bars = new Map();
  const daily = new Map();
  const parse = (candles, fn) => {
    for (const [ts, o, h, l, c, v] of candles || []) {
      const date = ts.slice(0, 10);
      const t = Number(ts.slice(11, 13)) * 60 + Number(ts.slice(14, 16));
      fn(date, { t, o, h, l, c, v: v || 0 });
    }
  };

    // A rejected chunk (HTTP 400, e.g. just over Upstox's 1-month limit) is
  // split in half and retried. Failures are never cached.
  const fetchChunk = async (from, to, baseKey) => {
    // Recent periods can still change: cache them only for today
    // (same-day reruns are free); past periods are cached for good.
    const recent = to >= ymd(new Date(Date.now() - 3 * 86400000));
    const cacheKey = recent ? `${baseKey}_asof_${ymd(new Date(Date.now() + 19800000))}` : baseKey;
    const hit = await readCache(cacheKey);
    if (hit) return hit.data?.candles || [];
    const json = await upstoxJson(`https://api.upstox.com/v3/historical-candle/${key}/minutes/5/${to}/${from}`);
    if (json) {
      await writeCache(cacheKey, json);
      return json.data?.candles || [];
    }
    if (from >= to) return [];
    const a = new Date(from), b = new Date(to);
    const midDate = new Date((a.getTime() + b.getTime()) / 2);
    const mid = ymd(midDate);
    const next = new Date(midDate); next.setUTCDate(next.getUTCDate() + 1);
    return [
      ...(await fetchChunk(from, mid, `ux5m_${name}_${from}_${mid}`)),
      ...(await fetchChunk(ymd(next), to, `ux5m_${name}_${ymd(next)}_${to}`)),
    ];
  };

  const today = ymd(new Date(Date.now() + 19800000));
  const lo = ymd(start), hi = ymd(end);
  for (const [first, last, month] of calendarMonths(start, end)) {
    // whole calendar month (cached once it is in the past), then trim to [start, end]
    const candles = await fetchChunk(first, last < today ? last : today, `ux5m_${name}_${month}`);
    parse(candles, (d, b) => {
      if (d < lo || d > hi || b.t < 555 || b.t >= 930) return;
      if (!bars.has(d)) bars.set(d, []);
      bars.get(d).push(b);
    });
  }
  for (const list of bars.values()) list.sort((a, b) => a.t - b.t);

  const dStart = new Date(start);
  dStart.setUTCDate(dStart.getUTCDate() - 10); // need the close before day 1
  // Daily closes by calendar year: past years cached for good, the current
  // year cached only for today.
  for (let y = dStart.getUTCFullYear(); y <= end.getUTCFullYear(); y++) {
    const yFrom = `${y}-01-01`, yTo = `${y}-12-31` < today ? `${y}-12-31` : today;
    const past = yTo < ymd(new Date(Date.now() - 3 * 86400000));
    const dj = await cached(past ? `uxdy_${name}_${y}` : `uxdy_${name}_${y}_${today}`, () =>
      upstoxJson(`https://api.upstox.com/v3/historical-candle/${key}/days/1/${yTo}/${yFrom}`));
    parse(dj?.data?.candles, (d, b) => daily.set(d, b.c));
  }
  // Daily candles can lag by a day: fall back to the intraday last close.
  for (const [d, list] of bars) if (!daily.has(d) && list.length) daily.set(d, list.at(-1).c);
  return { bars, daily };
}

export async function isinMap() {
  const csv = await cached("EQUITY_L.csv.json", () => getText("https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv"));
  const map = new Map();
  for (const l of csv.split(/\r?\n/).slice(1)) {
    const c = l.split(",");
    if (c[0] && c[6]) map.set(c[0].trim(), c[6].trim());
  }
  return map;
}

// Parsed delivery % per symbol for one trading day (cached as parsed JSON)
async function deliveryFor(date) {
  if (!date) return new Map();
  const [y, m, d] = date.split("-");
  const obj = await cached(`deliv_${date}`, async () => {
    const csv = await getText(`https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_${d}${m}${y}.csv`);
    const out = {};
    if (!csv) return out;
    const lines = csv.split(/\r?\n/);
    const head = lines[0].split(",").map((s) => s.trim());
    const iS = head.indexOf("SYMBOL"), iSer = head.indexOf("SERIES"), iD = head.indexOf("DELIV_PER");
    for (const l of lines.slice(1)) {
      const c = l.split(",").map((s) => s.trim());
      if (c[iSer] === "EQ") out[c[iS]] = parseFloat(c[iD]) || 0;
    }
    return out;
  });
  return new Map(Object.entries(obj));
}

// Loads `days` calendar days of history ending on `endDate` (default today).
// withDelivery: also fetch NSE delivery % files (only ideas.js uses them).
// Remove same-day snapshots of recent periods left from earlier days.
let staleCleaned = false;
async function removeStaleSnapshots() {
  if (staleCleaned) return;
  staleCleaned = true;
  const today = ymd(new Date(Date.now() + 19800000));
  const names = await fs.readdir(CACHE_DIR).catch(() => []);
  for (const f of names) {
    const m = f.match(/_asof_(\d{4}-\d{2}-\d{2})$/);
    if (m && m[1] !== today) await fs.unlink(path.join(CACHE_DIR, f)).catch(() => {});
  }
}

export async function loadData(days, { endDate, withDelivery = true } = {}) {
  await removeStaleSnapshots();
  const end = new Date(endDate || ymd(new Date(Date.now() + 19800000)));
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - days);
  const symbols = await fnoSymbols();
  const isins = await isinMap();
  process.stdout.write(`F&O universe: ${symbols.length} stocks. Loading ${ymd(start)}..${ymd(end)} 5m candles from Upstox...\n`);

  const data = new Map();
  let done = 0, failed = 0;
  const jobs = [...symbols.map((s) => [s, isins.get(s) && `NSE_EQ|${isins.get(s)}`]), ["NIFTY", "NSE_INDEX|Nifty 50"]];
  await mapLimit(jobs, 2, async ([s, k]) => {
    if (!k) { failed++; return; }
    try {
      data.set(s, await upstoxSeries(s, k, start, end));
    } catch (e) {
      failed++;
      process.stdout.write(`  ! ${s}: ${e.message.split(": http")[0]}\n`);
    }
    if (++done % 20 === 0) process.stdout.write(`  ${done}/${jobs.length}\n`);
  });
  const nifty = data.get("NIFTY");
  data.delete("NIFTY");
  if (!nifty?.bars.size) throw new Error("No NIFTY data");
  const usable = symbols.filter((s) => data.get(s)?.bars.size);
  const tradingDays = [...nifty.bars.keys()].sort()
    .filter((d) => (nifty.bars.get(d) || []).length >= 60); // full sessions only
  process.stdout.write(`Usable: ${usable.length} stocks (${failed} missing). ${tradingDays.length} trading days.\n`);

  // Prefetch delivery files (previous trading day of each session)
  const allDaily = [...nifty.daily.keys()].sort();
  const prevDays = [...new Set(tradingDays.map((d) => allDaily.filter((x) => x < d).at(-1)))];
  const delivery = new Map();
  if (withDelivery) await mapLimit(prevDays, 3, async (d) => delivery.set(d, await deliveryFor(d)));
  return { data, nifty, usable, tradingDays, delivery };
}

// ------------------------------------------------------------ replay -------
// For each trading day and scan time, rebuild what the live server sees:
// NIFTY % change, the F&O top-20 gainers / losers list, and for each
// candidate the same stockFeatures() the live engine computes. Rules are
// applied later (runStrategy) so different configs can reuse one replay.
const LIST_SIZE = 20; // NSE gainers/losers lists show ~20 F&O stocks

export async function replay({ data, nifty, usable, tradingDays }) {
  const allDaily = [...nifty.daily.keys()].sort();
  const prevDay = (d) => allDaily.filter((x) => x < d).at(-1);
  const days = [];

  for (const date of tradingDays) {
    const pd = prevDay(date);
    const niftyPrev = nifty.daily.get(pd);
    const niftyBars = nifty.bars.get(date) || [];
    const slots = [];

    for (const time of SCAN_TIMES) {
      const scanMin = toMin(time);
      const nClosed = niftyBars.filter((b) => b.t + 5 <= scanMin);
      const nLast = nClosed.at(-1)?.c;
      const niftyPChange = nLast && niftyPrev ? ((nLast - niftyPrev) / niftyPrev) * 100 : 0;

      const rows = [];
      for (const s of usable) {
        const bars = data.get(s).bars.get(date);
        const prev = data.get(s).daily.get(pd);
        if (!bars || !prev) continue;
        const closed = bars.filter((b) => b.t + 5 <= scanMin);
        if (!closed.length) continue;
        const ltp = closed.at(-1).c;
        rows.push({ symbol: s, ltp, pChange: ((ltp - prev) / prev) * 100, closed, bars });
      }
      const featuresOf = (r) => {
        let pv = 0, vol = 0;
        for (const b of r.closed) { pv += ((b.h + b.l + b.c) / 3) * b.v; vol += b.v; }
        return {
          ...stockFeatures({
            symbol: r.symbol, ltp: r.ltp, pChange: r.pChange,
            vwap: vol > 0 ? pv / vol : 0, totalTradedQty: vol,
            candles5m: r.closed.map((b) => ({ open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v })),
          }),
          bars: r.bars,
        };
      };
      const byChange = [...rows].sort((a, b) => b.pChange - a.pChange);
      slots.push({
        time, scanMin, niftyPChange,
        gainers: byChange.filter((r) => r.pChange > 0).slice(0, LIST_SIZE).map(featuresOf),
        losers: byChange.filter((r) => r.pChange < 0).reverse().slice(0, LIST_SIZE).map(featuresOf),
      });
    }
    days.push({ date, slots });
  }
  return days;
}

// ---------------------------------------------------------- simulation -----
// side +1 long / -1 short. Stop checked before target inside a bar
// (conservative). Unfilled trades are squared off at cfg.squareOff.
export function simulate(entry, side, slPct, targetPct, bars, scanMin, cfg) {
  const squareOff = toMin(cfg.squareOff || "15:15");
  const target = targetPct > 0 ? entry * (1 + (side * targetPct) / 100) : null; // null = no target
  const stop = entry * (1 - (side * slPct) / 100);
  const future = bars.filter((b) => b.t >= scanMin && b.t < squareOff);
  for (const b of future) {
    if (side > 0 ? b.l <= stop : b.h >= stop) return { outcome: "SL", exit: stop, exitMin: b.t };
    if (target !== null && (side > 0 ? b.h >= target : b.l <= target)) return { outcome: "TARGET", exit: target, exitMin: b.t };
  }
  const last = future.at(-1);
  return { outcome: "EOD", exit: last ? last.c : entry, exitMin: last ? last.t + 5 : scanMin };
}

// Mirrors buildRecommendations(): side from NIFTY, ranked candidates from the
// gainers/losers list, first maxCandidates checked, best passing one traded.
export function runStrategy(days, cfg, { collectRejections = false, costPct = COST_PCT } = {}) {
  const trades = [];
  const rejections = {};
  for (const { date, slots } of days) {
    const picked = new Set();
    for (const { time, scanMin, niftyPChange, gainers, losers } of slots) {
      const side = marketSide(niftyPChange, cfg);
      if (side === 0) {
        if (collectRejections) rejections["NIFTY flat"] = (rejections["NIFTY flat"] || 0) + 1;
        continue;
      }
      const ranked = (side > 0 ? gainers : losers)
        .filter((f) => !(EXCLUDE_EARLIER_PICKS && picked.has(f.symbol)))
        .filter((f) => side * f.pChange >= cfg.minMovePct && side * f.pChange <= cfg.maxMovePct)
        .sort((a, b) => rankKey(b, side) - rankKey(a, side))
        .slice(0, cfg.maxCandidates);
      let best = null;
      for (const f of ranked) {
        const why = checkRules(f, side, cfg);
        if (why) {
          if (collectRejections) rejections[why] = (rejections[why] || 0) + 1;
          continue;
        }
        best = f;
        break; // ranked order: first passing = best
      }
      if (!best) continue;
      picked.add(best.symbol);
      const res = simulate(best.ltp, side, cfg.slPct, cfg.targetPct, best.bars, scanMin, cfg);
      const grossPct = side * ((res.exit - best.ltp) / best.ltp) * 100;
      trades.push({
        date, time, symbol: best.symbol, side: side > 0 ? "LONG" : "SHORT",
        niftyPChange: +niftyPChange.toFixed(2), pChangeAtEntry: +best.pChange.toFixed(2),
        entry: +best.ltp.toFixed(2), outcome: res.outcome, exit: +res.exit.toFixed(2), exitTime: fmtMin(res.exitMin),
        grossPct: +grossPct.toFixed(3), netPct: +(grossPct - costPct).toFixed(3),
      });
    }
  }
  return { trades, rejections };
}

export function summarize(trades) {
  const n = trades.length;
  const count = (o) => trades.filter((t) => t.outcome === o).length;
  const net = trades.reduce((a, t) => a + t.netPct, 0);
  const winners = trades.filter((t) => t.netPct > 0);
  const grossWin = winners.reduce((a, t) => a + t.netPct, 0);
  const grossLoss = -trades.filter((t) => t.netPct < 0).reduce((a, t) => a + t.netPct, 0);
  let cum = 0, peak = 0, maxDd = 0;
  for (const t of trades) { cum += t.netPct; peak = Math.max(peak, cum); maxDd = Math.max(maxDd, peak - cum); }
  return {
    trades: n, target: count("TARGET"), stopLoss: count("SL"), eod: count("EOD"),
    winRate: n ? +((winners.length / n) * 100).toFixed(1) : 0,
    avgNetPct: n ? +(net / n).toFixed(3) : 0,
    totalNetPct: +net.toFixed(2),
    profitFactor: grossLoss ? +(grossWin / grossLoss).toFixed(2) : (grossWin > 0 ? 99 : 0),
    maxDrawdownPct: +maxDd.toFixed(2),
  };
}

// Daily-history chunks for the swing scripts: 2008-2016, 2017..last year and
// the current year. Only the current-year key contains today's date, so a new
// day re-fetches one small chunk instead of ten years.
export function dailyParts(today = ymd(new Date(Date.now() + 19800000))) {
  const y = Number(today.slice(0, 4));
  return [
    ["2008-01-01", "2016-12-31", "2008-01-01"],
    ["2017-01-01", `${y - 1}-12-31`, `2017-01-01_${y - 1}-12-31`],
    [`${y}-01-01`, today, `${y}_${today}`],
  ];
}
