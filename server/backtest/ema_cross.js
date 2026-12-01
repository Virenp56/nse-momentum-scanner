// server/backtest/ema_cross.js
// Tests the "9/21 EMA crossover on NIFTY" intraday rules on NIFTY spot
// 5-minute candles from the local cache (no network).
//
// Rules (as specified in the 9/21 EMA crossover document):
//   - 9 EMA vs 21 EMA on CLOSED bars of 5m / 15m / 30m (aligned to 09:15)
//   - EMAs run continuously across days (like a normal chart)
//   - a cross = sign change of (EMA9 - EMA21); equality is not a cross
//   - bullish cross -> long (buy CE), bearish -> short (buy PE)
//   - fill at the OPEN of the first 5m bar after the signal bar closes
//   - new entries only if the signal bar closes inside [start, cutoff]
//   - exit on the opposite cross; if that cross is inside the window the
//     trade is reversed at the same price, otherwise just closed
//   - mandatory square-off at the 15:00 open; flat overnight
//
// Option P&L approximation ("Deep ITM buy" mode): a deep in-the-money option
// moves ~0.9x NIFTY, so P&L = 0.9 x index points. ATM buy/sell cannot be
// modelled without historical option premiums (theta, IV), which we lack.
// Friction per round trip, in index points: ~3 slippage (0.5% of a ~300
// premium each side) + ~1 fixed slippage + ~1.4 charges (Rs ~90 per lot).
//
// Usage: node backtest/ema_cross.js

import fs from "fs";
import path from "path";
import { CACHE_DIR } from "./lib.js";

const LOT = 65;
const DELTA = 0.9;
const COSTS = [0, 3, 5, 8]; // index points per round trip
const COST = 5;
const OPEN = 555; // 09:15 in minutes
const SQUARE = 900; // 15:00

const toMin = (s) => Number(s.slice(11, 13)) * 60 + Number(s.slice(14, 16));
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

// ---- load NIFTY 5m candles from cache --------------------------------------
const byTs = new Map();
for (const f of fs.readdirSync(CACHE_DIR).filter((f) => f.startsWith("ux5_NIFTY_"))) {
  const j = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, f), "utf-8"));
  for (const [ts, o, h, l, c] of j?.data?.candles || []) {
    const t = toMin(ts);
    if (t >= OPEN && t < 930) byTs.set(ts.slice(0, 16), { d: ts.slice(0, 10), t, o, h, l, c });
  }
}
const all = [...byTs.values()].sort((a, b) => (a.d + hhmm(a.t)).localeCompare(b.d + hhmm(b.t)));
const days = new Map();
for (const b of all) (days.get(b.d) || days.set(b.d, []).get(b.d)).push(b);
const dates = [...days.keys()].filter((d) => days.get(d).length >= 70);
console.log(`NIFTY 5m data: ${dates[0]} .. ${dates.at(-1)} (${dates.length} full sessions)\n`);

// ---- one backtest -------------------------------------------------------------
function run(tfMin, startMin, cutoffMin) {
  const k = 2 / (9 + 1), k2 = 2 / (21 + 1);
  let e9 = null, e21 = null, prevDiff = 0, n = 0;
  const trades = [];
  for (const d of dates) {
    const bars = days.get(d);
    // resample to tf bars aligned to 09:15
    const tf = [];
    for (const b of bars) {
      const slot = Math.floor((b.t - OPEN) / tfMin);
      const last = tf.at(-1);
      if (last && last.slot === slot) { last.h = Math.max(last.h, b.h); last.l = Math.min(last.l, b.l); last.c = b.c; last.n++; }
      else tf.push({ slot, t: OPEN + slot * tfMin, o: b.o, h: b.h, l: b.l, c: b.c, n: 1 });
    }
    let pos = null; // { side, entry, t }
    const fillAt = (closeMin) => bars.find((b) => b.t >= closeMin);
    for (const bar of tf) {
      if (bar.n * 5 < tfMin) continue; // incomplete bar (missing data)
      const closeMin = bar.t + tfMin;
      // EMA update on this CLOSED bar
      if (e9 === null) { e9 = e21 = bar.c; } else { e9 = bar.c * k + e9 * (1 - k); e21 = bar.c * k2 + e21 * (1 - k2); }
      n++;
      const diff = e9 - e21;
      const cross = n > 21 && prevDiff !== 0 && diff !== 0 && Math.sign(diff) !== Math.sign(prevDiff) ? Math.sign(diff) : 0;
      if (diff !== 0) prevDiff = diff;
      if (!cross || closeMin >= SQUARE) continue;
      const fill = fillAt(closeMin);
      if (!fill || fill.t >= SQUARE) continue;
      const inWindow = closeMin >= startMin && closeMin <= cutoffMin;
      if (pos && cross !== pos.side) {
        trades.push({ d, side: pos.side, entry: pos.entry, exit: fill.o, t0: pos.t, t1: fill.t, why: "opposite cross" });
        pos = null;
      }
      if (!pos && inWindow) pos = { side: cross, entry: fill.o, t: fill.t };
    }
    if (pos) {
      const sq = bars.find((b) => b.t >= SQUARE) || bars.at(-1);
      trades.push({ d, side: pos.side, entry: pos.entry, exit: sq.o, t0: pos.t, t1: sq.t, why: "15:00 square-off" });
    }
  }
  return trades.map((t) => ({ ...t, pts: t.side * (t.exit - t.entry) }));
}

