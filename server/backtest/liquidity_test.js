// server/backtest/liquidity_test.js (size check: can a position fill?)
// Is the SECOND stock in the live ranking as good as the first?
// Same rules and order as the app: 09:30 results-driven F&O losers first,
// then the biggest losers; 13:00 results-only, below VWAP. Each pick traded
// as the card says: limit at the pick price valid 10 min (else no trade),
// stop 0.75% / 1.5%, exit 15:15, ~0.1% costs.
//
// Usage: node --max-old-space-size=4096 backtest/second_pick_test.js

import { loadData, toMin, COST_PCT } from "./lib.js";
import { boardMeetingsIn, corporateActionsIn } from "./newsdata.js";

const ymd = (d) => d.toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
const SQ = toMin("15:15");
const SLOTS = {
  "09:30": { sl: 0.75, resultsOnly: false, vwap: false },
  "13:00": { sl: 1.5, resultsOnly: true, vwap: true },
};

const picks = { "09:30": [], "13:00": [] };
const today = new Date(ymd(new Date(Date.now() + 19800000)));
for (let y = 0; y < 4; y++) {
  const end = new Date(today);
  end.setUTCDate(end.getUTCDate() - 365 * (3 - y));
  if (y < 3) end.setUTCDate(end.getUTCDate() - 1);
  const endDate = ymd(end);
  const { data, nifty, usable, tradingDays } = await loadData(y < 3 ? 364 : 365, { endDate, withDelivery: false });
  const allDaily = [...nifty.daily.keys()].sort();
  const months = [...new Set(tradingDays.flatMap((d) => [addDays(d, -7).slice(0, 7), d.slice(0, 7)]))];
  const meet = (await Promise.all(months.map(boardMeetingsIn))).flat();
  const acts = (await Promise.all(months.map(corporateActionsIn))).flat();
  for (const date of tradingDays) {
    if (date > endDate) continue;
    const pd = allDaily.filter((x) => x < date).at(-1);
    for (const [time, rule] of Object.entries(SLOTS)) {
      const scan = toMin(time);
      const cands = [];
      for (const s of usable) {
        const bars = data.get(s).bars.get(date), prev = data.get(s).daily.get(pd);
        if (!bars || !prev) continue;
        const closed = bars.filter((b) => b.t + 5 <= scan);
        if (!closed.length) continue;
        const ltp = closed.at(-1).c, p = ((ltp - prev) / prev) * 100;
        const turn = (closed.reduce((a, b) => a + b.v, 0) * ltp) / 1e7;
        if (-p < 3 || -p > 9.5 || turn < 5) continue;
        if (acts.some((a) => a.s === s && a.d === date)) continue;
        let pv = 0, vol = 0;
        for (const b of closed) { pv += ((b.h + b.l + b.c) / 3) * b.v; vol += b.v; }
        if (rule.vwap && !(ltp < pv / vol)) continue;
        const results = meet.some((m) => m.s === s && m.results && (m.d === date || m.d === pd));
        cands.push({ s, p, ltp, results, fut: bars.filter((b) => b.t >= scan && b.t < SQ) });
      }
      cands.sort((a, b) => a.p - b.p);
      // live order: results-driven losers first, then the rest (13:00: results only)
      const ordered = rule.resultsOnly ? cands.filter((c) => c.results) : [...cands.filter((c) => c.results), ...cands.filter((c) => !c.results)];
      const ranks = ordered.slice(0, 3).filter((c) => c.fut.length >= 3).map((c) => ({ s: c.s, P: c.ltp, fut: c.fut, results: c.results }));
      if (ranks.length) picks[time].push({ date, ranks, sl: rule.sl });
    }
  }
  process.stdout.write(`year ${y} done\n`);
}



// For each #1 pick: traded value (Rs) in the 10-min entry window (2 candles)
// and in the candle where the stop is hit; position size as a share of it.
const POS = [10e5, 25e5, 50e5]; // position in Rs: 10L, 25L, 50L
const pct = (a, q) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(q * (s.length - 1))]; };
const cr = (v) => (v / 1e7).toFixed(2) + " Cr";
for (const [time, days] of Object.entries(picks)) {
  const win = [], stopVal = [];
  for (const d of days) {
    const r = d.ranks[0];
    win.push(r.fut.slice(0, 2).reduce((a, b) => a + b.v * b.c, 0));
    const stop = r.P * (1 + d.sl / 100);
    const sb = r.fut.find((b) => b.h >= stop);
    if (sb) stopVal.push(sb.v * sb.c);
  }
  console.log(`\n=== ${time} #1 pick, ${days.length} days ===`);
  console.log(`Traded value in the 10-min entry window: median ${cr(pct(win, 0.5))}, 25th pct ${cr(pct(win, 0.25))}, 10th pct ${cr(pct(win, 0.1))}, lowest ${cr(pct(win, 0))}`);
  console.log(`Traded value in the stop candle (5 min): median ${cr(pct(stopVal, 0.5))}, 10th pct ${cr(pct(stopVal, 0.1))}`);
  console.table(POS.map((p) => ({
    position: `Rs ${p / 1e5}L`,
    "median % of entry window": +(p / pct(win, 0.5) * 100).toFixed(1),
    "days >10% of window": `${Math.round(win.filter((w) => p > 0.1 * w).length / win.length * 100)}%`,
    "days >20% of window": `${Math.round(win.filter((w) => p > 0.2 * w).length / win.length * 100)}%`,
    "median % of stop candle": +(p / pct(stopVal, 0.5) * 100).toFixed(1),
    "stop days >20% of candle": `${Math.round(stopVal.filter((w) => p > 0.2 * w).length / stopVal.length * 100)}%`,
  })));
}
process.exit(0);
