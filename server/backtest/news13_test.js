// server/backtest/news13_test.js
// Which F&O rule works for a SECOND daily pick at 13:00 (independent of 09:30)?
// Tests shorts on losers and longs on gainers, with the news factors that
// worked at 09:30 (results today / last session, fresh announcements,
// ex-date skip), a few stop sizes, holding to 15:15, ~0.1% costs.
// Judged on both halves: Dec 2022-Nov 2024 and Dec 2024-Nov 2026.
//
// Usage: node --max-old-space-size=4096 backtest/news13_test.js [HH:MM=13:00]

import { loadData, toMin, COST_PCT } from "./lib.js";
import { announcementsIn, boardMeetingsIn, corporateActionsIn } from "./newsdata.js";

const TIME = process.argv[2] || "13:00";
const SCAN = toMin(TIME), SQ = toMin("15:15");
const STOPS = [0.75, 1.0, 1.5];
const ymd = (d) => d.toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };

const days = [];
const today = new Date(ymd(new Date(Date.now() + 19800000)));
for (let y = 0; y < 4; y++) {
  const end = new Date(today);
  end.setUTCDate(end.getUTCDate() - 365 * (3 - y));
  if (y < 3) end.setUTCDate(end.getUTCDate() - 1);
  const endDate = ymd(end);
  const { data, nifty, usable, tradingDays } = await loadData(y < 3 ? 364 : 365, { endDate, withDelivery: false });
  const allDaily = [...nifty.daily.keys()].sort();
  const months = [...new Set(tradingDays.flatMap((d) => [addDays(d, -7).slice(0, 7), d.slice(0, 7)]))];
  const ann = (await Promise.all(months.map(announcementsIn))).flat();
  const meet = (await Promise.all(months.map(boardMeetingsIn))).flat();
  const acts = (await Promise.all(months.map(corporateActionsIn))).flat();
  const annBy = new Map();
  for (const a of ann) (annBy.get(a.s) || annBy.set(a.s, []).get(a.s)).push(a);

  for (const date of tradingDays) {
    if (date > endDate) continue;
    const pd = allDaily.filter((x) => x < date).at(-1);
    const nb = nifty.bars.get(date) || [];
    const nLast = nb.filter((b) => b.t + 5 <= SCAN).at(-1)?.c, nPrev = nifty.daily.get(pd);
    const niftyChg = nLast && nPrev ? ((nLast - nPrev) / nPrev) * 100 : 0;
    const cands = [];
    for (const s of usable) {
      const bars = data.get(s).bars.get(date), prev = data.get(s).daily.get(pd);
      if (!bars || !prev) continue;
      const closed = bars.filter((b) => b.t + 5 <= SCAN);
      if (!closed.length) continue;
      const ltp = closed.at(-1).c, p = ((ltp - prev) / prev) * 100;
      const turn = (closed.reduce((a, b) => a + b.v, 0) * ltp) / 1e7;
      if (Math.abs(p) < 1 || Math.abs(p) > 9.5 || turn < 5) continue;
      let pv = 0, vol = 0;
      for (const b of closed) { pv += ((b.h + b.l + b.c) / 3) * b.v; vol += b.v; }
      const vwap = vol ? pv / vol : ltp;
      const hh = (t) => `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
      const fresh = (annBy.get(s) || []).filter((a) =>
        (a.d === pd && (a.t || "00:00") >= "15:30") || (a.d > pd && a.d < date) || (a.d === date && (a.t || "23:59") <= hh(SCAN)));
      const fut = bars.filter((b) => b.t >= SCAN && b.t < SQ);
      if (!fut.length) continue;
      // outcome per side and stop
      const out = {};
      for (const side of [1, -1]) for (const sl of STOPS) {
        const stop = ltp * (1 - (side * sl) / 100);
        let exit = fut.at(-1).c;
        for (const b of fut) if (side > 0 ? b.l <= stop : b.h >= stop) { exit = stop; break; }
        out[`${side}_${sl}`] = (side * (exit - ltp) / ltp) * 100 - COST_PCT;
      }
      cands.push({
        s, p, vwapSide: Math.sign(ltp - vwap), out,
        results: meet.some((m) => m.s === s && m.results && (m.d === date || m.d === pd)),
        news: fresh.length > 0,
        exToday: acts.some((a) => a.s === s && a.d === date),
      });
    }
    days.push({ date, cands, niftyChg });
  }
  process.stdout.write(`year ${y} done\n`);
}

// ---- rules: side, move band, filters, preference ------------------------------
const rules = [];
for (const side of [-1, 1]) for (const [lo, hi] of [[1, 9.5], [3, 9.5]]) for (const pref of ["none", "results", "resultsOnly", "news", "newsOnly"]) for (const vw of [false, true]) for (const sl of STOPS) {
  rules.push({ side, lo, hi, pref, vw, sl });
}
const name = (r) => `${r.side < 0 ? "SHORT loser" : "BUY gainer"} ${r.lo}-${r.hi}%${r.vw ? " +VWAP side" : ""} ${{ none: "", results: "| prefer results", resultsOnly: "| results only", news: "| prefer news", newsOnly: "| news only" }[r.pref]} SL ${r.sl}%`;

function run(r) {
  const A = [], B = [];
  const yrs = {};
  for (const d of days) {
    let pool = d.cands.filter((c) => r.side * c.p >= r.lo && r.side * c.p <= r.hi && !c.exToday && (!r.vw || c.vwapSide === r.side));
    pool.sort((a, b) => r.side * b.p - r.side * a.p); // biggest move first
    let c;
    if (r.pref === "results") c = pool.find((x) => x.results) || pool[0];
    else if (r.pref === "resultsOnly") c = pool.find((x) => x.results);
    else if (r.pref === "news") c = pool.find((x) => x.news) || pool[0];
    else if (r.pref === "newsOnly") c = pool.find((x) => x.news);
    else c = pool[0];
    if (!c) continue;
    const net = c.out[`${r.side}_${r.sl}`];
    (d.date < "2024-12-01" ? A : B).push(net);
    (yrs[d.date.slice(0, 4)] ||= []).push(net);
  }
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const all = [...A, ...B];
  const g = sum(all.filter((x) => x > 0)), l = -sum(all.filter((x) => x < 0));
  return {
    rule: name(r), A: +sum(A).toFixed(1), B: +sum(B).toFixed(1), total: +sum(all).toFixed(1), n: all.length,
    avg: +(sum(all) / Math.max(1, all.length)).toFixed(3), PF: +(l ? g / l : 0).toFixed(2),
    yrsPos: `${Object.values(yrs).filter((a) => sum(a) > 0).length}/${Object.keys(yrs).length}`,
  };
}

function yearly(r) {
  const out = {};
  for (const d of days) {
    let pool = d.cands.filter((c) => r.side * c.p >= r.lo && r.side * c.p <= r.hi && !c.exToday && (!r.vw || c.vwapSide === r.side));
    pool.sort((a, b) => r.side * b.p - r.side * a.p);
    const c = r.pref === "newsOnly" ? pool.find((x) => x.news) : pool[0];
    if (!c) continue;
    const y = d.date.slice(0, 4);
    out[y] = +((out[y] || 0) + c.out[`${r.side}_${r.sl}`]).toFixed(1);
  }
  return out;
}

const res = rules.map(run);

// Reference rows: the live rules, evaluated at this entry time
const REF = [
  ["live 09:30 rule: prefer results, SL 0.75%", { side: -1, lo: 3, hi: 9.5, pref: "results", vw: false, sl: 0.75 }],
  ["no news: biggest loser, SL 0.75%", { side: -1, lo: 3, hi: 9.5, pref: "none", vw: false, sl: 0.75 }],
  ["results only, SL 0.75%", { side: -1, lo: 3, hi: 9.5, pref: "resultsOnly", vw: false, sl: 0.75 }],
  ["live 13:00 rule: results only + below VWAP, SL 1.5%", { side: -1, lo: 3, hi: 9.5, pref: "resultsOnly", vw: true, sl: 1.5 }],
  ["BUY gainer + fresh news, SL 0.75%", { side: 1, lo: 3, hi: 9.5, pref: "newsOnly", vw: false, sl: 0.75 }],
  ["BUY gainer + fresh news, SL 1%", { side: 1, lo: 3, hi: 9.5, pref: "newsOnly", vw: false, sl: 1.0 }],
  ["BUY gainer + fresh news, SL 1.5%", { side: 1, lo: 3, hi: 9.5, pref: "newsOnly", vw: false, sl: 1.5 }],
  ["BUY gainer + fresh news + above VWAP, SL 1%", { side: 1, lo: 3, hi: 9.5, pref: "newsOnly", vw: true, sl: 1.0 }],
];
console.log(`
REFERENCE (${TIME} entry):`);
console.table(REF.map(([label, r]) => { const x = run(r); return { rule: label, "Dec22-Nov24": x.A, "Dec24-Nov26": x.B, "4y": x.total, trades: x.n, "avg%": x.avg, PF: x.PF, yrs: x.yrsPos }; }));
console.log(`YEARS (${TIME}) for "BUY gainer + fresh news, SL 1%":`, JSON.stringify(yearly({ side: 1, lo: 3, hi: 9.5, pref: "newsOnly", vw: false, sl: 1.0 })));
const robust = res.filter((r) => r.A > 0 && r.B > 0 && r.n >= 100).sort((a, b) => Math.min(b.A, b.B) - Math.min(a.A, a.B));
console.log(`\n${TIME} entry: ${res.length} rules tested, ${robust.length} profitable in BOTH halves with >= 100 trades`);
console.table(robust.slice(0, 15).map((r) => ({ rule: r.rule, "Dec22-Nov24": r.A, "Dec24-Nov26": r.B, "4y": r.total, trades: r.n, "avg%": r.avg, PF: r.PF, yrs: r.yrsPos })));
const bySide = (sd, pref) => res.filter((r) => r.rule.startsWith(sd) && r.rule.includes(pref));
for (const [sd, pref] of [["SHORT", "prefer results"], ["SHORT", "results only"], ["BUY", "prefer results"], ["BUY", "results only"]]) {
  const sub = bySide(sd, pref);
  console.log(`${sd} ${pref}: ${sub.filter((r) => r.A > 0 && r.B > 0).length}/${sub.length} variants positive in both halves, median 4y ${sub.map((r) => r.total).sort((a, b) => a - b)[Math.floor(sub.length / 2)]}%`);
}
const plain = res.filter((r) => !r.rule.includes("|"));
console.log(`No news preference: ${plain.filter((r) => r.A > 0 && r.B > 0).length}/${plain.length} positive in both halves`);
process.exit(0);
