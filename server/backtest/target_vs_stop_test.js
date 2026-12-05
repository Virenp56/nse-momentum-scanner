// server/backtest/target_vs_stop_test.js
// Entry as the card says: limit SELL at the pick price, valid until pick+10 min
// (09:30 pick -> filled in the 09:30 or 09:35 candle, else no trade). Then:
// which comes first the same day, a 1% profit target or a 2% stop-loss?
// Neither -> exit at 15:15. Also other target/stop pairs and the live rule.
// Conservative candle handling: in the fill candle only the stop can count
// (we cannot know if the low came after the fill); a candle touching both
// target and stop counts as the stop. ~0.1% costs.
//
// Usage: node --max-old-space-size=4096 backtest/target_vs_stop_test.js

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


const sum = (a) => a.reduce((x, y) => x + y, 0);
const hhmm = (t) => `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
const median = (a) => { if (!a.length) return "-"; const s = [...a].sort((x, y) => x - y); return hhmm(s[Math.floor(s.length / 2)]); };

// Returns null (not filled) or { net, hit: target|stop|close, t, ambiguous }
function run(t, tgt, sl) {
  let fi = -1;
  for (let i = 0; i < 2 && i < t.fut.length; i++) if (t.fut[i].h >= t.P) { fi = i; break; }
  if (fi < 0) return null;
  const stop = sl ? t.P * (1 + sl / 100) : Infinity;
  const target = tgt ? t.P * (1 - tgt / 100) : -Infinity;
  for (let i = fi; i < t.fut.length; i++) {
    const b = t.fut[i];
    const s = b.h >= stop, g = i > fi && b.l <= target;
    if (s) return { net: -sl - COST_PCT, hit: "stop", t: b.t, ambiguous: g };
    if (g) return { net: tgt - COST_PCT, hit: "target", t: b.t };
  }
  return { net: ((t.P - t.fut.at(-1).c) / t.P) * 100 - COST_PCT, hit: "close" };
}

for (const [time, list] of Object.entries(picks)) {
  const sl0 = list[0].sl;
  const VARIANTS = [
    ["ASKED: target 1%, stop 2%", 1, 2],
    [`LIVE RULE: no target, stop ${sl0}%`, null, sl0],
    ["target 1%, stop 1%", 1, 1],
    ["target 1%, stop 1.5%", 1, 1.5],
    ["target 1.5%, stop 2%", 1.5, 2],
    ["target 2%, stop 2%", 2, 2],
    ["no target, stop 2%", null, 2],
  ];
  const rows = [];
  for (const [name, tg, sl] of VARIANTS) {
    const r = list.map((t) => ({ date: t.date, x: run(t, tg, sl) }));
    const f = r.filter((y) => y.x);
    const n = f.length;
    const by = (h) => f.filter((y) => y.x.hit === h);
    const close = by("close");
    const A = f.filter((y) => y.date < "2024-12-01").map((y) => y.x.net), B = f.filter((y) => y.date >= "2024-12-01").map((y) => y.x.net);
    const all = f.map((y) => y.x.net);
    const g = sum(all.filter((v) => v > 0)), l = -sum(all.filter((v) => v < 0));
    rows.push({
      rule: name, filled: n, "not filled": r.length - n,
      "target first %": tg ? +(by("target").length / n * 100).toFixed(1) : "-",
      "stop first %": +(by("stop").length / n * 100).toFixed(1),
      "neither: 15:15 up %": +(close.filter((y) => y.x.net > 0).length / n * 100).toFixed(1),
      "neither: 15:15 down %": +(close.filter((y) => y.x.net <= 0).length / n * 100).toFixed(1),
      "Dec22-Nov24": +sum(A).toFixed(1), "Dec24-Nov26": +sum(B).toFixed(1), "4y %": +sum(all).toFixed(1),
      "avg/trade %": +(sum(all) / n).toFixed(3), PF: +(l ? g / l : 0).toFixed(2),
    });
    if (name.startsWith("ASKED")) {
      const amb = by("stop").filter((y) => y.x.ambiguous).length;
      console.log(`\n${time} ${name}: median time target hit ${median(by("target").map((y) => y.x.t))}, stop hit ${median(by("stop").map((y) => y.x.t))}; ${amb} stop days where the same candle also reached the target (counted as stop)`);
      const yrs = {};
      for (const y of f) { const k = y.date.slice(0, 4); (yrs[k] ||= { n: 0, tg: 0, st: 0, net: 0 }); yrs[k].n++; yrs[k].net += y.x.net; if (y.x.hit === "target") yrs[k].tg++; if (y.x.hit === "stop") yrs[k].st++; }
      console.log("by year:", Object.entries(yrs).map(([k, v]) => `${k}: ${v.n} trades, target ${Math.round(v.tg / v.n * 100)}% / stop ${Math.round(v.st / v.n * 100)}%, net ${v.net.toFixed(1)}%`).join(" | "));
    }
  }
  console.log(`=== ${time} pick (${list.length} days with a pick) ===`);
  console.table(rows);
}
process.exit(0);
