// server/backtest/swing.js
// Multi-day (swing / positional) strategy research on ~18 years of daily data.
//
//   TRAIN  2010-01-01 .. 2018-12-31   (parameters chosen here only)
//   TEST   2019-01-01 .. today        (never used for choosing)
//
// Realism rules:
//   - signals use the CLOSE of day t, orders fill at the OPEN of day t+1
//   - delivery costs ~0.15% per side (STT, stamp, exchange, GST, DP, slippage)
//   - no buying at an open >= +9.5% vs previous close (upper price band),
//     no selling at an open <= -9.5% (lower band): the exit waits a day
//   - long only, no leverage, equal-size slots
// Universe: point-in-time F&O membership (default) or today's list ("today"
// argument, survivorship-biased). Every strategy is also compared with an
// equal-weight buy-and-hold of the same universe.
// Usage: node --max-old-space-size=4096 backtest/swing.js [today]
//

import { cached, fnoSymbols, isinMap, upstoxJson } from "./lib.js";
import { pointInTimeFno } from "./pit.js";

const SIDE_COST = 0.0015;
const TRAIN_END = "2018-12-31";
const START = "2010-01-01";
const ymd = (d) => d.toISOString().slice(0, 10);

// ------------------------------------------------------------------- data --
async function dailySeries(name, key) {
  const today = ymd(new Date(Date.now() + 19800000));
  const parts = [["2008-01-01", "2016-12-31"], ["2017-01-01", today]];
  const out = [];
  for (const [from, to] of parts) {
    const k = encodeURIComponent(key);
    const url = `https://api.upstox.com/v3/historical-candle/${k}/days/1/${to}/${from}`;
    const json = to === today
      ? await cached(`swd_${name}_${from}_${to}`, () => upstoxJson(url))
      : await cached(`swd_${name}_${from}`, () => upstoxJson(url));
    for (const [ts, o, h, l, c] of json?.data?.candles || []) out.push([ts.slice(0, 10), o, h, l, c]);
  }
  out.sort((a, b) => a[0].localeCompare(b[0]));
  return out;
}

// MODE "pit" (default): point-in-time F&O membership, a stock is eligible
// only in months when it actually had stock futures. MODE "today": today's
// F&O list for all dates (survivorship-biased, for comparison only).
const MODE = process.argv[2] === "today" ? "today" : "pit";

async function load() {
  const isins = await isinMap();
  const nifty = await dailySeries("NIFTY", "NSE_INDEX|Nifty 50");
  const dates = nifty.map((r) => r[0]);
  const di = new Map(dates.map((d, i) => [d, i]));
  const T = dates.length;
  const mk = () => new Float64Array(T).fill(NaN);
  const N = { c: mk() };
  nifty.forEach((r) => (N.c[di.get(r[0])] = r[4]));
  const monthOf = dates.map((d) => d.slice(0, 7));

  // Universe: symbol -> set of months it is eligible
  const eligible = new Map();
  const histIsin = new Map();
  let coverage = null;
  if (MODE === "today") {
    for (const s of await fnoSymbols()) eligible.set(s, null); // null = always
  } else {
    const firstDays = dates.filter((d, i) => d >= "2009-01-01" && (i === 0 || monthOf[i - 1] !== monthOf[i]));
    const pit = await pointInTimeFno(firstDays);
    // months with no file inherit the previous month's list
    let prev = null;
    for (const fd of firstDays) {
      const mKey = fd.slice(0, 7);
      const list = pit.get(mKey) || prev;
      if (!list) continue;
      prev = list;
      for (const { sym, isin } of list) {
        if (!eligible.has(sym)) eligible.set(sym, new Set());
        eligible.get(sym).add(mKey);
        if (isin) histIsin.set(sym, isin);
      }
    }
    process.stdout.write(`Point-in-time F&O files found for ${pit.size} of ${firstDays.length} months; ${eligible.size} distinct stocks were in F&O at some point
`);
    coverage = { total: eligible.size, withData: 0, missing: [] };
  }

  const stocks = [];
  let i = 0;
  for (const [s, months] of eligible) {
    i++;
    const isin = isins.get(s) || histIsin.get(s);
    let rows = null;
    if (isin) { try { rows = await dailySeries(s, `NSE_EQ|${isin}`); } catch { rows = null; } }
    if (!rows || rows.length < 60) { coverage?.missing.push(s); continue; }
    const S = { sym: s, o: mk(), h: mk(), l: mk(), c: mk(), member: new Uint8Array(T) };
    for (const [d, o, h, l, c] of rows) {
      const t = di.get(d);
      if (t === undefined) continue;
      S.o[t] = o; S.h[t] = h; S.l[t] = l; S.c[t] = c;
    }
    for (let t = 0; t < T; t++) S.member[t] = months === null || months.has(monthOf[t]) ? 1 : 0;
    stocks.push(S);
    if (coverage) coverage.withData++;
    if (i % 50 === 0) process.stdout.write(`  loaded ${i}/${eligible.size}
`);
  }
  if (coverage) {
    process.stdout.write(`Price data found for ${coverage.withData} of ${coverage.total} historical F&O stocks (${((coverage.withData / coverage.total) * 100).toFixed(0)}%). Missing (mostly delisted): ${coverage.missing.slice(0, 25).join(", ")}${coverage.missing.length > 25 ? " ..." : ""}
`);
  }
  return { dates, N, stocks, T };
}