function stats(trades, cost = COST) {
  const pnl = trades.map((t) => (DELTA * t.pts - cost) * LOT);
  const net = pnl.reduce((a, b) => a + b, 0);
  const gross = trades.reduce((a, t) => a + DELTA * t.pts * LOT, 0);
  const win = pnl.filter((p) => p > 0);
  const gw = win.reduce((a, b) => a + b, 0), gl = -pnl.filter((p) => p < 0).reduce((a, b) => a + b, 0);
  let cum = 0, peak = 0, dd = 0;
  for (const p of pnl) { cum += p; peak = Math.max(peak, cum); dd = Math.max(dd, peak - cum); }
  return {
    trades: trades.length, "win %": trades.length ? +((win.length / trades.length) * 100).toFixed(1) : 0,
    "gross Rs": Math.round(gross), "net Rs": Math.round(net), PF: gl ? +(gw / gl).toFixed(2) : 0, "max DD Rs": Math.round(dd),
  };
}

// ---- grid: timeframe x start x cutoff; choose on first half, judge on second --
const mid = dates[Math.floor(dates.length / 2)];
const rows = [];
for (const tf of [5, 15, 30])
  for (const start of ["09:30", "10:00", "10:30"])
    for (const cutoff of ["11:30", "12:30", "13:30", "14:30"]) {
      const tr = run(tf, toMin("2000-01-01T" + start), toMin("2000-01-01T" + cutoff));
      const a = stats(tr.filter((t) => t.d < mid)), b = stats(tr.filter((t) => t.d >= mid));
      rows.push({ config: `${tf}m ${start}-${cutoff}`, tr, a, b });
    }
rows.sort((x, y) => y.a["net Rs"] - x.a["net Rs"]);

console.log(`Deep-ITM proxy (0.9 x NIFTY points), 1 lot = ${LOT}, friction ${COST} index points per trade`);
console.log(`FIRST HALF ${dates[0]}..${mid} (choose)  |  SECOND HALF ${mid}..${dates.at(-1)} (unseen)\n`);
console.table(rows.map((r) => ({
  config: r.config,
  "1st half trades": r.a.trades, "1st half net Rs": r.a["net Rs"], "1st PF": r.a.PF,
  "2nd half trades": r.b.trades, "2nd half net Rs": r.b["net Rs"], "2nd PF": r.b.PF, "2nd win %": r.b["win %"],
})));
const prof2 = rows.filter((r) => r.b["net Rs"] > 0).length;
const prof1 = rows.filter((r) => r.a["net Rs"] > 0).length;
console.log(`Configs profitable: first half ${prof1}/36, second half ${prof2}/36`);

const best = rows[0];
console.log(`\nChosen on first half: ${best.config}`);
console.log("  first half :", JSON.stringify(best.a));
console.log("  second half:", JSON.stringify(best.b));
const full = best.tr;
console.log("\n  Full period at different friction (index points per trade):");
console.table(COSTS.map((c) => ({ "friction pts": c, ...stats(full, c) })));
const byYear = {};
for (const t of full) (byYear[t.d.slice(0, 4)] ||= []).push(t);
console.log("  By year:");
console.table(Object.fromEntries(Object.entries(byYear).map(([y, ts]) => [y, stats(ts)])));
const why = {};
for (const t of full) why[t.why] = (why[t.why] || 0) + 1;
const whips = full.filter((t) => t.t1 - t.t0 <= 30).length;
console.log("  Exit reasons:", JSON.stringify(why), `| trades lasting <= 30 min (whipsaws): ${whips} of ${full.length}`);
console.log(`  Raw edge before any friction: ${(full.reduce((a, t) => a + t.pts, 0) / full.length).toFixed(2)} NIFTY points per trade`);
