// server/backtest/stop_size_test.js: stop-loss size (and optional target) for the live picks (limit entry, exit 15:15)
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



const sum = (a) => a.reduce((x, y) => x + y, 0);
function trade(r, sl, tgt = 0) {
  let fi = -1;
  for (let i = 0; i < 2; i++) if (r.fut[i].h >= r.P) { fi = i; break; }
  if (fi < 0) return null;
  const stop = r.P * (1 + sl / 100), target = tgt ? r.P * (1 - tgt / 100) : -Infinity;
  for (let i = fi; i < r.fut.length; i++) {
    if (r.fut[i].h >= stop) return -sl - COST_PCT; // stop first if a candle touches both
    if (i > fi && r.fut[i].l <= target) return tgt - COST_PCT;
  }
  return ((r.P - r.fut.at(-1).c) / r.P) * 100 - COST_PCT;
}
for (const [time, days] of Object.entries(picks)) {
  const combos = [[0.75, 0], [1.0, 0], [1.5, 0], [1.0, 0.5], [1.0, 0.75], [1.0, 1.0], [0.75, 0.5], [1.5, 0.5]];
  const rows = combos.map(([sl, tgt]) => {
    const r = days.map((d) => ({ date: d.date, n: trade(d.ranks[0], sl, tgt) })).filter((x) => x.n != null);
    const A = r.filter((x) => x.date < "2024-12-01").map((x) => x.n), B = r.filter((x) => x.date >= "2024-12-01").map((x) => x.n);
    const all = r.map((x) => x.n), g = sum(all.filter((v) => v > 0)), l = -sum(all.filter((v) => v < 0));
    let run = 0, peak = 0, dd = 0; for (const v of all) { run += v; peak = Math.max(peak, run); dd = Math.min(dd, run - peak); }
    return { "stop %": sl, "target %": tgt || "none", trades: all.length, "Dec22-Nov24": +sum(A).toFixed(1), "Dec24-Nov26": +sum(B).toFixed(1), "4y %": +sum(all).toFixed(1), "win %": Math.round(all.filter((v) => v > 0).length / all.length * 100), PF: +(l ? g / l : 0).toFixed(2), "max DD %": +dd.toFixed(1) };
  });
  console.log(`\n=== ${time} #1 pick ===`);
  console.table(rows);
}
process.exit(0);
