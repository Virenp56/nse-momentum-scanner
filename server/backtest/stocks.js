// server/backtest/stocks.js
// Monthly-rebalanced stock strategies on ALL liquid NSE stocks (not only F&O),
// ranked by RISK-ADJUSTED return.
//
//   Universe : each month, the top 500 EQ stocks by traded value on the first
//              trading day (and >= Rs 1 Cr traded), from NSE cash bhavcopies,
//              so the list is point-in-time (no survivorship bias except
//              stocks with no price data, reported below).
//   TRAIN    : 2010-01-01 .. 2018-12-31 (choose here)
//   TEST     : 2019-01-01 .. today      (judge only)
//   Trading  : signal at the month-end close, fill at the next day's open,
//              0.15% cost per side, no buys at >= +9.5% gap / no sells at
//              <= -9.5% gap, idle cash earns 5% a year, long only, no leverage.
//
// Strategies:
//   mom      : top N by L-month return (skipping the latest month)
//   lowvol   : N stocks with the lowest 1-year daily volatility
//   combo    : best average rank of momentum and low volatility
//   lvmom    : among the calmer half of stocks, top N by momentum
//   each optionally with a trend switch: hold cash while NIFTY < 200-day SMA
//
// Usage: node --max-old-space-size=6144 backtest/stocks.js

import { cached, upstoxJson, isinMap, dailyParts } from "./lib.js";
import { liquidUniverseOn } from "./pit.js";
import { momentumAt, volatilityAt, comboRank } from "../src/monthly.js";

const SIDE_COST = 0.0015;
const CASH_YIELD = 0.05;
const START = "2010-01-01", TRAIN_END = "2018-12-31";
const UNIVERSE = 500, MIN_VALUE_CR = 1;
const ymd = (d) => d.toISOString().slice(0, 10);

async function daily(key, name) {
  const today = ymd(new Date(Date.now() + 19800000));
  const out = [];
  for (const [from, to, suffix] of dailyParts(today)) {
    const url = `https://api.upstox.com/v3/historical-candle/${encodeURIComponent(key)}/days/1/${to}/${from}`;
    const j = await cached(`sdi_${name}_${suffix === "2008-01-01" ? "2008-01-01_x" : suffix}`, () => upstoxJson(url)).catch(() => null);
    for (const [ts, o, h, l, c] of j?.data?.candles || []) out.push([ts.slice(0, 10), o, h, l, c]);
  }
  return out.sort((a, b) => a[0].localeCompare(b[0]));
}

async function mapLimit(items, limit, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: limit }, async () => {
    while (next < items.length) { const i = next++; await fn(items[i], i); }
  }));
}

// ------------------------------------------------------------------- load ---
const nifty = await daily("NSE_INDEX|Nifty 50", "NIFTY");
const dates = nifty.map((r) => r[0]);
const T = dates.length;
const di = new Map(dates.map((d, i) => [d, i]));
const monthOf = dates.map((d) => d.slice(0, 7));
const NC = new Float64Array(T).fill(NaN);
nifty.forEach((r) => (NC[di.get(r[0])] = r[4]));

const currentIsin = await isinMap();
const firstDays = dates.filter((d, i) => d >= "2009-01-01" && (i === 0 || monthOf[i - 1] !== monthOf[i]));
const members = new Map(); // isin -> { sym, months:Set }
let monthsOk = 0, prev = null;
for (const fd of firstDays) {
  let list = await liquidUniverseOn(fd, UNIVERSE).catch(() => null);
  if (list) monthsOk++; else list = prev;
  if (!list) continue;
  prev = list;
  for (const s of list) {
    if (s.valueCr < MIN_VALUE_CR || !s.isin) continue;
    // Splits change a stock's ISIN; key every stock by its CURRENT ISIN when
    // the symbol still trades (Upstox serves full split-adjusted history for it).
    const key = currentIsin.get(s.sym) || s.isin;
    if (!members.has(key)) members.set(key, { sym: s.sym, months: new Set() });
    const m = members.get(key);
    m.sym = s.sym;
    m.months.add(fd.slice(0, 7));
  }
}
process.stdout.write(`Universe files: ${monthsOk}/${firstDays.length} months; ${members.size} distinct stocks were in the top ${UNIVERSE} at some point\n`);

