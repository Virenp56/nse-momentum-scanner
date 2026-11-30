// server/backtest/search.js
// Brute-force search over scan times, holding periods, exits and entry rules.
//
//   Y1 = Dec 2023 - Nov 2024, Y2 = Dec 2024 - Nov 2025  -> CHOOSE here
//   Y3 = Dec 2025 - Nov 2026                            -> TEST only
//
// One "component" = (family, scan time, entry rule, exit rule): at that time,
// take the best-ranked stock that passes the entry rule (max one per day).
// Components at different times are independent scans, so they can be added
// together into multi-entry strategies.
//
// Usage: node --max-old-space-size=4096 backtest/search.js

import { loadData, toMin, fmtMin, COST_PCT } from "./lib.js";
import { calculateEMA } from "../src/recommendations.js";

const ymd = (d) => d.toISOString().slice(0, 10);

// ------------------------------------------------------------ the grid ----
const TIMES = [];
for (let m = toMin("09:30"); m <= toMin("14:30"); m += 15) TIMES.push(m);
const SQUARE_OFF = toMin("15:15");
const SLS = [0.5, 0.75, 1, 1.5];
const TGTS = [0.5, 0.75, 1, 1.5, 2, 0]; // 0 = no target
const HOLDS = [30, 60, 120, 0]; // minutes; 0 = until 15:15
const NEXIT = SLS.length * TGTS.length * HOLDS.length;

const FAMILIES = [
  { name: "trend-long", list: "g", side: 1, kind: "trend" }, // buy strong gainer
  { name: "trend-short", list: "l", side: -1, kind: "trend" }, // short weak loser
  { name: "fade-gainer-short", list: "g", side: -1, kind: "fade" }, // short stretched gainer
  { name: "fade-loser-long", list: "l", side: 1, kind: "fade" }, // buy stretched loser
];
const ENTRIES = [];
for (const [lo, hi] of [[0.5, 2], [0.5, 4], [0.5, 6], [0.5, 10], [1, 2], [1, 4], [1, 6], [1, 10], [2, 4], [2, 6], [2, 10], [3, 4], [3, 6], [3, 10]])
  for (const nifty of [null, 0, 0.3, 0.6]) // market must agree with trade side by >= this %
    for (const filt of [false, true]) ENTRIES.push({ lo, hi, nifty, filt });

const NT = TIMES.length, NE = ENTRIES.length, NF = FAMILIES.length;
const NCOMP = NF * NT * NE * NEXIT;
const idx = (f, t, e, x) => ((f * NT + t) * NE + e) * NEXIT + x;
const exitOf = (x) => {
  const h = x % HOLDS.length, r = Math.floor(x / HOLDS.length);
  return { sl: SLS[Math.floor(r / TGTS.length)], tgt: TGTS[r % TGTS.length], hold: HOLDS[h] };
};

// per-year accumulators: n, sum net, sum of positive nets, sum of |negative nets|, wins
const YEARS = 3;
const acc = Array.from({ length: YEARS }, () => ({
  n: new Uint16Array(NCOMP), sum: new Float32Array(NCOMP),
  pos: new Float32Array(NCOMP), neg: new Float32Array(NCOMP), win: new Uint16Array(NCOMP),
}));

// ------------------------------------------------- outcomes of one entry --
// Returns Float32Array(NEXIT) of net % returns for entering `side` at c.ltp.
function outcomes(c, side, scanMin) {
  const key = side > 0 ? "_oL" : "_oS";
  if (c[key]) return c[key];
  const e = c.ltp;
  const fut = c.bars.filter((b) => b.t >= scanMin && b.t < SQUARE_OFF);
  const out = new Float32Array(NEXIT);
  if (!fut.length) return (c[key] = out.fill(-COST_PCT));
  const INF = 1e9;
  const slHit = SLS.map((sl) => {
    const stop = e * (1 - (side * sl) / 100);
    const i = fut.findIndex((b) => (side > 0 ? b.l <= stop : b.h >= stop));
    return i < 0 ? INF : i;
  });
  const tgHit = TGTS.map((tg) => {
    if (!tg) return INF;
    const lvl = e * (1 + (side * tg) / 100);
    const i = fut.findIndex((b) => (side > 0 ? b.h >= lvl : b.l <= lvl));
    return i < 0 ? INF : i;
  });
  const holdEnd = HOLDS.map((h) => {
    if (!h) return fut.length - 1;
    let j = -1;
    for (let i = 0; i < fut.length; i++) if (fut[i].t + 5 <= scanMin + h) j = i;
    return Math.max(j, 0);
  });
  for (let x = 0; x < NEXIT; x++) {
    const hI = x % HOLDS.length, r = Math.floor(x / HOLDS.length);
    const sI = Math.floor(r / TGTS.length), tI = r % TGTS.length;
    const s = slHit[sI], tg = tgHit[tI], end = holdEnd[hI];
    let g;
    if (s <= end && s <= tg) g = -SLS[sI]; // stop first (also when same bar)
    else if (tg <= end) g = TGTS[tI];
    else g = (side * (fut[end].c - e) / e) * 100;
    out[x] = g - COST_PCT;
  }
  return (c[key] = out);
}

