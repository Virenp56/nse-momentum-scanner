// server/backtest/ideas.js
// Research harness for NEW strategy ideas (not the live scoring engine).
// Keeps the app's constraints: two independent scans (11:00, 13:00), at most
// one pick per scan, intraday only (square-off 15:15), ~0.1% costs/trade.
//
//   TRAIN = older half of the year (each idea's parameters chosen here)
//   TEST  = newer half (only reported, never used to choose)
//
// Usage: node --max-old-space-size=8192 backtest/ideas.js [days=365]

import { loadData, toMin, COST_PCT } from "./lib.js";
import { calculateRSI, calculateEMA, calculateATR } from "../src/recommendations.js";
import { SCAN_TIMES } from "../src/strategyConfig.js";

const DAYS = Number(process.argv[2]) || 365;
const SQUARE_OFF = toMin("15:15");

// ------------------------------------------------------- feature table ----
// rows[dayIdx][slotIdx] = { nifty: {...}, stocks: [ {symbol, ...features} ] }
async function buildTable() {
  const { data, nifty, usable, tradingDays, delivery } = await loadData(DAYS);
  const allDaily = [...nifty.daily.keys()].sort();
  const prevDay = (d) => allDaily.filter((x) => x < d).at(-1);
  const table = [];

  for (const date of tradingDays) {
    const pd = prevDay(date);
    const deliv = delivery.get(pd) || new Map();
    const nBars = nifty.bars.get(date) || [];
    const nPrev = nifty.daily.get(pd);
    const slots = [];
    for (const time of SCAN_TIMES) {
      const m = toMin(time);
      const nClosed = nBars.filter((b) => b.t + 5 <= m);
      const nLast = nClosed.at(-1)?.c;
      const niftyInfo = {
        pChange: nLast && nPrev ? ((nLast - nPrev) / nPrev) * 100 : 0,
        up: nLast && nBars[0] ? nLast > nBars[0].o : false,
      };
      const stocks = [];
      for (const s of usable) {
        const bars = data.get(s).bars.get(date);
        const prev = data.get(s).daily.get(pd);
        if (!bars || !prev) continue;
        const closed = bars.filter((b) => b.t + 5 <= m);
        if (closed.length < 20) continue;
        const ltp = closed.at(-1).c;
        let pv = 0, vol = 0;
        for (const b of closed) { pv += ((b.h + b.l + b.c) / 3) * b.v; vol += b.v; }
        if (vol <= 0) continue;
        const vwap = pv / vol;
        const closes = closed.map((b) => b.c);
        const candles = closed.map((b) => ({ open: b.o, high: b.h, low: b.l, close: b.c }));
        const orHigh = Math.max(...closed.slice(0, 6).map((b) => b.h));
        const orLow = Math.min(...closed.slice(0, 6).map((b) => b.l));
        const dayHigh = Math.max(...closed.map((b) => b.h));
        const dayLow = Math.min(...closed.map((b) => b.l));
        // volume of last 30 min vs average 30-min volume so far today
        const last6 = closed.slice(-6).reduce((a, b) => a + b.v, 0);
        const relVol = last6 / ((vol / closed.length) * 6 || 1);
        stocks.push({
          symbol: s,
          ltp,
          pChange: ((ltp - prev) / prev) * 100,
          gapPct: ((closed[0].o - prev) / prev) * 100,
          vwapDist: ((ltp - vwap) / vwap) * 100,
          rsi: calculateRSI(closes),
          ema9: calculateEMA(closes, 9),
          ema20: calculateEMA(closes, 20),
          atrPct: (calculateATR(candles, 14) / ltp) * 100,
          aboveOrb: ltp > orHigh,
          belowOrb: ltp < orLow,
          rangePos: dayHigh > dayLow ? (ltp - dayLow) / (dayHigh - dayLow) : 0.5,
          relVol,
          turnoverCr: (vol * vwap) / 1e7,
          delPct: deliv.get(s) || 0,
          future: bars.filter((b) => b.t >= m && b.t < SQUARE_OFF),
        });
      }
      slots.push({ time, nifty: niftyInfo, stocks });
    }
    table.push({ date, slots });
  }
  return table;
}