const stocks = [];
const missing = [];
const corrupt = [];
const MAX_DAILY_MOVE = 0.45; // larger one-day moves are treated as bad data
let done = 0;
await mapLimit([...members], 3, async ([isin, m]) => {
  const rows = await daily(`NSE_EQ|${isin}`, isin);
  if (++done % 200 === 0) process.stdout.write(`  price history ${done}/${members.size}\n`);
  if (rows.length < 60) { missing.push(m.sym); return; }
  for (let k = 1; k < rows.length; k++) {
    if (Math.abs(rows[k][4] / rows[k - 1][4] - 1) > MAX_DAILY_MOVE) { corrupt.push(m.sym); return; }
  }
  const S = { sym: m.sym, o: new Float64Array(T).fill(NaN), c: new Float64Array(T).fill(NaN), member: new Uint8Array(T) };
  for (const [d, o, , , c] of rows) { const t = di.get(d); if (t !== undefined) { S.o[t] = o; S.c[t] = c; } }
  for (let t = 0; t < T; t++) S.member[t] = m.months.has(monthOf[t]) ? 1 : 0;
  stocks.push(S);
});
process.stdout.write(`Excluded ${corrupt.length} stocks with a one-day move > ${MAX_DAILY_MOVE * 100}% (bad data, e.g. ${corrupt.slice(0, 8).join(", ")})
`);
process.stdout.write(`Price data for ${stocks.length} of ${members.size} stocks (${((stocks.length / members.size) * 100).toFixed(0)}%). Missing e.g.: ${missing.slice(0, 15).join(", ")}\n`);

// age (days of data so far) and NIFTY 200-day SMA
const age = stocks.map((S) => { const a = new Uint16Array(T); let n = 0; for (let t = 0; t < T; t++) { if (!Number.isNaN(S.c[t])) n++; a[t] = Math.min(n, 65000); } return a; });
const n200 = new Float64Array(T).fill(NaN);
{ let s = 0; for (let t = 0; t < T; t++) { s += NC[t]; if (t >= 200) s -= NC[t - 200]; if (t >= 199) n200[t] = s / 200; } }
const t0 = dates.findIndex((d) => d >= START);
const isMonthEnd = (t) => t + 1 < T && monthOf[t + 1] !== monthOf[t];

// Scores at a month-end t, for eligible stocks
function scoresAt(t) {
  const out = [];
  stocks.forEach((S, i) => {
    if (!S.member[t] || age[i][t] < 260 || !(S.c[t] >= 20)) return;
    // same rule functions as the live monthly screener (src/monthly.js)
    const vol = volatilityAt(S.c, t, 252, 200);
    if (Number.isNaN(vol)) return;
    out.push({ i, m6: momentumAt(S.c, t, 6, 21), m12: momentumAt(S.c, t, 12, 21), vol });
  });
  return out;
}
// cache scores per month-end (shared by all strategies)
const scoreCache = new Map();
const getScores = (t) => scoreCache.get(t) || scoreCache.set(t, scoresAt(t)).get(t);

