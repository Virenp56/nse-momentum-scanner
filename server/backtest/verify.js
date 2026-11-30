// server/backtest/verify.js
// Robustness check of ONE hypothesis found by search.js:
//   "At ~09:30 short the biggest F&O loser (down 3-10%), stop 0.75%, no
//    target, hold to 15:15."
// Tested on 4 years including Dec 2022 - Nov 2023, which no search has seen,
// plus nearby variants (time, move band, stop, target, NIFTY filter).
//
// Usage: node --max-old-space-size=4096 backtest/verify.js

import { loadData, toMin, COST_PCT } from "./lib.js";

const ymd = (d) => d.toISOString().slice(0, 10);
const SQUARE_OFF = toMin("15:15");

const VARIANTS = [];
for (const time of ["09:30", "09:45", "10:00"])
  for (const [lo, hi] of [[3, 10], [2, 10], [4, 10], [3, 6]])
    for (const sl of [0.5, 0.75, 1, 1.5])
      for (const tgt of [0, 2])
        for (const nifty of [null, 0]) VARIANTS.push({ time, lo, hi, sl, tgt, nifty });
const isBase = (v) => v.time === "09:30" && v.lo === 3 && v.hi === 10 && v.sl === 0.75 && v.tgt === 0 && v.nifty === null;

const YEARS = 4; // Y0 = Dec 2022 - Nov 2023 (untouched) ... Y3 = Dec 2025 - Nov 2026
const res = VARIANTS.map(() => Array.from({ length: YEARS }, () => ({ n: 0, net: 0, pos: 0, neg: 0, gross: 0 })));
const slip = { n: 0, gapDown: 0 };

function trade(c, scanMin, v) {
  const e = c.ltp;
  const fut = c.bars.filter((b) => b.t >= scanMin && b.t < SQUARE_OFF);
  if (!fut.length) return null;
  const stop = e * (1 + v.sl / 100);
  const tgt = v.tgt ? e * (1 - v.tgt / 100) : null;
  for (const b of fut) {
    if (b.h >= stop) return -v.sl;
    if (tgt !== null && b.l <= tgt) return v.tgt;
  }
  return ((e - fut.at(-1).c) / e) * 100;
}

const today = new Date(ymd(new Date(Date.now() + 19800000)));
for (let y = 0; y < YEARS; y++) {
  const end = new Date(today);
  end.setUTCDate(end.getUTCDate() - 365 * (YEARS - 1 - y));
  if (y < YEARS - 1) end.setUTCDate(end.getUTCDate() - 1);
  const endDate = ymd(end);
  const { data, nifty, usable, tradingDays } = await loadData(y < YEARS - 1 ? 364 : 365, { endDate, withDelivery: false });
  const allDaily = [...nifty.daily.keys()].sort();
  for (const date of tradingDays) {
    if (date > endDate) continue;
    const pd = allDaily.filter((d) => d < date).at(-1);
    const nPrev = nifty.daily.get(pd);
    const nBars = nifty.bars.get(date) || [];
    const lists = {};
    for (const time of ["09:30", "09:45", "10:00"]) {
      const m = toMin(time);
      const nLast = nBars.filter((b) => b.t + 5 <= m).at(-1)?.c;
      const rows = [];
      for (const s of usable) {
        const bars = data.get(s).bars.get(date);
        const prev = data.get(s).daily.get(pd);
        if (!bars || !prev) continue;
        const closed = bars.filter((b) => b.t + 5 <= m);
        if (!closed.length) continue;
        const vol = closed.reduce((a, b) => a + b.v, 0);
        const ltp = closed.at(-1).c;
        if ((vol * ltp) / 1e7 < 5) continue; // liquidity floor
        rows.push({ s, ltp, bars, p: ((ltp - prev) / prev) * 100, gap: ((bars[0].o - prev) / prev) * 100 });
      }
      lists[time] = {
        m, niftyP: nLast && nPrev ? ((nLast - nPrev) / nPrev) * 100 : 0,
        losers: rows.filter((r) => r.p < 0).sort((a, b) => a.p - b.p).slice(0, 20),
      };
    }
    VARIANTS.forEach((v, vi) => {
      const L = lists[v.time];
      if (v.nifty !== null && -L.niftyP < v.nifty) return; // NIFTY must also be down
      const pick = L.losers.find((r) => -r.p >= v.lo && -r.p <= v.hi);
      if (!pick) return;
      const g = trade(pick, L.m, v);
      if (g === null) return;
      const net = g - COST_PCT;
      const R = res[vi][y];
      R.n++; R.net += net; R.gross += g;
      if (net > 0) R.pos += net; else R.neg -= net;
      if (isBase(v)) { slip.n++; if (pick.gap < -1) slip.gapDown++; }
    });
  }
  process.stdout.write(`Year ${y} (${tradingDays[0]}..${endDate}) done\n`);
}

const r1 = (x) => +x.toFixed(1);
const rows = VARIANTS.map((v, vi) => {
  const R = res[vi];
  const tot = R.reduce((a, r) => ({ n: a.n + r.n, net: a.net + r.net, pos: a.pos + r.pos, neg: a.neg + r.neg }), { n: 0, net: 0, pos: 0, neg: 0 });
  return {
    variant: `${v.time} move ${v.lo}-${v.hi}% SL ${v.sl}% ${v.tgt ? "T " + v.tgt + "%" : "no T"}${v.nifty === null ? "" : " NIFTY red"}${isBase(v) ? "  <== hypothesis" : ""}`,
    "Y0 22-23 (untouched)": r1(R[0].net), "Y1 23-24": r1(R[1].net), "Y2 24-25": r1(R[2].net), "Y3 25-26": r1(R[3].net),
    "4y net": r1(tot.net), "4y PF": +(tot.pos / Math.max(tot.neg, 1e-9)).toFixed(2), trades: tot.n,
    "yrs +ve": R.filter((r) => r.net > 0).length,
  };
});

const base = rows[VARIANTS.findIndex(isBase)];
console.log("\n=== HYPOTHESIS ===");
console.table([base]);
console.log(`Untouched year Y0 result for the hypothesis: ${base["Y0 22-23 (untouched)"]}%`);
console.log(`Picks that had gapped down >1% at the open: ${slip.gapDown} of ${slip.n}`);

console.log("\n=== ALL NEARBY VARIANTS ===");
console.table(rows);
const y0pos = rows.filter((r) => r["Y0 22-23 (untouched)"] > 0).length;
const all4 = rows.filter((r) => r["yrs +ve"] === 4).length;
console.log(`Variants profitable on untouched Y0: ${y0pos} of ${rows.length}. Profitable in all 4 years: ${all4} of ${rows.length}.`);
process.exit(0);