// ------------------------------------------------------------- indicators --
function sma(arr, n) {
  const out = new Float64Array(arr.length).fill(NaN);
  let sum = 0, cnt = 0;
  for (let t = 0; t < arr.length; t++) {
    const v = arr[t];
    if (Number.isNaN(v)) { sum = 0; cnt = 0; continue; }
    sum += v; cnt++;
    if (cnt > n) { sum -= arr[t - n]; cnt = n; }
    if (cnt === n) out[t] = sum / n;
  }
  return out;
}
function rollingMax(arr, n) {
  const out = new Float64Array(arr.length).fill(NaN);
  for (let t = n - 1; t < arr.length; t++) {
    let m = -Infinity, ok = true;
    for (let k = t - n + 1; k <= t; k++) { if (Number.isNaN(arr[k])) { ok = false; break; } if (arr[k] > m) m = arr[k]; }
    if (ok) out[t] = m;
  }
  return out;
}
function rsi(arr, n = 2) {
  const out = new Float64Array(arr.length).fill(NaN);
  let ag = 0, al = 0, cnt = 0;
  for (let t = 1; t < arr.length; t++) {
    const d = arr[t] - arr[t - 1];
    if (Number.isNaN(d)) { cnt = 0; ag = al = 0; continue; }
    const g = d > 0 ? d : 0, l = d < 0 ? -d : 0;
    if (cnt < n) { ag += g / n; al += l / n; cnt++; }
    else { ag = (ag * (n - 1) + g) / n; al = (al * (n - 1) + l) / n; }
    if (cnt >= n) out[t] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return out;
}

// --------------------------------------------------------- portfolio core --
// Simple account: cash + positions (shares), marks equity at each close.
function makeAccount(D) {
  const A = { cash: 1, pos: new Map(), equity: new Float64Array(D.T).fill(NaN), trades: [] };
  A.value = (t) => {
    let v = A.cash;
    for (const [i, p] of A.pos) { const c = D.stocks[i].c[t]; v += p.sh * (Number.isNaN(c) ? p.last : c); if (!Number.isNaN(c)) p.last = c; }
    return v;
  };
  // returns true if filled
  A.buy = (i, t, amount) => {
    const S = D.stocks[i], o = S.o[t], pc = S.c[t - 1];
    if (!(o > 0) || !(pc > 0) || o >= pc * 1.095 || amount <= 0) return false;
    const sh = (amount * (1 - SIDE_COST)) / o;
    A.cash -= amount;
    A.pos.set(i, { sh, entry: o, t0: t, peak: o, last: o });
    return true;
  };
  A.sell = (i, t) => {
    const S = D.stocks[i], o = S.o[t], pc = S.c[t - 1], p = A.pos.get(i);
    if (!p) return true;
    if (!(o > 0)) return false;
    if (pc > 0 && o <= pc * 0.905) return false; // locked at lower band: try next day
    A.cash += p.sh * o * (1 - SIDE_COST);
    A.trades.push({ ret: (o * (1 - SIDE_COST)) / (p.entry / (1 - SIDE_COST)) - 1, days: t - p.t0, t });
    A.pos.delete(i);
    return true;
  };
  return A;
}

// ------------------------------------------------------------- strategies --
// Each returns the equity curve (Float64Array, 1.0 = start) and trades.

function momentum(D, X, p) {
  // Monthly rotation into the top-N by L-month return (skipping last month)
  const A = makeAccount(D);
  const skip = 21, look = p.L * 21;
  let pending = null;
  for (let t = X.t0; t < D.T; t++) {
    if (pending) {
      for (const i of [...A.pos.keys()]) if (!pending.has(i)) A.sell(i, t);
      const toBuy = [...pending].filter((i) => !A.pos.has(i));
      const slot = A.value(t - 1) / p.N;
      for (const i of toBuy) if (A.cash >= slot * 0.5) A.buy(i, t, Math.min(slot, A.cash));
      pending = null;
    }
    A.equity[t] = A.value(t);
    const monthEnd = t + 1 < D.T && D.dates[t + 1].slice(0, 7) !== D.dates[t].slice(0, 7);
    if (!monthEnd) continue;
    if (p.regime && !(D.N.c[t] > X.n200[t])) { pending = new Set(); continue; }
    const ranked = [];
    D.stocks.forEach((S, i) => {
      const a = S.c[t - skip], b = S.c[t - skip - look];
      if (a > 0 && b > 0 && S.c[t] > 0 && X.age[i][t] >= 252 && S.member[t]) ranked.push([a / b - 1, i]);
    });
    ranked.sort((x, y) => y[0] - x[0]);
    pending = new Set(ranked.slice(0, p.N).map((r) => r[1]));
  }
  return A;
}

function niftyTrend(D, X, p) {
  // Hold NIFTY (index level, no dividends) while close > SMA(n), else cash
  const eq = new Float64Array(D.T).fill(NaN);
  let v = 1, inMkt = false, trades = [];
  const s = p.n === 50 ? X.n50 : p.n === 100 ? X.n100 : X.n200;
  for (let t = X.t0; t < D.T; t++) {
    if (inMkt) v *= D.N.c[t] / D.N.c[t - 1];
    const want = D.N.c[t] > s[t];
    if (want !== inMkt) { v *= 1 - SIDE_COST * 0.5; inMkt = want; trades.push({ ret: 0, t }); } // ETF: lower cost
    eq[t] = v;
  }
  return { equity: eq, trades };
}

function breakout(D, X, p) {
  // Buy new H-day closing highs; exit on close < SMA(exitN) or trailing stop
  const A = makeAccount(D);
  const hi = X.hi[p.H], ex = p.exitN === 20 ? X.s20 : X.s50;
  let buys = [], sells = new Set();
  for (let t = X.t0; t < D.T; t++) {
    for (const i of [...sells]) if (A.sell(i, t)) sells.delete(i);
    const slot = A.value(t - 1) / p.P;
    for (const i of buys) { if (A.pos.size >= p.P) break; if (!A.pos.has(i) && A.cash >= slot * 0.5) A.buy(i, t, Math.min(slot, A.cash)); }
    buys = [];
    A.equity[t] = A.value(t);
    for (const [i, pos] of A.pos) {
      const c = D.stocks[i].c[t];
      if (!(c > 0)) continue;
      pos.peak = Math.max(pos.peak, c);
      if (c < ex[i][t] || (p.trail && c < pos.peak * (1 - p.trail))) sells.add(i);
    }
    if (p.regime && !(D.N.c[t] > X.n200[t])) continue;
    const cand = [];
    D.stocks.forEach((S, i) => {
      if (A.pos.has(i) || X.age[i][t] < 252 || !S.member[t]) return;
      const c = S.c[t];
      if (c > 0 && c >= hi[i][t] && S.c[t - 126] > 0) cand.push([c / S.c[t - 126], i]);
    });
    cand.sort((a, b) => b[0] - a[0]);
    buys = cand.slice(0, p.P).map((x) => x[1]);
  }
  return A;
}

function pullback(D, X, p) {
  // Connors-style: uptrend (close > SMA200), RSI(2) < x -> buy; exit close > SMA5 or after maxD days
  const A = makeAccount(D);
  let buys = [], sells = new Set();
  for (let t = X.t0; t < D.T; t++) {
    for (const i of [...sells]) if (A.sell(i, t)) sells.delete(i);
    const slot = A.value(t - 1) / p.P;
    for (const i of buys) { if (A.pos.size >= p.P) break; if (!A.pos.has(i) && A.cash >= slot * 0.5) A.buy(i, t, Math.min(slot, A.cash)); }
    buys = [];
    A.equity[t] = A.value(t);
    for (const [i, pos] of A.pos) {
      const c = D.stocks[i].c[t];
      if (c > X.s5[i][t] || t - pos.t0 >= p.maxD) sells.add(i);
    }
    if (p.regime && !(D.N.c[t] > X.n200[t])) continue;
    const cand = [];
    D.stocks.forEach((S, i) => {
      if (A.pos.has(i) || X.age[i][t] < 252 || !S.member[t]) return;
      if (S.c[t] > X.s200[i][t] && X.r2[i][t] < p.x) cand.push([X.r2[i][t], i]);
    });
    cand.sort((a, b) => a[0] - b[0]);
    buys = cand.slice(0, p.P).map((x) => x[1]);
  }
  return A;
}

// ---------------------------------------------------------------- metrics --
function metrics(D, eq, from, to) {
  let a = -1, b = -1;
  for (let t = 0; t < D.T; t++) if (!Number.isNaN(eq[t]) && D.dates[t] >= from && D.dates[t] <= to) { if (a < 0) a = t; b = t; }
  if (a < 0 || b <= a) return null;
  const years = (b - a) / 248;
  const cagr = Math.pow(eq[b] / eq[a], 1 / years) - 1;
  let peak = eq[a], dd = 0;
  const rets = [];
  for (let t = a + 1; t <= b; t++) { peak = Math.max(peak, eq[t]); dd = Math.max(dd, 1 - eq[t] / peak); rets.push(eq[t] / eq[t - 1] - 1); }
  const m = rets.reduce((x, y) => x + y, 0) / rets.length;
  const sd = Math.sqrt(rets.reduce((x, y) => x + (y - m) ** 2, 0) / rets.length);
  return { cagr: +(cagr * 100).toFixed(1), maxDD: +(dd * 100).toFixed(1), sharpe: +(sd ? (m / sd) * Math.sqrt(248) : 0).toFixed(2) };
}
function yearly(D, eq) {
  const out = {};
  let prevEnd = null;
  for (let t = 0; t < D.T; t++) {
    if (Number.isNaN(eq[t])) continue;
    const y = D.dates[t].slice(0, 4);
    const last = t + 1 >= D.T || D.dates[t + 1].slice(0, 4) !== y;
    if (last) { if (prevEnd !== null) out[y] = +((eq[t] / prevEnd - 1) * 100).toFixed(1); prevEnd = eq[t]; }
  }
  return out;
}

// ------------------------------------------------------------------- main --
const D = await load();
process.stdout.write(`Daily data: ${D.stocks.length} stocks, ${D.dates[0]}..${D.dates.at(-1)} (${D.T} days)\n`);
const X = {
  t0: D.dates.findIndex((d) => d >= START),
  n50: sma(D.N.c, 50), n100: sma(D.N.c, 100), n200: sma(D.N.c, 200),
  s5: D.stocks.map((S) => sma(S.c, 5)), s20: D.stocks.map((S) => sma(S.c, 20)),
  s50: D.stocks.map((S) => sma(S.c, 50)), s200: D.stocks.map((S) => sma(S.c, 200)),
  r2: D.stocks.map((S) => rsi(S.c, 2)),
  hi: Object.fromEntries([50, 126, 252].map((H) => [H, D.stocks.map((S) => rollingMax(S.c, H))])),
  age: D.stocks.map((S) => { const a = new Float64Array(D.T); let n = 0; for (let t = 0; t < D.T; t++) { n = Number.isNaN(S.c[t]) ? n : n + 1; a[t] = n; } return a; }),
};

// Benchmarks
const nb = new Float64Array(D.T).fill(NaN);
const ew = new Float64Array(D.T).fill(NaN);
let v = 1;
for (let t = X.t0; t < D.T; t++) {
  nb[t] = D.N.c[t] / D.N.c[X.t0];
  if (t > X.t0) {
    let s = 0, n = 0;
    for (let i = 0; i < D.stocks.length; i++) {
      const S = D.stocks[i];
      if (X.age[i][t - 1] >= 252 && S.member[t - 1] && S.c[t] > 0 && S.c[t - 1] > 0) { s += S.c[t] / S.c[t - 1] - 1; n++; }
    }
    if (n) v *= 1 + s / n;
  }
  ew[t] = v;
}

const today = D.dates.at(-1);
const evalRow = (name, eq, trades) => {
  const tr = metrics(D, eq, START, TRAIN_END), te = metrics(D, eq, "2019-01-01", today);
  return { name, tr, te, trades: trades?.length ?? 0, eq };
};
const fmt = (r) => ({
  strategy: r.name,
  "TRAIN CAGR%": r.tr.cagr, "TRAIN maxDD%": r.tr.maxDD, "TRAIN Sharpe": r.tr.sharpe,
  "TEST CAGR%": r.te.cagr, "TEST maxDD%": r.te.maxDD, "TEST Sharpe": r.te.sharpe, trades: r.trades,
});

const bench = [evalRow("NIFTY 50 buy & hold (price index)", nb), evalRow("Equal-weight F&O universe buy & hold", ew)];
console.log("\n=== BENCHMARKS ===");
console.table(bench.map(fmt));

const families = {
  momentum: { fn: momentum, grid: [] },
  "nifty-trend": { fn: niftyTrend, grid: [] },
  breakout: { fn: breakout, grid: [] },
  pullback: { fn: pullback, grid: [] },
};
for (const L of [3, 6, 12]) for (const N of [5, 10, 20]) for (const regime of [false, true]) families.momentum.grid.push({ L, N, regime });
for (const n of [50, 100, 200]) families["nifty-trend"].grid.push({ n });
for (const H of [50, 126, 252]) for (const exitN of [20, 50]) for (const trail of [0, 0.1, 0.15]) for (const P of [5, 10]) for (const regime of [false, true]) families.breakout.grid.push({ H, exitN, trail, P, regime });
for (const x of [5, 10]) for (const maxD of [5, 10]) for (const P of [5, 10]) for (const regime of [false, true]) families.pullback.grid.push({ x, maxD, P, regime });

const winners = [];
for (const [fam, F] of Object.entries(families)) {
  const rows = F.grid.map((p) => {
    const res = F.fn(D, X, p);
    return { ...evalRow(`${fam} ${JSON.stringify(p).replace(/["{}]/g, "")}`, res.equity, res.trades), p };
  }).filter((r) => r.tr && r.te);
  rows.sort((a, b) => b.tr.sharpe - a.tr.sharpe); // choose on TRAIN risk-adjusted return
  console.log(`\n=== ${fam.toUpperCase()}: top 5 by TRAIN Sharpe (of ${rows.length}), with unseen TEST ===`);
  console.table(rows.slice(0, 5).map(fmt));
  const pos = rows.filter((r) => r.te.cagr > bench[1].te.cagr).length;
  console.log(`Variants beating equal-weight buy & hold on TEST: ${pos} of ${rows.length}`);
  winners.push(rows[0]);
}

console.log("\n=== CHOSEN (best TRAIN Sharpe per family) vs BENCHMARKS: CALENDAR-YEAR RETURNS % ===");
const yrs = {};
for (const r of [...bench, ...winners]) yrs[r.name.slice(0, 48)] = yearly(D, r.eq);
console.table(yrs);
process.exit(0);