// ------------------------------------------------------------ one year ----
async function processYear(y, days, endDate) {
  const { data, nifty, usable, tradingDays } = await loadData(days, { endDate, withDelivery: false });
  const allDaily = [...nifty.daily.keys()].sort();
  let nDays = 0;
  for (const date of tradingDays) {
    if (y < YEARS - 1 && date > endDate) continue;
    const pd = allDaily.filter((d) => d < date).at(-1);
    const nPrev = nifty.daily.get(pd);
    const nBars = nifty.bars.get(date) || [];
    nDays++;
    for (let ti = 0; ti < NT; ti++) {
      const m = TIMES[ti];
      const nLast = nBars.filter((b) => b.t + 5 <= m).at(-1)?.c;
      const niftyP = nLast && nPrev ? ((nLast - nPrev) / nPrev) * 100 : 0;
      const rows = [];
      for (const s of usable) {
        const bars = data.get(s).bars.get(date);
        const prev = data.get(s).daily.get(pd);
        if (!bars || !prev) continue;
        const closed = bars.filter((b) => b.t + 5 <= m);
        if (closed.length < 3) continue;
        rows.push({ s, closed, bars, ltp: closed.at(-1).c, p: ((closed.at(-1).c - prev) / prev) * 100 });
      }
      rows.sort((a, b) => b.p - a.p);
      const feat = (r) => {
        let pv = 0, vol = 0;
        for (const b of r.closed) { pv += ((b.h + b.l + b.c) / 3) * b.v; vol += b.v; }
        const vwap = vol > 0 ? pv / vol : r.ltp;
        const closes = r.closed.map((b) => b.c);
        const e9 = calculateEMA(closes, 9), e20 = calculateEMA(closes, 20);
        return { ltp: r.ltp, p: r.p, bars: r.bars, vd: ((r.ltp - vwap) / vwap) * 100, trend: e9 != null && e20 != null ? Math.sign(e9 - e20) : 0, turn: (vol * vwap) / 1e7 };
      };
      const lists = {
        g: rows.filter((r) => r.p > 0).slice(0, 20).map(feat), // ranked biggest gain first
        l: rows.filter((r) => r.p < 0).reverse().slice(0, 20).map(feat), // biggest loss first
      };
      for (let fi = 0; fi < NF; fi++) {
        const F = FAMILIES[fi];
        const listSign = F.list === "g" ? 1 : -1;
        const cands = lists[F.list];
        for (let ei = 0; ei < NE; ei++) {
          const E = ENTRIES[ei];
          if (E.nifty !== null && F.side * niftyP < E.nifty) continue;
          let pick = null;
          for (const c of cands) {
            const move = listSign * c.p;
            if (move < E.lo || move > E.hi || c.turn < 5) continue;
            if (E.filt) {
              if (F.kind === "trend" && !(F.side * c.vd > 0 && F.side * c.trend > 0)) continue;
              if (F.kind === "fade" && !(listSign * c.vd >= 1)) continue;
            }
            pick = c;
            break; // list is ranked: first passing = biggest move
          }
          if (!pick) continue;
          const out = outcomes(pick, F.side, m);
          const base = idx(fi, ti, ei, 0);
          const A = acc[y];
          for (let x = 0; x < NEXIT; x++) {
            const v = out[x], k = base + x;
            A.n[k]++; A.sum[k] += v;
            if (v > 0) { A.pos[k] += v; A.win[k]++; } else A.neg[k] -= v;
          }
        }
      }
    }
  }
  process.stdout.write(`Year ${y + 1}: ${nDays} trading days processed\n`);
}

// ------------------------------------------------------------------- main --
const today = new Date(ymd(new Date(Date.now() + 19800000)));
for (let y = 0; y < YEARS; y++) {
  const end = new Date(today);
  end.setUTCDate(end.getUTCDate() - 365 * (YEARS - 1 - y));
  // shift the edge day so years do not overlap
  if (y < YEARS - 1) end.setUTCDate(end.getUTCDate() - 1);
  await processYear(y, y < YEARS - 1 ? 364 : 365, ymd(end));
}

