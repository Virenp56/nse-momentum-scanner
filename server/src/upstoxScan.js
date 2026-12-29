// src/upstoxScan.js
// Backup losers list when NSE blocks the server (403s on 2026-12-08, -11 and
// -15 from Render). Builds the F&O losers from Upstox 5-minute candles for
// every F&O stock, the same data and the same arithmetic as the backtests:
//   % change = close of the last candle before the scan / previous close
//   turnover  = traded quantity so far x VWAP, VWAP from typical prices
// Previous closes are fetched once a day (prefetchPrevCloses) and saved.

import { getDoc, setDoc } from "./db.js";
import { getIsinMap, upstoxFno, timedFetch } from "./nse.js";
import { pool, freshBars, toFiveMinute } from "./candles.js";
import { stockFeatures, newsEvents } from "./recommendations.js";
import { getBrief } from "./brief.js";
import { previousSession } from "./holidays.js";

const istDate = () => new Date(Date.now() + 19800000).toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const toMin = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };

const hhmm = (t) => `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
// Only stocks down about 2% or more can be in the 3-9.5% band a minute later:
// just those are asked again when their last minute is missing.
const nearBand = (prev) => (s, bars) => { const p = ((bars.at(-1).c - prev[s]) / prev[s]) * 100; return p <= -2 && p >= -12; };

// F&O stock list, refreshed daily: NSE's fo_mktlots.csv, or Upstox's share list
// when NSE refuses (as on Render), or the last saved copy.
export async function fnoUniverse() {
  const day = istDate();
  const saved = await getDoc("fnolist").catch(() => null);
  const clean = (list) => list.filter((s) => s && s.toUpperCase() !== "SYMBOL"); // older copies hold the header
  if (saved?.day === day && saved.symbols?.length) return clean(saved.symbols);
  try {
    const res = await timedFetch("https://nsearchives.nseindia.com/content/fo/fo_mktlots.csv", { headers: { "User-Agent": "Mozilla/5.0" } }, 15000);
    if (!res.ok) throw new Error(`fo_mktlots.csv HTTP ${res.status}`);
    const symbols = (await res.text()).split(/\r?\n/).slice(1)
      .map((l) => (l.split(",")[1] || "").trim())
      .filter((s) => s && s.toUpperCase() !== "SYMBOL" && !/NIFTY/.test(s));
    if (symbols.length < 100) throw new Error(`fo_mktlots.csv has only ${symbols.length} symbols`);
    await setDoc("fnolist", { day, symbols }).catch(() => {});
    return symbols;
  } catch (e) {
    const up = await upstoxFno().catch(() => []);
    if (up.length >= 100) {
      await setDoc("fnolist", { day, symbols: up }).catch(() => {});
      return up;
    }
    if (saved?.symbols?.length) return clean(saved.symbols);
    throw e;
  }
}

// Previous session's close for every F&O stock, from Upstox daily candles.
// all: ask for every missing stock (morning jobs). Without it (during a scan) a
// few missing ones are left alone, to save time.
export async function prefetchPrevCloses(date = istDate(), { deadline = Date.now() + 45000, all = false } = {}) {
  const key = `prevclose:${date}`;
  const saved = (await getDoc(key).catch(() => null))?.closes || {};
  const [symbols, isin] = await Promise.all([fnoUniverse(), getIsinMap()]);
  // only fetch what is missing (an earlier run may have been cut short)
  const missing = symbols.filter((s) => !saved[s] && isin.get(s));
  if (!missing.length || (!all && missing.length <= symbols.length * 0.03)) return saved;
  const from = addDays(date, -12), to = addDays(date, -1);
  const rows = await pool(missing, 6, async (s) => {
    const url = `https://api.upstox.com/v3/historical-candle/${encodeURIComponent(`NSE_EQ|${isin.get(s)}`)}/days/1/${to}/${from}`;
    const res = await timedFetch(url, { headers: { Accept: "application/json" } }, 10000);
    if (res.status === 429) throw Object.assign(new Error("429"), { retryAfterMs: Number(res.headers.get("retry-after")) * 1000 || 0 });
    if (!res.ok) return null;
    const c = ((await res.json())?.data?.candles || []).filter((x) => String(x[0]).slice(0, 10) < date)
      .sort((a, b) => (a[0] < b[0] ? 1 : -1))[0];
    return c ? [s, c[4], String(c[0]).slice(0, 10)] : null;
  }, { deadline });
  // A close older than everyone else's belongs to an old share ID (split) or a
  // stock that did not trade: treat it as missing rather than use a wrong price.
  const got = rows.filter(Boolean), days = {};
  for (const r of got) days[r[2]] = (days[r[2]] || 0) + 1;
  const latest = got.length >= 20 ? Object.keys(days).sort((a, b) => days[b] - days[a])[0] : addDays(date, -12);
  const closes = { ...saved, ...Object.fromEntries(got.filter((r) => r[2] >= latest).map((r) => [r[0], r[1]])) };
  await setDoc(key, { date, closes, at: new Date().toISOString() }).catch(() => {});
  return closes;
}

