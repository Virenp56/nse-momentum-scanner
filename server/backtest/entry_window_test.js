// server/backtest/entry_window_test.js
// What if the trade is entered up to 10 minutes after the pick?
// Same picks as the live 09:30 and 13:00 rules (F&O, news factors). The stop
// stays at the price shown on the card (pick price +stop%); exit 15:15;
// ~0.1% costs. Scenarios:
//   at pick price      : the backtest assumption (fill at the scan price P)
//   market +5 / +10 min: sell at the next bar's open / the bar after
//   limit at P         : sell only if price trades back up to P within 10 min
//   limit at P-x%      : sell if price trades at or above P*(1-x) within 10 min
//   zone x%            : market sell at +5 min only if price is within
//                        [P*(1-x), stop); otherwise skip the trade
//
// Usage: node --max-old-space-size=4096 backtest/entry_window_test.js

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

// Short trade from bar index `from` at price `e`, stop fixed at the card's stop
function shortTrade(fut, from, e, stopPx) {
  if (e >= stopPx) return null; // would be stopped immediately
  for (let i = from; i < fut.length; i++) {
    const b = fut[i];
    if (b.h >= stopPx) return ((e - stopPx) / e) * 100 - COST_PCT;
  }
  return ((e - fut.at(-1).c) / e) * 100 - COST_PCT;
}

const scenarios = {
  "at pick price (backtest)": (t, stop) => shortTrade(t.fut, 0, t.P, stop),
  "market at +5 min": (t, stop) => shortTrade(t.fut, 1, t.fut[1].o, stop),
  "market at +10 min": (t, stop) => shortTrade(t.fut, 2, t.fut[2].o, stop),
  ...Object.fromEntries([0, 0.1, 0.2, 0.3].map((x) => [`limit sell at P-${x}% within 10 min`, (t, stop) => {
    const lim = t.P * (1 - x / 100);
    for (let i = 0; i < 2; i++) {
      const b = t.fut[i];
      // filled at the limit price (no credit for gap-ups); if the same bar also
      // reaches the stop, shortTrade counts it as a stop-loss (worst case)
      if (b.h >= lim) return shortTrade(t.fut, i, lim, stop);
    }
    return null; // not filled
  }])),
  ...Object.fromEntries([0.2, 0.3, 0.5].map((x) => [`zone: +5 min only if price >= P-${x}%`, (t, stop) => {
    const e = t.fut[1].o;
    return e >= t.P * (1 - x / 100) ? shortTrade(t.fut, 1, e, stop) : null;
  }])),
};

for (const [time, list] of Object.entries(picks)) {
  const rows = Object.entries(scenarios).map(([name, fn]) => {
    const A = [], B = [];
    let skipped = 0;
    for (const t of list) {
      const r = fn(t, t.P * (1 + t.sl / 100));
      if (r === null) { skipped++; continue; }
      (t.date < "2024-12-01" ? A : B).push(r);
    }
    const sum = (a) => a.reduce((x, y) => x + y, 0);
    const all = [...A, ...B];
    const g = sum(all.filter((x) => x > 0)), l = -sum(all.filter((x) => x < 0));
    return {
      entry: name, trades: all.length, skipped,
      "Dec22-Nov24": +sum(A).toFixed(1), "Dec24-Nov26": +sum(B).toFixed(1), "4y net %": +sum(all).toFixed(1),
      "avg/trade %": +(sum(all) / Math.max(1, all.length)).toFixed(3), PF: +(l ? g / l : 0).toFixed(2),
    };
  });
  console.log(`\n=== ${time} pick (${list.length} days with a pick, stop ${list[0]?.sl}%) ===`);
  console.table(rows);
}
process.exit(0);
