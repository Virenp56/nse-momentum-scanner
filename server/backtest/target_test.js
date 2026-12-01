// server/backtest/target_test.js
// For the LIVE 09:30 and 13:00 picks: how often does the stock move at least
// X% in the trade's favour, and what if the trade takes profit at X%?
// Same picks as the live rules (F&O, news factors), ~0.1% costs, 4 years.
//
// Usage: node --max-old-space-size=4096 backtest/target_test.js

import { loadData, toMin, COST_PCT } from "./lib.js";
import { boardMeetingsIn, corporateActionsIn } from "./newsdata.js";

const ymd = (d) => d.toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
const SQ = toMin("15:15");
const TARGETS = [0, 0.5, 0.75, 1.0, 1.5]; // 0 = no target (live)
// Live slot rules (see SLOT_STRATEGIES in src/strategyConfig.js)
const SLOTS = {
  "09:30": { sl: 0.75, resultsOnly: false, vwap: false },
  "13:00": { sl: 1.5, resultsOnly: true, vwap: true },
};

const trades = { "09:30": [], "13:00": [] };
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
        if (acts.some((a) => a.s === s && a.d === date)) continue; // ex-date today
        let pv = 0, vol = 0;
        for (const b of closed) { pv += ((b.h + b.l + b.c) / 3) * b.v; vol += b.v; }
        if (rule.vwap && !(ltp < pv / vol)) continue;
        const results = meet.some((m) => m.s === s && m.results && (m.d === date || m.d === pd));
        cands.push({ s, p, ltp, results, fut: bars.filter((b) => b.t >= scan && b.t < SQ) });
      }
      cands.sort((a, b) => a.p - b.p);
      const pick = rule.resultsOnly ? cands.find((c) => c.results) : cands.find((c) => c.results) || cands[0];
      if (!pick || !pick.fut.length) continue;
      // short trade path: favourable = price falling
      const e = pick.ltp, stopPx = e * (1 + rule.sl / 100);
      let mfeBeforeStop = 0, stopped = false, mfeDay = 0;
      for (const b of pick.fut) {
        const fav = ((e - b.l) / e) * 100;
        mfeDay = Math.max(mfeDay, fav);
        if (!stopped) {
          if (b.h >= stopPx) stopped = true; // stop first inside a bar (conservative)
          else mfeBeforeStop = Math.max(mfeBeforeStop, fav);
        }
      }
      const res = {};
      for (const T of TARGETS) {
        let g = null;
        for (const b of pick.fut) {
          if (b.h >= stopPx) { g = -rule.sl; break; }
          if (T && ((e - b.l) / e) * 100 >= T) { g = T; break; }
        }
        if (g === null) g = ((e - pick.fut.at(-1).c) / e) * 100;
        res[T] = g - COST_PCT;
      }
      trades[time].push({ date, mfeBeforeStop, mfeDay, res, results: pick.results });
    }
  }
  process.stdout.write(`year ${y} done\n`);
}

for (const [time, list] of Object.entries(trades)) {
  const n = list.length;
  const pct = (k) => +((k / n) * 100).toFixed(1);
  console.log(`\n=== ${time} pick (${n} trades, stop ${SLOTS[time].sl}%) ===`);
  console.table([0.5, 0.75, 1.0].map((x) => ({
    "moved in favour by": `${x}%`,
    "before the stop (% of trades)": pct(list.filter((t) => t.mfeBeforeStop >= x).length),
    "at any time to 15:15 (% of trades)": pct(list.filter((t) => t.mfeDay >= x).length),
  })));
  const half = (t) => (t.date < "2024-12-01" ? "A" : "B");
  console.table(TARGETS.map((T) => {
    const all = list.map((t) => t.res[T]);
    const A = list.filter((t) => half(t) === "A").map((t) => t.res[T]);
    const B = list.filter((t) => half(t) === "B").map((t) => t.res[T]);
    const sum = (a) => a.reduce((x, y) => x + y, 0);
    const g = sum(all.filter((x) => x > 0)), l = -sum(all.filter((x) => x < 0));
    return {
      exit: T ? `target ${T}%` : "no target (live)",
      "win %": +((all.filter((x) => x > 0).length / n) * 100).toFixed(1),
      "Dec22-Nov24": +sum(A).toFixed(1), "Dec24-Nov26": +sum(B).toFixed(1), "4y net %": +sum(all).toFixed(1),
      "avg/trade %": +(sum(all) / n).toFixed(3), PF: +(l ? g / l : 0).toFixed(2),
    };
  }));
}
process.exit(0);