// ---------------------------------------------------------- simulation ----
// side +1 long / -1 short. stop/target in %, target 0 = hold to square-off.
function simulate(stock, side, slPct, tgtPct) {
  const e = stock.ltp;
  const stop = e * (1 - side * slPct / 100);
  const tgt = tgtPct > 0 ? e * (1 + side * tgtPct / 100) : null;
  for (const b of stock.future) {
    const hitStop = side > 0 ? b.l <= stop : b.h >= stop;
    if (hitStop) return { exit: stop, outcome: "SL" };
    if (tgt !== null && (side > 0 ? b.h >= tgt : b.l <= tgt)) return { exit: tgt, outcome: "TARGET" };
  }
  const last = stock.future.at(-1);
  return { exit: last ? last.c : e, outcome: "EOD" };
}

// ---------------------------------------------------------------- ideas ----
// Each idea: filter(stock, nifty, p) -> boolean, rank(stock) -> number
// (highest rank picked), side, and a small parameter grid.
const IDEAS = {
  // 1. Original idea, but hold winners to the close instead of a tight target
  "gainer-hold-to-close": {
    side: 1,
    grid: { lo: [1, 2], hi: [3, 4, 5], mkt: [true, false], sl: [0.75, 1, 1.5], tgt: [0, 1.5] },
    filter: (s, n, p) => s.pChange >= p.lo && s.pChange <= p.hi && s.vwapDist > 0 && s.ema9 > s.ema20 && (!p.mkt || n.pChange > 0),
    rank: (s) => s.pChange,
  },
  // 2. Strong stock that has pulled back to VWAP (buy the dip, not the spike)
  "vwap-pullback-long": {
    side: 1,
    grid: { lo: [1, 2], hi: [4, 6], band: [0.2, 0.4], mkt: [true, false], sl: [0.5, 0.75, 1], tgt: [0.5, 0.75, 1, 0] },
    filter: (s, n, p) => s.pChange >= p.lo && s.pChange <= p.hi && s.vwapDist >= 0 && s.vwapDist <= p.band && (!p.mkt || n.pChange > 0),
    rank: (s) => s.pChange,
  },
  // 3. Oversold loser bounce toward VWAP
  "loser-bounce-long": {
    side: 1,
    grid: { lo: [-6, -4], hi: [-2, -1], rsi: [25, 35], stretch: [-1, -0.5], sl: [0.75, 1, 1.5], tgt: [0.5, 0.75, 1, 0] },
    filter: (s, n, p) => s.pChange >= p.lo && s.pChange <= p.hi && s.rsi <= p.rsi && s.vwapDist <= p.stretch,
    rank: (s) => -s.rsi,
  },
  // 4. Fade an over-extended gainer (short)
  "gainer-fade-short": {
    side: -1,
    grid: { lo: [3, 5], stretch: [1, 2], rsi: [65, 75], sl: [0.75, 1, 1.5], tgt: [0.5, 0.75, 1, 0] },
    filter: (s, n, p) => s.pChange >= p.lo && s.pChange <= 9 && s.vwapDist >= p.stretch && s.rsi >= p.rsi,
    rank: (s) => s.vwapDist,
  },
  // 5. Weak stock in a weak market, continuation (short)
  "loser-momentum-short": {
    side: -1,
    grid: { lo: [-5, -4], hi: [-2, -1], mkt: [true, false], orb: [true, false], sl: [0.75, 1, 1.5], tgt: [0.75, 1, 1.5, 0] },
    filter: (s, n, p) => s.pChange >= p.lo && s.pChange <= p.hi && s.vwapDist < 0 && s.ema9 < s.ema20 && (!p.orb || s.belowOrb) && (!p.mkt || n.pChange < 0),
    rank: (s) => -s.pChange,
  },
  // 7. Trade WITH the market: NIFTY green -> buy strongest trending gainer,
  //    NIFTY red -> short weakest trending loser.
  "market-direction": {
    side: (n) => (n.pChange >= 0 ? 1 : -1),
    grid: { lo: [1, 2], hi: [4, 6], minMkt: [0, 0.3], orb: [true, false], sl: [0.75, 1, 1.5], tgt: [0.75, 1, 1.5, 0] },
    filter: (s, n, p) => {
      if (Math.abs(n.pChange) < p.minMkt) return false;
      if (n.pChange >= 0)
        return s.pChange >= p.lo && s.pChange <= p.hi && s.vwapDist > 0 && s.ema9 > s.ema20 && (!p.orb || s.aboveOrb);
      return -s.pChange >= p.lo && -s.pChange <= p.hi && s.vwapDist < 0 && s.ema9 < s.ema20 && (!p.orb || s.belowOrb);
    },
    rank: (s) => Math.abs(s.pChange),
  },
  // 6. Gap-up that held: gapped up, still above opening range and VWAP
  "gap-and-go-long": {
    side: 1,
    grid: { gap: [0.75, 1.5], mkt: [true, false], vol: [1, 1.5], sl: [0.75, 1, 1.5], tgt: [0.75, 1, 1.5, 0] },
    filter: (s, n, p) => s.gapPct >= p.gap && s.gapPct <= 5 && s.aboveOrb && s.vwapDist > 0 && s.relVol >= p.vol && (!p.mkt || n.pChange > 0),
    rank: (s) => s.relVol,
  },
};

