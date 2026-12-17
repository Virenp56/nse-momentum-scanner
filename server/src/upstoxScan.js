// src/upstoxScan.js
// Backup losers list when NSE blocks the server (403s on 2026-12-08, -11 and
// -15 from Render). Builds the F&O losers from Upstox 5-minute candles for
// every F&O stock, the same data and the same arithmetic as the backtests:
//   % change = close of the last candle before the scan / previous close
//   turnover  = traded quantity so far x VWAP, VWAP from typical prices
// Previous closes are fetched once a day (prefetchPrevCloses) and saved.

import { getDoc, setDoc } from "./db.js";
import { fetch5mForDate, fetch1mForDate, getIsinMap, timedFetch } from "./nse.js";
import { stockFeatures } from "./recommendations.js";

const istDate = () => new Date(Date.now() + 19800000).toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const toMin = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Run fn over items, `limit` at a time; a failed item gives null.
async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      // Upstox limits requests per time window (429): back off 2, 4, 8, 15 s
      const waits = [2000, 4000, 8000, 15000];
      for (let attempt = 0; attempt <= waits.length; attempt++) {
        try { out[i] = await fn(items[i]); break; } catch (e) {
          out[i] = null;
          if (attempt === waits.length || !/429|timed out|aborted|fetch failed/i.test(e.message)) break;
          await sleep(waits[attempt]);
        }
      }
    }
  }));
  return out;
}

// F&O stock list (NSE fo_mktlots.csv), refreshed daily, last copy kept.
export async function fnoUniverse() {
  const day = istDate();
  const saved = await getDoc("fnolist").catch(() => null);
  if (saved?.day === day && saved.symbols?.length) return saved.symbols;
  try {
    const res = await timedFetch("https://nsearchives.nseindia.com/content/fo/fo_mktlots.csv", { headers: { "User-Agent": "Mozilla/5.0" } }, 15000);
    if (!res.ok) throw new Error(`fo_mktlots.csv HTTP ${res.status}`);
    const symbols = (await res.text()).split(/\r?\n/).slice(1)
      .map((l) => (l.split(",")[1] || "").trim())
      .filter((s) => s && s !== "SYMBOL" && !/NIFTY/.test(s));
    if (symbols.length < 100) throw new Error(`fo_mktlots.csv has only ${symbols.length} symbols`);
    await setDoc("fnolist", { day, symbols }).catch(() => {});
    return symbols;
  } catch (e) {
    if (saved?.symbols?.length) return saved.symbols;
    throw e;
  }
}

// Previous session's close for every F&O stock, from Upstox daily candles.
export async function prefetchPrevCloses(date = istDate()) {
  const key = `prevclose:${date}`;
  const saved = (await getDoc(key).catch(() => null))?.closes || {};
  const [symbols, isin] = await Promise.all([fnoUniverse(), getIsinMap()]);
  // only fetch what is missing (an earlier run may have been cut short)
  const missing = symbols.filter((s) => !saved[s] && isin.get(s));
  if (missing.length <= symbols.length * 0.03) return saved;
  const from = addDays(date, -12), to = addDays(date, -1);
  const rows = await pool(missing, 6, async (s) => {
    const url = `https://api.upstox.com/v3/historical-candle/${encodeURIComponent(`NSE_EQ|${isin.get(s)}`)}/days/1/${to}/${from}`;
    const res = await timedFetch(url, { headers: { Accept: "application/json" } }, 10000);
    if (res.status === 429) throw new Error("429");
    if (!res.ok) return null;
    const c = ((await res.json())?.data?.candles || []).filter((x) => String(x[0]).slice(0, 10) < date)
      .sort((a, b) => (a[0] < b[0] ? 1 : -1))[0];
    return c ? [s, c[4]] : null;
  });
  const closes = { ...saved, ...Object.fromEntries(rows.filter(Boolean)) };
  await setDoc(key, { date, closes, at: new Date().toISOString() }).catch(() => {});
  return closes;
}

// Losers list at `time` on `date` from Upstox. Returns
//   { losers: NSE-shaped { FOSec: { data } }, features: Map symbol -> features,
//     loaded, total, ms }
export async function upstoxLosers(date, time) {
  const t0 = Date.now();
  const scan = toMin(time);
  const [symbols, prev] = await Promise.all([fnoUniverse(), prefetchPrevCloses(date)]);
  const live = date === istDate();
  const loadOne = async (s) => {
    let bars = [];
    for (let i = 0; i < 3; i++) {
      bars = (await fetch5mForDate(s, date)).filter((b) => b.t + 5 <= scan);
      // the candle ending at the scan time is published a few seconds late
      if (!live || bars.at(-1)?.t >= scan - 5) break;
      await sleep(4000);
    }
    if (!bars.length) return null;
    const ltp = bars.at(-1).c;
    let pv = 0, vol = 0;
    for (const b of bars) { pv += ((b.h + b.l + b.c) / 3) * b.v; vol += b.v; }
    const vwap = vol ? pv / vol : ltp;
    const pChange = ((ltp - prev[s]) / prev[s]) * 100;
    const f = stockFeatures({
      symbol: s, ltp, pChange, vwap, totalTradedQty: vol,
      candles5m: bars.map((b) => ({ open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v })),
    });
    const last2 = bars.slice(-2);
    f.recent10mCr = last2.reduce((a, b) => a + b.v * b.c, 0) / 1e7;
    f.lastCandle = `${String(Math.floor(bars.at(-1).t / 60)).padStart(2, "0")}:${String(bars.at(-1).t % 60).padStart(2, "0")}`;
    return f;
  };
  const rows = await pool(symbols.filter((s) => prev[s]), 8, loadOne);
  // second pass for stocks that failed (rate limit), after a short pause
  const failed = symbols.filter((s, i) => prev[s] && !rows.find((r) => r?.symbol === s));
  if (failed.length && failed.length < symbols.length) {
    await sleep(3000);
    rows.push(...(await pool(failed, 4, loadOne)));
  }
  const feats = rows.filter(Boolean);
  const features = new Map(feats.map((f) => [f.symbol, f]));
  const losers = feats.filter((f) => f.pChange < 0).sort((a, b) => a.pChange - b.pChange)
    .map((f) => ({ symbol: f.symbol, pChange: Number(f.pChange.toFixed(2)), lastPrice: f.ltp, totalTradedVolume: Math.round((f.turnoverCr * 1e7) / (f.vwap || f.ltp)) }));
  return { losers: { FOSec: { data: losers } }, features, loaded: feats.length, total: symbols.length, ms: Date.now() - t0 };
}

// Features from 1-MINUTE candles up to `uptoMin` (minutes since midnight IST)
// for the given symbols, as backtest/likely_1m_test.js ranks the 09:28
// preview: price = last 1-minute close, % change vs the previous close,
// traded value = volume so far x price. Waits a few seconds for the minute
// ending at uptoMin to be published. Returns { losers, features, loaded }.
export async function oneMinuteLosers(symbols, date, uptoMin) {
  const prev = await prefetchPrevCloses(date);
  const live = date === istDate();
  const rows = await pool(symbols.filter((s) => prev[s]), 8, async (s) => {
    let bars = [];
    for (let i = 0; i < 3; i++) {
      bars = (await fetch1mForDate(s, date)).filter((b) => b.t + 1 <= uptoMin);
      // wait for the minute ending at uptoMin only during market hours
      if (!live || uptoMin > 15 * 60 + 30 || bars.at(-1)?.t >= uptoMin - 1) break;
      await sleep(3000);
    }
    if (!bars.length) return null;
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
  return { losers: { FOSec: { data: losers } }, features, loaded: feats.length };
}
