// server/backtest/entry_232_test.js (entries a person can place 2-3 min after the 09:30 pick)
// Entry when the order is placed 1-2 minutes AFTER the pick (as in real use),
// checked on 1-MINUTE candles. On 2026-12-17 PATANJALI traded at the 315.20
// limit only during 09:30:00-09:30:59; an order placed at 09:31 never filled,
// but the 5-minute replay counted a fill. Same picks as the live rules.
// Entry modes: limit at P live from the slot minute / from +1 / from +2 min
// (valid until +10 min), or market at the +1 / +2 minute open.
// Exits: tested (stop 0.75% / 1.5%, no target, 15:15) and the user's style
// (stop 1%, target 0.5%). Stop/target from the actual fill price. ~0.1% costs.
//
// Usage: node --max-old-space-size=4096 backtest/late_order_test.js

import { loadData, toMin, COST_PCT, upstoxJson, cached, isinMap } from "./lib.js";
import { boardMeetingsIn, corporateActionsIn } from "./newsdata.js";

const ymd = (d) => d.toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
const SQ = toMin("15:15");
const SLOTS = { "09:30": { sl: 0.75, resultsOnly: false, vwap: false } };

const picks = { "09:30": [] };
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
      const ranks = ordered.slice(0, 1).filter((c) => c.fut.length >= 3).map((c) => ({ s: c.s, P: c.ltp, results: c.results }));
      if (ranks.length) picks[time].push({ date, ranks, sl: rule.sl });
    }
  }
  process.stdout.write(`year ${y} done\n`);
}



const isin = await isinMap();
const sum = (a) => a.reduce((x, y) => x + y, 0);
let fetched = 0;
async function oneMin(s, date) {
  const code = isin.get(s);
  if (!code) return null;
  const j = await cached(`ux1m_${s}_${date}`, () => upstoxJson(`https://api.upstox.com/v3/historical-candle/${encodeURIComponent(`NSE_EQ|${code}`)}/minutes/1/${date}/${date}`));
  fetched++;
  if (fetched % 100 === 0) process.stdout.write(`  1m data ${fetched}\n`);
  return (j?.data?.candles || []).filter((c) => String(c[0]).slice(0, 10) === date)
    .map(([ts, o, h, l, c]) => ({ t: +ts.slice(11, 13) * 60 + +ts.slice(14, 16), o, h, l, c })).sort((a, b) => a.t - b.t);
}
// short trade on 1-minute bars from fill minute index fi at price e
function exit(bars, fi, e, sl, tgt) {
  const stop = e * (1 + sl / 100), target = tgt ? e * (1 - tgt / 100) : -Infinity;
  const SQ = toMin("15:15");
  let last = e;
  for (let i = fi; i < bars.length && bars[i].t < SQ; i++) {
    if (bars[i].h >= stop) return -sl - COST_PCT;
    if (i > fi && bars[i].l <= target) return tgt - COST_PCT;
    last = bars[i].c;
  }
  return ((e - last) / e) * 100 - COST_PCT;
}

// price at the start of minute T = open of the 1-minute bar at T
const sumA = (a) => a.reduce((x, y) => x + y, 0);
const RULES = [];
for (const T of [2, 3]) {
  RULES.push({ name: `market sell at 9:3${T}`, T, kind: "market" });
  for (const b of [0.1, 0.2, 0.3, 0.5]) RULES.push({ name: `9:3${T}: limit = price +${b}%, valid to 9:45`, T, kind: "bounce", b });
  RULES.push({ name: `9:3${T}: market only if price <= pick price (still falling)`, T, kind: "ifBelow" });
  RULES.push({ name: `9:3${T}: market only if price >= pick price -0.5% (not run away)`, T, kind: "ifNear", z: 0.5 });
  RULES.push({ name: `9:3${T}: limit at pick price, valid to 9:45`, T, kind: "limitP" });
}
const STOPS = [0.75, 1.0, 1.5];
const res = RULES.map((r) => ({ r, out: Object.fromEntries(STOPS.map((sl) => [sl, []])), userStyle: [], fills: 0 }));
const days = picks["09:30"];
for (const d of days) {
  const p = d.ranks[0];
  const bars = await oneMin(p.s, d.date);
  if (!bars?.length) continue;
  for (const x of res) {
    const r = x.r, from = toMin("09:30") + r.T, until = toMin("09:45");
    const i0 = bars.findIndex((b) => b.t >= from);
    if (i0 < 0) continue;
    const px = bars[i0].o;
    let fi = -1, e = null;
    if (r.kind === "market") { fi = i0; e = px; }
    else if (r.kind === "ifBelow") { if (px <= p.P) { fi = i0; e = px; } }
    else if (r.kind === "ifNear") { if (px >= p.P * (1 - r.z / 100)) { fi = i0; e = px; } }
    else {
      const lim = r.kind === "bounce" ? px * (1 + r.b / 100) : p.P;
      for (let i = i0; i < bars.length && bars[i].t < until; i++) if (bars[i].h >= lim) { fi = i; e = Math.max(lim, bars[i].o); break; }
    }
    if (e == null) continue;
    x.fills++;
    for (const sl of STOPS) x.out[sl].push({ date: d.date, n: exit(bars, fi, e, sl, 0) });
    x.userStyle.push({ date: d.date, n: exit(bars, fi, e, 1, 0.5) });
  }
}
const fmt = (arr) => { const A = arr.filter((x) => x.date < "2024-12-01").map((x) => x.n), B = arr.filter((x) => x.date >= "2024-12-01").map((x) => x.n); return { A: +sumA(A).toFixed(1), B: +sumA(B).toFixed(1) }; };
console.log(`\n09:30 pick, ${days.length} days; entry placed 2-3 minutes later; exit 15:15 unless stopped. Cells: first half / recent half (4y total).`);
console.table(res.map((x) => {
  const row = { rule: x.r.name, fills: `${x.fills} (${Math.round(x.fills / days.length * 100)}%)` };
  for (const sl of STOPS) { const f = fmt(x.out[sl]); row[`stop ${sl}%`] = `${f.A} / ${f.B} (${(f.A + f.B).toFixed(1)})`; }
  const u = fmt(x.userStyle); row["1% stop + 0.5% target"] = `${u.A} / ${u.B} (${(u.A + u.B).toFixed(1)})`;
  return row;
}));
process.exit(0);