// ---- Watch list: fewer requests at 09:28 and 09:30 ------------------------------
// Upstox refuses an address that asks too much (2026-12-24: all ~219 stocks at
// 09:28 and again at 09:30; the answer came at 09:38). So every stock is asked
// once, early (firstPass, 09:16), at a slow pace; the
// 09:28 preview asks only stocks down WATCH.first % by then, and the 09:30 scan
// only those down WATCH.preview % at 09:28; stocks with results today or last
// session are always asked. backtest/watchlist_test.js, 986 days of 4 years: with
// prices to 09:17 the 09:28 pick is never different, with only the 09:15 candle
// on 4 days (first stocks of the pass); typically 59 stocks are asked at 09:28.
// Why so early: after a large group of requests Upstox blocks the server for
// about 10 minutes (24 Dec 2026: asked at 09:28, blocked to 09:38; 28 and 29 Dec:
// asked at 09:20, blocked to 09:30, so 09:28 got nothing). A pass that ends by
// 09:17:45 lets such a block end before 09:28. Ask Upstox nothing in between.
export const WATCH = { first: 0.25, preview: 1.5 };
const near = (p, limit) => p == null || p <= -limit;

export async function firstPass(date, uptoMin, deadline) {
  const [symbols, prev] = await Promise.all([fnoUniverse(), prefetchPrevCloses(date, { deadline, all: true })]);
  const { bars, stats } = await freshBars(symbols.filter((s) => prev[s]), date, uptoMin, { matters: () => false, limit: 4, gapMs: 400, deadline });
  const first = Object.fromEntries([...bars].map(([s, b]) => [s, Number((((b.at(-1).c - prev[s]) / prev[s]) * 100).toFixed(2))]));
  await setDoc("watch", { date, first, preview: null });
  return { loaded: bars.size, total: symbols.length, missing: symbols.filter((s) => !bars.has(s)), near: Object.values(first).filter((p) => p <= -WATCH.first).length, stats };
}
// The 09:28 % changes, for the 09:30 scan
export async function savePreviewMoves(date, features) {
  const w = await getDoc("watch");
  await setDoc("watch", { date, first: w?.date === date ? w.first : {}, preview: Object.fromEntries([...features].map(([s, f]) => [s, Number(f.pChange.toFixed(2))])) });
}
// Stocks worth asking now: all except those known not to be falling. One without
// a price so far is always asked, so an incomplete first pass only makes the
// list longer. Biggest fallers first, in case Upstox refuses and time runs out.
// null (= ask all) when there was no first pass and no preview today.
export async function watchList(date) {
  const w = await getDoc("watch").catch(() => null);
  if (w?.date !== date) return null;
  const symbols = await fnoUniverse();
  const brief = await getBrief().catch(() => null);
  const results = newsEvents(brief && { ...brief, date, lastSession: await previousSession(date) })?.results || new Set();
  const first = w.first || {}, preview = w.preview || {};
  if (!Object.keys(first).length && !Object.keys(preview).length) return null;
  const move = (s) => (results.has(s) ? -99 : preview[s] ?? first[s] ?? -0.75); // unknown: after the real fallers
  return symbols.filter((s) => results.has(s) || (near(first[s], WATCH.first) && near(preview[s], WATCH.preview)))
    .sort((a, b) => move(a) - move(b));
}

