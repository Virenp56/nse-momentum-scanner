// server/backtest/news_factors_test.js
// Do other news / announcement types help choose among the F&O losers?
// For each announcement category (fresh: after 15:30 yesterday up to the scan)
// and the F&O ban list, two changes to the live rules are tested:
//   prefer: such stocks go first (after results-driven ones at 09:30)
//   skip  : such stocks are removed
// against the live rules (results first / results only, ex-date skip).
// Each pick traded as the card says (limit at pick price for 10 min, stop,
// exit 15:15, ~0.1% costs). A factor must improve BOTH halves.
//
// Usage: node --max-old-space-size=4096 backtest/news_factors_test.js

import { loadData, toMin, COST_PCT } from "./lib.js";
import { boardMeetingsIn, corporateActionsIn, announcementsIn, banListOn } from "./newsdata.js";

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
  const annBy = new Map();
  for (const a of (await Promise.all(months.map(announcementsIn))).flat()) (annBy.get(a.s) || annBy.set(a.s, []).get(a.s)).push(a);
  for (const date of tradingDays) {
    if (date > endDate) continue;
    const pd = allDaily.filter((x) => x < date).at(-1);
    const ban = new Set(await banListOn(date).catch(() => []));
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
        const fresh = (annBy.get(s) || []).filter((a) => (a.d === pd && (a.t || "00:00") >= "15:30") || (a.d > pd && a.d < date) || (a.d === date && (a.t || "23:59") <= time));
        cands.push({ s, p, ltp, results, fut: bars.filter((b) => b.t >= scan && b.t < SQ), ann: fresh.map((a) => `${a.subj} ${a.txt}`), ban: ban.has(s) });
      }
      cands.sort((a, b) => a.p - b.p);
      // live order: results-driven losers first, then the rest (13:00: results only)
      const all = cands.filter((c) => c.fut.length >= 3);
      if (all.length) picks[time].push({ date, cands: all, sl: rule.sl, resultsOnly: rule.resultsOnly });
    }
  }
  process.stdout.write(`year ${y} done\n`);
}



const CATS = {
  "any fresh announcement": /./,
  "credit rating": /credit rating/i,
  "analyst / investor meet": /analyst|institutional investor|con\. ?call|conference call|investor meet/i,
  "resignation / director or KMP change": /resignation|cessation|change in director|key managerial|appointment/i,
  "order / contract win": /\b(order|contract)s? (win|received|bagged|worth)|bag(s|ged)? .*order|letter of award|LoA/i,
  "acquisition / merger": /acquisition|amalgamation|merger|scheme of arrangement|demerger/i,
  "fund raising / allotment": /fund ?rais|allotment|qip|preferential|rights issue|ncd|debenture/i,
  "litigation / regulator / tax": /litigation|dispute|show cause|penalt|sebi|income tax|gst|demand|search|raid|lawsuit|court/i,
  "press release / update": /press release|^updates?\b/i,
  "outcome of board meeting": /outcome of board meeting/i,
  "pledge / promoter shares": /pledge|encumbrance|sast|promoter/i,
  "3+ fresh announcements": null,
  "F&O ban today": null,
};
const has = (c, cat) => cat === "3+ fresh announcements" ? c.ann.length >= 3 : cat === "F&O ban today" ? c.ban : c.ann.some((a) => CATS[cat].test(a));
function trade(c, sl) {
  let fi = -1;
  for (let i = 0; i < 2; i++) if (c.fut[i].h >= c.ltp) { fi = i; break; }
  if (fi < 0) return null;
  const stop = c.ltp * (1 + sl / 100);
  for (let i = fi; i < c.fut.length; i++) if (c.fut[i].h >= stop) return -sl - COST_PCT;
  return ((c.ltp - c.fut.at(-1).c) / c.ltp) * 100 - COST_PCT;
}
const live = (d) => d.resultsOnly ? d.cands.filter((c) => c.results) : [...d.cands.filter((c) => c.results), ...d.cands.filter((c) => !c.results)];
function evalRule(days, order) {
  const A = [], B = [];
  for (const d of days) { const c = order(d)[0]; if (!c) continue; const n = trade(c, d.sl); if (n == null) continue; (d.date < "2024-12-01" ? A : B).push(n); }
  const sm = (a) => a.reduce((x, y) => x + y, 0);
  return { A: sm(A), B: sm(B), n: A.length + B.length };
}