function pick(kind, p, sc) {
  const valid = sc.filter((s) => !Number.isNaN(s[`m${p.L}`]));
  const rankBy = (arr, key, asc) => { const a = [...arr].sort((x, y) => (asc ? x[key] - y[key] : y[key] - x[key])); a.forEach((s, k) => (s[`_${key}`] = k / a.length)); return a; };
  if (kind === "mom") return rankBy(valid, `m${p.L}`, false).slice(0, p.N).map((s) => s.i);
  if (kind === "lowvol") return [...sc].sort((a, b) => a.vol - b.vol).slice(0, p.N).map((s) => s.i);
  if (kind === "combo") {
    // shared with the live screener
    return comboRank(valid.map((s) => ({ i: s.i, mom: s[`m${p.L}`], vol: s.vol })), p.N).map((s) => s.i);
  }
  if (kind === "lvmom") {
    const calm = [...valid].sort((a, b) => a.vol - b.vol).slice(0, Math.ceil(valid.length / 2));
    return calm.sort((a, b) => b[`m${p.L}`] - a[`m${p.L}`]).slice(0, p.N).map((s) => s.i);
  }
  return [];
}

// ---------------------------------------------------------------- engine ---
function run(kind, p) {
  let cash = 1;
  const pos = new Map(); // i -> { sh, last }
  const eq = new Float64Array(T).fill(NaN);
  let pending = null, trades = 0;
  const value = (t) => { let v = cash; for (const [i, q] of pos) { const c = stocks[i].c[t]; if (c > 0) q.last = c; v += q.sh * q.last; } return v; };
  for (let t = t0; t < T; t++) {
    cash *= 1 + CASH_YIELD / 248;
    if (pending) {
      for (const i of [...pos.keys()]) {
        if (pending.has(i)) continue;
        const S = stocks[i], o = S.o[t], pc = S.c[t - 1];
        if (!(o > 0) || (pc > 0 && o <= pc * 0.905)) continue; // cannot sell today
        cash += pos.get(i).sh * o * (1 - SIDE_COST); pos.delete(i); trades++;
      }
      const toBuy = [...pending].filter((i) => !pos.has(i));
      const slot = value(t - 1) / p.N;
      for (const i of toBuy) {
        const S = stocks[i], o = S.o[t], pc = S.c[t - 1];
        if (!(o > 0) || !(pc > 0) || o >= pc * 1.095 || cash < slot * 0.5) continue;
        const amt = Math.min(slot, cash);
        cash -= amt; pos.set(i, { sh: (amt * (1 - SIDE_COST)) / o, last: o }); trades++;
      }
      pending = null;
    }
    eq[t] = value(t);
    if (!isMonthEnd(t)) continue;
    if (p.trend && !(NC[t] > n200[t])) { pending = new Set(); continue; }
    pending = new Set(pick(kind, p, getScores(t)));
  }
  return { eq, trades };
}

function metrics(eq, from, to) {
  let a = -1, b = -1;
  for (let t = 0; t < T; t++) if (!Number.isNaN(eq[t]) && dates[t] >= from && dates[t] <= to) { if (a < 0) a = t; b = t; }
  const yrs = (b - a) / 248;
  const cagr = Math.pow(eq[b] / eq[a], 1 / yrs) - 1;
  let peak = eq[a], dd = 0; const r = [];
  for (let t = a + 1; t <= b; t++) { peak = Math.max(peak, eq[t]); dd = Math.max(dd, 1 - eq[t] / peak); r.push(eq[t] / eq[t - 1] - 1); }
  const mu = r.reduce((x, y) => x + y, 0) / r.length;
  const sd = Math.sqrt(r.reduce((x, y) => x + (y - mu) ** 2, 0) / r.length);
  // worst calendar year
  let worst = Infinity, ys = a;
  for (let t = a + 1; t <= b; t++) if (t === b || dates[t + 1].slice(0, 4) !== dates[t].slice(0, 4)) { worst = Math.min(worst, eq[t] / eq[ys] - 1); ys = t; }
  return { cagr: cagr * 100, dd: dd * 100, sharpe: sd ? (mu / sd) * Math.sqrt(248) : 0, calmar: dd ? cagr / dd : 0, worstYear: worst * 100 };
}
const yearly = (eq) => {
  const out = {}; let s = null;
  for (let t = t0; t < T; t++) { if (s === null) s = eq[t]; if (t + 1 >= T || dates[t + 1].slice(0, 4) !== dates[t].slice(0, 4)) { out[dates[t].slice(0, 4)] = +((eq[t] / s - 1) * 100).toFixed(1); s = eq[t]; } }
  return out;
};

