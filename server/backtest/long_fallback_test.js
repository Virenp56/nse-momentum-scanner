// server/backtest/long_fallback_test.js
// On days when the live SHORT rule gives no pick, does a LONG (buy the
// strongest F&O gainer) work? Long variants: move band, news preference,
// above-VWAP, stop size; hold to 15:15, ~0.1% costs. Judged on both halves
// (Dec 2022-Nov 2024, Dec 2024-Nov 2026) and on neighbouring variants.
//
// Usage: node --max-old-space-size=4096 backtest/long_fallback_test.js [HH:MM=09:30]

import { loadData, toMin, COST_PCT } from "./lib.js";
import { announcementsIn, boardMeetingsIn, corporateActionsIn } from "./newsdata.js";

const TIME = process.argv[2] || "09:30";
const SCAN = toMin(TIME), SQ = toMin("15:15");
const STOPS = [0.5, 0.75, 1.0, 1.5];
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
        turn,
      });
    }
    days.push({ date, cands, niftyChg });
  }
  process.stdout.write(`year ${y} done\n`);
}


// Does the live short rule pick anything today?
const shortPick = (d) => TIME === "13:00"
  ? d.cands.some((c) => -c.p >= 3 && -c.p <= 9.5 && !c.exToday && c.results && c.vwapSide < 0)
  : d.cands.some((c) => -c.p >= 3 && -c.p <= 9.5 && !c.exToday);
const noShort = days.filter((d) => !shortPick(d));
console.log(`\n${TIME}: ${days.length} days, short rule picks on ${days.length - noShort.length}, NO short pick on ${noShort.length}`);

const sum = (a) => a.reduce((x, y) => x + y, 0);
function run(r, list) {
  const A = [], B = [], yrs = {};
  for (const d of list) {
    let pool = d.cands.filter((c) => c.p >= r.lo && c.p <= r.hi && !c.exToday && (!r.vw || c.vwapSide > 0));
    pool.sort((a, b) => b.p - a.p);
    let c;
    if (r.pref === "results") c = pool.find((x) => x.results) || pool[0];
    else if (r.pref === "resultsOnly") c = pool.find((x) => x.results);
    else if (r.pref === "newsOnly") c = pool.find((x) => x.news);
    else c = pool[0];
    if (!c) continue;
    const net = c.out[`1_${r.sl}`];
    (d.date < "2024-12-01" ? A : B).push(net);
    (yrs[d.date.slice(0, 4)] ||= []).push(net);
  }
  const all = [...A, ...B], g = sum(all.filter((x) => x > 0)), l = -sum(all.filter((x) => x < 0));
  return { A: +sum(A).toFixed(1), B: +sum(B).toFixed(1), total: +sum(all).toFixed(1), n: all.length,
    avg: +(sum(all) / Math.max(1, all.length)).toFixed(3), PF: +(l ? g / l : 0).toFixed(2),
    yrs: `${Object.values(yrs).filter((a) => sum(a) > 0).length}/${Object.keys(yrs).length}` };
}
const rules = [];
for (const [lo, hi] of [[1, 9.5], [2, 9.5], [3, 9.5]]) for (const pref of ["none", "results", "resultsOnly", "newsOnly"]) for (const vw of [false, true]) for (const sl of STOPS) rules.push({ lo, hi, pref, vw, sl });
const name = (r) => `BUY gainer ${r.lo}-${r.hi}%${r.vw ? " +above VWAP" : ""}${{ none: "", results: " | prefer results", resultsOnly: " | results only", newsOnly: " | fresh news only" }[r.pref]} SL ${r.sl}%`;
const res = rules.map((r) => ({ rule: name(r), r, ...run(r, noShort) }));
const ok = res.filter((x) => x.A > 0 && x.B > 0 && x.n >= 60);
console.log(`${res.length} long rules tested on no-short days; ${ok.length} profitable in BOTH halves with >= 60 trades; median 4y ${res.map((x) => x.total).sort((a, b) => a - b)[Math.floor(res.length / 2)]}%`);
console.table(res.sort((a, b) => Math.min(b.A, b.B) - Math.min(a.A, a.B)).slice(0, 12).map((x) => ({ rule: x.rule, "Dec22-Nov24": x.A, "Dec24-Nov26": x.B, "4y %": x.total, trades: x.n, "avg %": x.avg, PF: x.PF, "yrs +": x.yrs })));
// Simple reference rows, on no-short days and on ALL days
const ref = [{ lo: 3, hi: 9.5, pref: "none", vw: false, sl: 0.75 }, { lo: 3, hi: 9.5, pref: "results", vw: false, sl: 0.75 }, { lo: 2, hi: 9.5, pref: "none", vw: true, sl: 1.0 }];
console.log("Reference (no-short days vs all days):");
console.table(ref.map((r) => { const a = run(r, noShort), b = run(r, days); return { rule: name(r), "no-short days 4y %": a.total, "trades": a.n, "A": a.A, "B": a.B, "all days 4y %": b.total }; }));
process.exit(0);
