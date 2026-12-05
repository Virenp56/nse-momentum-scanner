// server/backtest/nostop_target_test.js
// What if there is NO stop-loss and the trade only books profit at a target
// (e.g. 0.5%), otherwise exits at 15:15? Compared with the live rules
// (stop 0.75% at 09:30 / 1.5% at 13:00, no target).
// Same picks as the live 09:30 and 13:00 rules. Entry at the pick price,
// ~0.1% costs. If one 5-minute bar touches both stop and target, the stop is
// assumed first (conservative). Reports tail risk too: worst trade and the
// deepest drawdown of the running total, because without a stop one bad day
// is not capped.
//
// Usage: node --max-old-space-size=4096 backtest/nostop_target_test.js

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
      const pick = rule.resultsOnly ? cands.find((c) => c.results) : cands.find((c) => c.results) || cands[0];
      if (pick && pick.fut.length >= 3) picks[time].push({ date, P: pick.ltp, fut: pick.fut, sl: rule.sl });
    }
  }
  process.stdout.write(`year ${y} done\n`);
}

// Short trade at P. sl / tgt in % (null = none). Returns { net, hit }.
function trade(t, sl, tgt) {
  const stop = sl ? t.P * (1 + sl / 100) : Infinity;
  const target = tgt ? t.P * (1 - tgt / 100) : -Infinity;
  for (const b of t.fut) {
    if (b.h >= stop) return { net: -sl - COST_PCT, hit: "stop" };
    if (b.l <= target) return { net: tgt - COST_PCT, hit: "target" };
  }
  return { net: ((t.P - t.fut.at(-1).c) / t.P) * 100 - COST_PCT, hit: "close" };
}

const sum = (a) => a.reduce((x, y) => x + y, 0);
for (const [time, list] of Object.entries(picks)) {
  const sl = list[0].sl;
  const VARIANTS = [
    [`CURRENT: stop ${sl}%, no target`, sl, null],
    ["no stop, target 0.5%", null, 0.5],
    ["no stop, target 0.3%", null, 0.3],
    ["no stop, target 0.75%", null, 0.75],
    ["no stop, target 1%", null, 1.0],
    ["no stop, no target (hold to 15:15)", null, null],
    [`stop ${sl}% + target 0.5%`, sl, 0.5],
  ];
  const rows = VARIANTS.map(([name, s, g]) => {
    const r = list.map((t) => ({ date: t.date, ...trade(t, s, g) }));
    const A = r.filter((x) => x.date < "2024-12-01").map((x) => x.net), B = r.filter((x) => x.date >= "2024-12-01").map((x) => x.net);
    const all = r.map((x) => x.net);
    const gains = sum(all.filter((x) => x > 0)), losses = -sum(all.filter((x) => x < 0));
    let run = 0, peak = 0, dd = 0;
    for (const x of all) { run += x; peak = Math.max(peak, run); dd = Math.min(dd, run - peak); }
    return {
      rule: name,
      "Dec22-Nov24": +sum(A).toFixed(1), "Dec24-Nov26": +sum(B).toFixed(1), "4y %": +sum(all).toFixed(1),
      "win %": Math.round((all.filter((x) => x > 0).length / all.length) * 100),
      "target hit %": g ? Math.round((r.filter((x) => x.hit === "target").length / r.length) * 100) : "-",
      PF: +(losses ? gains / losses : 0).toFixed(2),
      "worst trade %": +Math.min(...all).toFixed(1),
      "max drawdown %": +dd.toFixed(1),
    };
  });
  console.log(`\n=== ${time} pick (${list.length} trades over 4 years) ===`);
  console.table(rows);
}
process.exit(0);