const stat = (y, k) => {
  const A = acc[y];
  return { n: A.n[k], net: A.sum[k], pf: A.neg[k] ? A.pos[k] / A.neg[k] : A.pos[k] > 0 ? 99 : 0, win: A.n[k] ? A.win[k] / A.n[k] : 0 };
};
const describe = (k) => {
  const x = k % NEXIT, e = Math.floor(k / NEXIT) % NE, t = Math.floor(k / NEXIT / NE) % NT, f = Math.floor(k / NEXIT / NE / NT);
  const E = ENTRIES[e], X = exitOf(x);
  return {
    family: FAMILIES[f].name, time: fmtMin(TIMES[t]),
    entry: `move ${E.lo}-${E.hi}%${E.nifty === null ? "" : ` NIFTY>=${E.nifty}% w/ side`}${E.filt ? " +filter" : ""}`,
    exit: `SL ${X.sl}% ${X.tgt ? `T ${X.tgt}%` : "no T"} ${X.hold ? `hold ${X.hold}m` : "to 15:15"}`,
    f, t,
  };
};
const r1 = (v) => +v.toFixed(1);

// Candidates: >= 60 trades over the two choosing years, profitable in EACH.
const cands = [];
for (let k = 0; k < NCOMP; k++) {
  const a = stat(0, k), b = stat(1, k);
  if (a.n + b.n < 60 || a.net <= 0 || b.net <= 0) continue;
  cands.push({ k, train: a.net + b.net, y1: a.net, y2: b.net, trainN: a.n + b.n, trainPF: (acc[0].pos[k] + acc[1].pos[k]) / Math.max(acc[0].neg[k] + acc[1].neg[k], 1e-9) });
}
cands.sort((p, q) => q.train - p.train);
console.log(`\nComponents searched: ${NCOMP.toLocaleString()}. Profitable in BOTH choosing years (>=60 trades): ${cands.length.toLocaleString()}\n`);

const row = (c) => {
  const d = describe(c.k), te = stat(2, c.k);
  return { family: d.family, time: d.time, entry: d.entry, exit: d.exit, "Y1 net": r1(c.y1), "Y2 net": r1(c.y2), "train PF": +c.trainPF.toFixed(2), "TEST Y3 net": r1(te.net), "TEST PF": +te.pf.toFixed(2), "TEST n": te.n };
};
console.log("=== TOP 25 SINGLE COMPONENTS (chosen on Y1+Y2), WITH UNSEEN Y3 ===");
console.table(cands.slice(0, 25).map(row));

for (const N of [25, 100, 1000]) {
  const s = cands.slice(0, N).map((c) => stat(2, c.k).net).sort((a, b) => a - b);
  if (!s.length) continue;
  console.log(`Top ${N}: ${s.filter((v) => v > 0).length} profitable on Y3, median Y3 net ${r1(s[Math.floor(s.length / 2)])}%`);
}

// Best component per (family, time) -> summary grid
console.log("\n=== BEST COMPONENT PER FAMILY x TIME (chosen on Y1+Y2) ===");
const bestFT = new Map();
for (const c of cands) {
  const d = describe(c.k);
  const key = `${d.f}|${d.t}`;
  if (!bestFT.has(key)) bestFT.set(key, c);
}
const ftRows = [...bestFT.values()].sort((a, b) => b.train - a.train);
console.table(ftRows.slice(0, 30).map(row));

// Multi-entry strategies: greedily add the best (family,time) components by
// TRAIN net (at most one component per time), report train and TEST.
console.log("\n=== MULTI-ENTRY STRATEGIES (greedy on Y1+Y2), WITH UNSEEN Y3 ===");
const usedTimes = new Set();
const chosen = [];
const combos = [];
for (const c of ftRows) {
  const d = describe(c.k);
  if (usedTimes.has(d.t)) continue;
  usedTimes.add(d.t);
  chosen.push(c);
  const sum = (y) => chosen.reduce((a, cc) => a + stat(y, cc.k).net, 0);
  const n = (y) => chosen.reduce((a, cc) => a + stat(y, cc.k).n, 0);
  combos.push({
    entries: chosen.length,
    added: `${d.family} @ ${d.time}`,
    "Y1 net": r1(sum(0)), "Y2 net": r1(sum(1)), "TEST Y3 net": r1(sum(2)), "Y3 trades": n(2),
  });
  if (chosen.length >= 8) break;
}
console.table(combos);

// Reference: the current live strategy as components (trend-long + trend-short
// @ 11:00 and 13:00, move 1-6, NIFTY>=0.3 w/ side, filter, SL1 T0.75 to 15:15)
const eLive = ENTRIES.findIndex((E) => E.lo === 1 && E.hi === 6 && E.nifty === 0.3 && E.filt);
const xLive = (SLS.indexOf(1) * TGTS.length + TGTS.indexOf(0.75)) * HOLDS.length + HOLDS.indexOf(0);
const live = [0, 1].flatMap((f) => [TIMES.indexOf(toMin("11:00")), TIMES.indexOf(toMin("13:00"))].map((t) => idx(f, t, eLive, xLive)));
console.log("\nCurrent live strategy (reference):", [0, 1, 2].map((y) => `Y${y + 1} ${r1(live.reduce((a, k) => a + stat(y, k).net, 0))}%`).join("  "));
process.exit(0);