function* combos(grid, keys = Object.keys(grid), i = 0, acc = {}) {
  if (i === keys.length) { yield { ...acc }; return; }
  for (const v of grid[keys[i]]) { acc[keys[i]] = v; yield* combos(grid, keys, i + 1, acc); }
}

function run(table, idea, p) {
  const trades = [];
  for (const { date, slots } of table) {
    for (const { time, nifty, stocks } of slots) {
      let best = null;
      for (const s of stocks) {
        if (s.turnoverCr < 5) continue; // liquidity floor (Rs 5 Cr traded so far)
        if (!idea.filter(s, nifty, p)) continue;
        if (!best || idea.rank(s) > idea.rank(best)) best = s;
      }
      if (!best) continue;
      const side = typeof idea.side === "function" ? idea.side(nifty, p) : idea.side;
      const r = simulate(best, side, p.sl, p.tgt);
      const gross = side * ((r.exit - best.ltp) / best.ltp) * 100;
      trades.push({ date, time, symbol: best.symbol, side, outcome: r.outcome, gross, net: gross - COST_PCT });
    }
  }
  return trades;
}

function stats(trades) {
  const n = trades.length;
  const net = trades.reduce((a, t) => a + t.net, 0);
  const gross = trades.reduce((a, t) => a + t.gross, 0);
  const win = trades.filter((t) => t.net > 0);
  const gw = win.reduce((a, t) => a + t.net, 0);
  const gl = -trades.filter((t) => t.net < 0).reduce((a, t) => a + t.net, 0);
  let cum = 0, peak = 0, dd = 0;
  for (const t of trades) { cum += t.net; peak = Math.max(peak, cum); dd = Math.max(dd, peak - cum); }
  return {
    n, win: n ? +(win.length / n * 100).toFixed(1) : 0,
    gross: +gross.toFixed(1), net: +net.toFixed(1),
    avg: n ? +(net / n).toFixed(3) : 0, pf: gl ? +(gw / gl).toFixed(2) : 0, dd: +dd.toFixed(1),
  };
}

const monthly = (trades) => {
  const m = {};
  for (const t of trades) (m[t.date.slice(0, 7)] ||= []).push(t);
  return Object.entries(m).map(([k, v]) => [k, +v.reduce((a, t) => a + t.net, 0).toFixed(1)]);
};