// ------------------------------------------------------------- benchmarks --
const today = dates.at(-1);
const nb = new Float64Array(T).fill(NaN);
for (let t = t0; t < T; t++) nb[t] = NC[t] / NC[t0];
const ew = new Float64Array(T).fill(NaN);
{ let v = 1; for (let t = t0; t < T; t++) { if (t > t0) { let s = 0, n = 0; stocks.forEach((S, i) => { if (S.member[t - 1] && age[i][t - 1] >= 252 && S.c[t] > 0 && S.c[t - 1] > 0) { s += S.c[t] / S.c[t - 1] - 1; n++; } }); if (n) v *= 1 + s / n; } ew[t] = v; } }

const r1 = (x) => +x.toFixed(1), r2 = (x) => +x.toFixed(2);
const row = (name, eq, trades) => {
  const a = metrics(eq, START, TRAIN_END), b = metrics(eq, "2019-01-01", today);
  return { name, a, b, trades, eq };
};
const show = (r) => ({
  strategy: r.name,
  "TRAIN CAGR%": r1(r.a.cagr), "TRAIN maxDD%": r1(r.a.dd), "TRAIN Sharpe": r2(r.a.sharpe),
  "TEST CAGR%": r1(r.b.cagr), "TEST maxDD%": r1(r.b.dd), "TEST Sharpe": r2(r.b.sharpe),
  "TEST worst yr%": r1(r.b.worstYear), "TEST Calmar": r2(r.b.calmar),
});
const bench = [row("NIFTY 50 buy & hold (price index)", nb, 0), row(`Equal-weight top-${UNIVERSE} buy & hold`, ew, 0)];
console.log("\n=== BENCHMARKS ===");
console.table(bench.map(show));

// ------------------------------------------------------------------ grid ---
const grid = [];
for (const trend of [false, true]) {
  for (const L of [6, 12]) for (const N of [10, 20, 30]) grid.push(["mom", { L, N, trend }]);
  for (const N of [10, 20, 30]) grid.push(["lowvol", { L: 12, N, trend }]);
  for (const L of [6, 12]) for (const N of [10, 20, 30]) grid.push(["combo", { L, N, trend }]);
  for (const L of [6, 12]) for (const N of [10, 20, 30]) grid.push(["lvmom", { L, N, trend }]);
}
const results = grid.map(([kind, p]) => {
  const { eq, trades } = run(kind, p);
  const name = `${kind}${kind === "lowvol" ? "" : ` ${p.L}m`} top${p.N}${p.trend ? " +trend" : ""}`;
  return { ...row(name, eq, trades), kind, p };
});

// Choose on TRAIN Sharpe (risk-adjusted), report TEST
results.sort((a, b) => b.a.sharpe - a.a.sharpe);
console.log(`\n=== ALL ${results.length} STRATEGIES, sorted by TRAIN Sharpe (risk-adjusted), with unseen TEST ===`);
console.table(results.map(show));
const beatN = results.filter((r) => r.b.sharpe > bench[0].b.sharpe && r.b.cagr > bench[0].b.cagr).length;
console.log(`Beat NIFTY on BOTH return and Sharpe in TEST: ${beatN} of ${results.length}`);

// Best per family (by TRAIN Sharpe) -> calendar years
const famBest = ["mom", "lowvol", "combo", "lvmom"].map((k) => results.find((r) => r.kind === k));
console.log("\n=== BEST OF EACH FAMILY (chosen on TRAIN): CALENDAR-YEAR RETURNS % ===");
const yt = {};
for (const r of [...bench, ...famBest]) yt[r.name.slice(0, 40)] = yearly(r.eq);
console.table(yt);
process.exit(0);
