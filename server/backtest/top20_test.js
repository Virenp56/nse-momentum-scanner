// server/backtest/top20_test.js: does NSE's top-20 losers list ever hide the pick?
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
      // rank of every F&O stock by % fall (what NSE's losers list is sorted by)
      const allMoves = [];
      for (const s2 of usable) { const b2 = data.get(s2).bars.get(date), pv2 = data.get(s2).daily.get(pd); if (!b2 || !pv2) continue; const c2 = b2.filter((b) => b.t + 5 <= scan); if (!c2.length) continue; allMoves.push({ s: s2, p: ((c2.at(-1).c - pv2) / pv2) * 100 }); }
      allMoves.sort((a, b) => a.p - b.p);
      // live order: results-driven losers first, then the rest (13:00: results only)
      const ordered = rule.resultsOnly ? cands.filter((c) => c.results) : [...cands.filter((c) => c.results), ...cands.filter((c) => !c.results)];
      const ranks = ordered.slice(0, 3).filter((c) => c.fut.length >= 3).map((c) => ({ s: c.s, P: c.ltp, fut: c.fut, results: c.results }));
      if (ranks.length) picks[time].push({ date, ranks, sl: rule.sl, pos: ranks.map((r) => allMoves.findIndex((m) => m.s === r.s) + 1), inBand: cands.length, top20: allMoves.slice(0, 20).map((m) => m.s), cands: ordered.map((c) => c.s) });
    }
  }
  process.stdout.write(`year ${y} done\n`);
}



function trade(r, sl) {
  let fi = -1;
  for (let i = 0; i < 2; i++) if (r.fut[i].h >= r.P) { fi = i; break; }
  if (fi < 0) return null;
  const stop = r.P * (1 + sl / 100);
  for (let i = fi; i < r.fut.length; i++) if (r.fut[i].h >= stop) return -sl - COST_PCT;
  return ((r.P - r.fut.at(-1).c) / r.P) * 100 - COST_PCT;
}
for (const [time, days] of Object.entries(picks)) {
  // Full list (Upstox, all F&O) vs NSE top-20: on days the top-20 list hides
  // a pick, the live app takes the next visible stock in the same order.
  const res = { full: [], top20: [] };
  for (const d of days) {
    const nPicks = time === "13:00" ? 2 : 1;
    const full = d.ranks.slice(0, nPicks);
    const vis = d.ranks.filter((r, i) => d.pos[i] <= 20).slice(0, nPicks);
    for (const r of full) { const n = trade(r, d.sl); if (n != null) res.full.push({ date: d.date, n }); }
    for (const r of vis) { const n = trade(r, d.sl); if (n != null) res.top20.push({ date: d.date, n }); }
  }
  const sm = (a) => a.reduce((x, y) => x + y.n, 0);
  for (const k of ["full", "top20"]) {
    const A = res[k].filter((x) => x.date < "2024-12-01"), B = res[k].filter((x) => x.date >= "2024-12-01");
    console.log(`${time} ${k === "full" ? "ALL F&O (Upstox)" : "NSE top-20 only "}: ${res[k].length} trades, Dec22-Nov24 ${sm(A).toFixed(1)}%, Dec24-Nov26 ${sm(B).toFixed(1)}%, 4y ${sm(res[k]).toFixed(1)}%`);
  }
  const hidden = days.filter((d) => d.pos[0] > 20);
  // what the live app would pick instead: first of the live order that is in the top 20
  const changed = days.filter((d) => d.pos[0] > 20);
  const wouldPick = changed.map((d) => d.cands.find((c) => d.top20.includes(c)) || "none");
  console.log(`\n=== ${time}: ${days.length} days with a pick ===`);
  console.log(`days where more than 20 F&O stocks were in the 3-9.5% band: ${days.filter((d) => d.inBand > 20).length}`);
  console.log(`days where the tested pick was OUTSIDE the top 20 losers (live app would miss it): ${hidden.length} (${(hidden.length / days.length * 100).toFixed(1)}%)`);
  console.log(`  of those, the live app picks a different stock: ${wouldPick.filter((x) => x !== "none").length}, no pick: ${wouldPick.filter((x) => x === "none").length}`);
  console.log(`  positions of the hidden picks: ${hidden.map((d) => `${d.date} #${d.pos[0]}`).slice(0, 15).join(", ")}${hidden.length > 15 ? " ..." : ""}`);
  const p2 = days.filter((d) => d.pos[1] > 20).length;
  if (time === "13:00") console.log(`2nd pick outside the top 20: ${p2} days`);
}
process.exit(0);