// ------------------------------------------------------------------- main --
const table = await buildTable();
const mid = Math.floor(table.length / 2);
const train = table.slice(0, mid), test = table.slice(mid);
const MIN_TRADES = Math.round(train.length * 0.3);
console.log(`TRAIN ${train[0].date}..${train.at(-1).date} (${train.length}d)  TEST ${test[0].date}..${test.at(-1).date} (${test.length}d)  min train trades ${MIN_TRADES}\n`);

// Robustness check of one idea: nearby parameters + cost sensitivity
if (process.argv[3] === "check") {
  const idea = IDEAS["market-direction"];
  const base = { lo: 1, hi: 6, minMkt: 0.3, orb: false, sl: 1, tgt: 0.75 };
  const variants = [
    ["chosen", {}], ["minMkt 0.2", { minMkt: 0.2 }], ["minMkt 0.4", { minMkt: 0.4 }], ["minMkt 0.5", { minMkt: 0.5 }],
    ["tgt 0.5", { tgt: 0.5 }], ["tgt 1.0", { tgt: 1 }], ["sl 0.75", { sl: 0.75 }], ["sl 1.25", { sl: 1.25 }],
    ["lo 2", { lo: 2 }], ["hi 4", { hi: 4 }], ["orb on", { orb: true }],
  ];
  const rows = variants.map(([name, d]) => {
    const pr = { ...base, ...d };
    const tr = stats(run(train, idea, pr)), te = stats(run(test, idea, pr));
    return { variant: name, trainNet: tr.net, testNet: te.net, testPF: te.pf, testN: te.n, testWin: te.win };
  });
  console.table(rows);
  const all = run(table, idea, base);

  for (const c of [0.05, 0.08, 0.1, 0.15]) {
    const net = all.reduce((a, t) => a + t.gross - c, 0);
    console.log(`cost ${c}%/trade -> full-year net ${net.toFixed(1)}% over ${all.length} trades`);
  }
  // long vs short side contribution
  const side = { long: [], short: [] };
  for (const t of all) (t.side > 0 ? side.long : side.short).push(t);
  console.log("long side: ", JSON.stringify(stats(side.long)));
  console.log("short side:", JSON.stringify(stats(side.short)));
  const days = new Set(all.map((t) => t.date)).size;
  console.log(`trading days with >=1 pick: ${days} of ${table.length}`);
  process.exit(0);
}

const summary = [];
const chosen = {};
for (const [name, idea] of Object.entries(IDEAS)) {
  const res = [];
  for (const p of combos(idea.grid)) {
    const tr = stats(run(train, idea, p));
    if (tr.n < MIN_TRADES) continue;
    res.push({ p, tr });
  }
  if (!res.length) { summary.push({ idea: name, note: "too few trades" }); continue; }
  res.sort((a, b) => b.tr.net - a.tr.net || b.tr.pf - a.tr.pf);
  const testAll = res.map((r) => stats(run(test, idea, r.p)));
  const best = res[0];
  const te = testAll[0];
  chosen[name] = best.p;
  summary.push({
    idea: name, configs: res.length,
    "train best net": best.tr.net, "train PF": best.tr.pf, "train n": best.tr.n,
    "TEST net": te.net, "TEST PF": te.pf, "TEST n": te.n, "TEST win%": te.win, "TEST gross": te.gross,
    "% configs +ve on TEST": +(testAll.filter((s) => s.net > 0).length / testAll.length * 100).toFixed(0),
    "median TEST net": testAll.map((s) => s.net).sort((a, b) => a - b)[Math.floor(testAll.length / 2)],
  });
}
console.table(summary);

for (const [name, p] of Object.entries(chosen)) {
  const all = run(table, IDEAS[name], p);
  console.log(`\n${name}  params ${JSON.stringify(p)}`);
  console.log("  full year:", JSON.stringify(stats(all)));
  console.log("  by slot:  ", JSON.stringify(["11:00", "13:00"].map((t) => [t, stats(all.filter((x) => x.time === t)).net])));
  console.log("  monthly:  ", monthly(all).map(([m, v]) => `${m.slice(2)}:${v}`).join("  "));
}
process.exit(0);