// ---- second check for the 09:30 candidates: neighbouring definitions + years
{
  const days = picks["09:30"];
  const yearly = (order) => { const y = {}; for (const d of days) { const c = order(d)[0]; if (!c) continue; const n = trade(c, d.sl); if (n == null) continue; y[d.date.slice(0, 4)] = (y[d.date.slice(0, 4)] || 0) + n; } return y; };
  const pref = (f) => (d) => { const L = live(d); const top = L.filter((c) => c.results), rest = L.filter((c) => !c.results);
    return [...top.filter(f), ...top.filter((c) => !f(c)), ...rest.filter(f), ...rest.filter((c) => !f(c))]; };
  const baseY = yearly(live);
  const tests = [
    ...[1, 2, 3, 4, 5].map((n) => [`prefer ${n}+ fresh announcements`, (c) => c.ann.length >= n]),
    ["prefer press release / update", (c) => c.ann.some((a) => CATS["press release / update"].test(a))],
    ["prefer credit rating", (c) => c.ann.some((a) => CATS["credit rating"].test(a))],
    ["prefer press release OR 3+ announcements", (c) => c.ann.length >= 3 || c.ann.some((a) => CATS["press release / update"].test(a))],
  ];
  console.log("\n=== 09:30 follow-up: change vs live rule by year (2022 = Dec only) ===");
  console.table(tests.map(([name, f]) => { const y = yearly(pref(f)); const row = { factor: name };
    for (const k of Object.keys(baseY).sort()) row[k] = +((y[k] || 0) - baseY[k]).toFixed(1);
    row["years better"] = `${Object.keys(baseY).filter((k) => (y[k] || 0) - baseY[k] > 0).length}/${Object.keys(baseY).length}`; return row; }));
}
for (const [time, days] of Object.entries(picks)) {
  const base = evalRule(days, live);
  // how common is each category among the live order's top candidate?
  console.log(`\n=== ${time}: ${days.length} days; live rule ${base.n} trades, Dec22-Nov24 ${base.A.toFixed(1)}%, Dec24-Nov26 ${base.B.toFixed(1)}%, 4y ${(base.A + base.B).toFixed(1)}% ===`);
  const rows = [];
  for (const cat of Object.keys(CATS)) {
    const affected = (order) => days.filter((d) => live(d)[0]?.s !== order(d)[0]?.s).length;
    const skip = (d) => live(d).filter((c) => !has(c, cat));
    const prefer = (d) => { const L = live(d); const top = d.resultsOnly ? L : L.filter((c) => c.results); const rest = d.resultsOnly ? [] : L.filter((c) => !c.results);
      return [...top.filter((c) => has(c, cat)), ...top.filter((c) => !has(c, cat)), ...rest.filter((c) => has(c, cat)), ...rest.filter((c) => !has(c, cat))]; };
    for (const [how, order] of [["skip", skip], ["prefer", prefer]]) {
      const r = evalRule(days, order), dA = r.A - base.A, dB = r.B - base.B;
      rows.push({ factor: `${how}: ${cat}`, "days changed": affected(order), "Δ Dec22-Nov24": +dA.toFixed(1), "Δ Dec24-Nov26": +dB.toFixed(1), "Δ 4y": +(dA + dB).toFixed(1), "both halves better": dA > 0 && dB > 0 ? "YES" : "" });
    }
  }
  rows.sort((a, b) => Math.min(b["Δ Dec22-Nov24"], b["Δ Dec24-Nov26"]) - Math.min(a["Δ Dec22-Nov24"], a["Δ Dec24-Nov26"]));
  console.table(rows);
}
process.exit(0);
