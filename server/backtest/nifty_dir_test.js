// server/backtest/nifty_dir_test.js
// Does a NIFTY-direction filter improve the live short picks?
// Same picks as the live 09:30 and 13:00 rules (F&O, news factors, ex-date
// skip, 13:00 below VWAP + results only). Entry at the pick price, stop fixed,
// exit 15:15, ~0.1% costs. Filters only SKIP days; they never change the stock.
//   niftyDay  : NIFTY % vs yesterday's close at the scan time
//   niftyOpen : NIFTY % since today's 09:15 open at the scan time
// Judged on both halves: Dec 2022-Nov 2024 and Dec 2024-Nov 2026, and on
// whether neighbouring thresholds agree.
//
// Usage: node --max-old-space-size=4096 backtest/nifty_dir_test.js

import { loadData, toMin, COST_PCT } from "./lib.js";
import { boardMeetingsIn, corporateActionsIn } from "./newsdata.js";

const ymd = (d) => d.toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
const SQ = toMin("15:15");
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
    const nb = nifty.bars.get(date) || [];
    const nPrev = nifty.daily.get(pd);
    for (const [time, rule] of Object.entries(SLOTS)) {
      const scan = toMin(time);
      const nClosed = nb.filter((b) => b.t + 5 <= scan);
      if (!nClosed.length || !nPrev) continue;
      const nLast = nClosed.at(-1).c;
      const niftyDay = ((nLast - nPrev) / nPrev) * 100;
      const niftyOpen = ((nLast - nClosed[0].o) / nClosed[0].o) * 100;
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
      if (!pick || pick.fut.length < 3) continue;
      const stop = pick.ltp * (1 + rule.sl / 100);
      let exit = pick.fut.at(-1).c;
      for (const b of pick.fut) if (b.h >= stop) { exit = stop; break; }
      const net = ((pick.ltp - exit) / pick.ltp) * 100 - COST_PCT;
      trades[time].push({ date, net, niftyDay, niftyOpen, results: pick.results });
    }
  }
  process.stdout.write(`year ${y} done\n`);
}

const FILTERS = [
  ["no filter (live rule)", () => true],
  ["NIFTY red vs yesterday (<0)", (t) => t.niftyDay < 0],
  ["NIFTY < -0.25% vs yesterday", (t) => t.niftyDay < -0.25],
  ["NIFTY < -0.5% vs yesterday", (t) => t.niftyDay < -0.5],
  ["skip if NIFTY > +0.25% vs yesterday", (t) => t.niftyDay <= 0.25],
  ["skip if NIFTY > +0.5% vs yesterday", (t) => t.niftyDay <= 0.5],
  ["NIFTY falling since 9:15 (<0)", (t) => t.niftyOpen < 0],
  ["NIFTY < -0.1% since 9:15", (t) => t.niftyOpen < -0.1],
  ["NIFTY < -0.25% since 9:15", (t) => t.niftyOpen < -0.25],
  ["skip if NIFTY > +0.1% since 9:15", (t) => t.niftyOpen <= 0.1],
  ["skip if NIFTY > +0.25% since 9:15", (t) => t.niftyOpen <= 0.25],
  ["red vs yesterday AND falling since 9:15", (t) => t.niftyDay < 0 && t.niftyOpen < 0],
  ["skip only if green AND rising since 9:15", (t) => !(t.niftyDay > 0 && t.niftyOpen > 0)],
];

const sum = (a) => a.reduce((x, y) => x + y, 0);
for (const [time, list] of Object.entries(trades)) {
  const rows = FILTERS.map(([name, fn]) => {
    const kept = list.filter(fn), dropped = list.filter((t) => !fn(t));
    const A = kept.filter((t) => t.date < "2024-12-01").map((t) => t.net);
    const B = kept.filter((t) => t.date >= "2024-12-01").map((t) => t.net);
    const all = [...A, ...B];
    const g = sum(all.filter((x) => x > 0)), l = -sum(all.filter((x) => x < 0));
    const yrs = {};
    for (const t of kept) yrs[t.date.slice(0, 4)] = (yrs[t.date.slice(0, 4)] || 0) + t.net;
    return {
      filter: name, trades: all.length,
      "Dec22-Nov24": +sum(A).toFixed(1), "Dec24-Nov26": +sum(B).toFixed(1), "4y %": +sum(all).toFixed(1),
      "avg %": +(sum(all) / Math.max(1, all.length)).toFixed(3), PF: +(l ? g / l : 0).toFixed(2),
      "skipped days %": +sum(dropped.map((t) => t.net)).toFixed(1),
      "yrs +": `${Object.values(yrs).filter((v) => v > 0).length}/${Object.keys(yrs).length}`,
    };
  });
  console.log(`\n=== ${time} pick (${list.length} trades) ===`);
  console.table(rows);
  // Results-driven vs normal picks on red / green NIFTY (09:30 only has both)
  if (time === "09:30") {
    const grp = (f) => { const k = list.filter(f); return `${k.length} trades, ${sum(k.map((t) => t.net)).toFixed(1)}%`; };
    console.log("results pick, NIFTY red :", grp((t) => t.results && t.niftyDay < 0));
    console.log("results pick, NIFTY green:", grp((t) => t.results && t.niftyDay >= 0));
    console.log("normal pick,  NIFTY red :", grp((t) => !t.results && t.niftyDay < 0));
    console.log("normal pick,  NIFTY green:", grp((t) => !t.results && t.niftyDay >= 0));
  }
}
process.exit(0);