// Losers list at `time` on `date` from Upstox. only: the watch list, or null
// for every F&O stock. Returns
//   { losers: NSE-shaped { FOSec: { data } }, features: Map symbol -> features,
//     loaded, asked, total, stale, refused, ms }
export async function upstoxLosers(date, time, { only = null } = {}) {
  const t0 = Date.now();
  const [symbols, prev] = await Promise.all([fnoUniverse(), prefetchPrevCloses(date)]);
  const ask = (only || symbols).filter((s) => prev[s]);
  const { bars: all, stale, stats } = await freshBars(ask, date, toMin(time), { matters: nearBand(prev) });
  const rows = [...all].map(([s, one]) => {
    const bars = toFiveMinute(one);
    const ltp = one.at(-1).c;
    let pv = 0, vol = 0;
    for (const b of bars) { pv += ((b.h + b.l + b.c) / 3) * b.v; vol += b.v; }
    const vwap = vol ? pv / vol : ltp;
    const f = stockFeatures({
      symbol: s, ltp, pChange: ((ltp - prev[s]) / prev[s]) * 100, vwap, totalTradedQty: vol,
      candles5m: bars.map((b) => ({ open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v })),
    });
    f.recent10mCr = one.slice(-10).reduce((a, b) => a + b.v * b.c, 0) / 1e7;
    f.priceFrom = `1m candles to ${hhmm(one.at(-1).t + 1)}`;
    return f;
  });
  const feats = rows.filter(Boolean);
  const features = new Map(feats.map((f) => [f.symbol, f]));
  const losers = feats.filter((f) => f.pChange < 0).sort((a, b) => a.pChange - b.pChange)
    .map((f) => ({ symbol: f.symbol, pChange: Number(f.pChange.toFixed(2)), lastPrice: f.ltp, totalTradedVolume: Math.round((f.turnoverCr * 1e7) / (f.vwap || f.ltp)) }));
  return { losers: { FOSec: { data: losers } }, features, missing: (only || symbols).filter((s) => !features.has(s)), loaded: feats.length, asked: ask.length, total: symbols.length, stale, stats, ms: Date.now() - t0 };
}

// Features from 1-MINUTE candles up to `uptoMin` (minutes since midnight IST)
// for the given symbols, as backtest/likely_1m_test.js ranks the 09:28
// preview: price = last 1-minute close, % change vs the previous close,
// traded value = volume so far x price. Waits a few seconds for the minute
// ending at uptoMin to be published. Returns { losers, features, loaded }.
export async function oneMinuteLosers(symbols, date, uptoMin) {
  const prev = await prefetchPrevCloses(date);
  const { bars: all, stale, stats } = await freshBars(symbols.filter((s) => prev[s]), date, uptoMin, { matters: nearBand(prev), maxWaitMs: 14000, pauseMs: 4000, deadline: Date.now() + 28000 }); // keep the preview before the 09:29 entry
  const rows = [...all].map(([s, bars]) => {
    const ltp = bars.at(-1).c;
    let pv = 0, vol = 0;
    for (const b of bars) { pv += ((b.h + b.l + b.c) / 3) * b.v; vol += b.v; }
    const f = stockFeatures({ symbol: s, ltp, pChange: ((ltp - prev[s]) / prev[s]) * 100, vwap: vol ? pv / vol : ltp, totalTradedQty: vol, candles5m: [] });
    f.turnoverCr = (vol * ltp) / 1e7; // as in the backtest
    f.recent10mCr = bars.slice(-10).reduce((a, b) => a + b.v * b.c, 0) / 1e7;
    f.priceAt = `${String(Math.floor((bars.at(-1).t + 1) / 60)).padStart(2, "0")}:${String((bars.at(-1).t + 1) % 60).padStart(2, "0")}`;
    f.priceFrom = "1m candle";
    return f;
  });
  const feats = rows.filter(Boolean);
  const features = new Map(feats.map((f) => [f.symbol, f]));
  const losers = feats.filter((f) => f.pChange < 0).sort((a, b) => a.pChange - b.pChange)
    .map((f) => ({ symbol: f.symbol, pChange: Number(f.pChange.toFixed(2)), lastPrice: f.ltp, totalTradedVolume: 0 }));
  return { losers: { FOSec: { data: losers } }, features, missing: symbols.filter((s) => !features.has(s)), loaded: feats.length, stale, stats };
}
