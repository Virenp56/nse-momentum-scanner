// server/backtest/five_factors_data.js
// Five factors from an institutional list that free past data can cover, for each
// falling stock of chart_patterns_data.js. Written before any result was seen:
//  pairs    against its 5 most similar stocks (60-day correlation)
//  events   RBI decision, Budget, election result, morning after a US Fed decision
//  index    days before NIFTY (end of March / September) and MSCI index changes
//  maxpain  price against the strike where option buyers lose most, and the
//           strikes with the largest open interest (evening before)
//  gamma    estimate of option dealers' gamma; as usual it ASSUMES that dealers
//           bought the calls and sold the puts, which nobody outside can check
// Output has the format of chart_patterns_data.js: judge it with chart_patterns_test.js.
// Usage: CP=cp_0.json,.. OUT=ff.json node backtest/five_factors_data.js
import fs from "fs";
import path from "path";
import { CACHE_DIR, fnoSymbols } from "./lib.js";

const read = (k) => { try { return JSON.parse(fs.readFileSync(path.join(CACHE_DIR, k.replace(/[^a-z0-9._-]/gi, "_")), "utf8")); } catch { return null; } };
const sum = (a) => { let t = 0; for (const v of a) t += v; return t; }, avg = (a) => sum(a) / (a.length || 1), days = (a, b) => (Date.parse(a) - Date.parse(b)) / 864e5;
const RBI = "2023-02-08 2023-04-06 2023-06-08 2023-08-10 2023-10-06 2023-12-08 2024-02-08 2024-04-05 2024-06-07 2024-08-08 2024-10-09 2024-12-06 2025-02-07 2025-04-09 2025-06-06 2025-08-06 2025-10-01 2025-12-05 2026-02-06 2026-04-08 2026-06-05 2026-08-05 2026-10-07 2026-12-04".split(" ");
const BIG = "2023-02-01 2024-02-01 2024-07-23 2025-02-01 2026-02-01 2024-06-04".split(" "); // Budgets, 2024 election result
const FED = "2023-02-01 2023-03-22 2023-05-03 2023-06-14 2023-07-26 2023-09-20 2023-11-01 2023-12-13 2024-01-31 2024-03-20 2024-05-01 2024-06-12 2024-07-31 2024-09-18 2024-11-07 2024-12-18 2025-01-29 2025-03-19 2025-05-07 2025-06-18 2025-07-30 2025-09-17 2025-10-29 2025-12-10 2026-01-28 2026-03-18 2026-04-29 2026-06-17 2026-07-29 2026-09-16 2026-10-28 2026-12-09".split(" ");

const X = process.env.CP.split(",").flatMap((f) => JSON.parse(fs.readFileSync(f, "utf8"))), S = [...new Set(await fnoSymbols())], need = new Set(X.map((x) => x.date)), close = {}, value = {}, px = {};
for (const s of S) {
  const c = new Map(), v = new Map(); for (let y = 2022; y <= 2026; y++) { let j = read(`uxdy_${s}_${y}`); if (y === 2026) for (let d = 30; d > 15 && !j; d--) j = read(`uxdy_${s}_2026_2026-12-${d}`); for (const q of j?.data?.candles || []) { c.set(q[0].slice(0, 10), q[4]); v.set(q[0].slice(0, 10), q[4] * (q[5] || 0)); } } close[s] = c; value[s] = v;
  px[s] = new Map(); for (const ym of new Set([...need].map((d) => d.slice(0, 7)))) { const M = read(`um1_${s}_${ym}`) || (ym === "2026-12" ? read(`um1_${s}_${ym}_2026-12-17`) : null); for (const d in M || {}) if (need.has(d)) { const b = M[d].filter((q) => q[0] < 568); if (b.length) px[s].set(d, b.at(-1)[4]); } }
}
const cal = [...close.RELIANCE.keys()].sort(), pos = new Map(cal.map((d, i) => [d, i]));
const lastOf = (ym) => cal.filter((d) => d.slice(0, 7) === ym).at(-1), left = (d) => pos.get(lastOf(d.slice(0, 7))) - pos.get(d); // trading days to month end
const out = [], miss = { options: 0, peers: 0 };
for (const x of X) {
  const i = pos.get(x.date), f = {}, pd = cal[i - 1], H = cal.slice(Math.max(0, i - 61), i);
  // pairs
  const ret = (s) => H.slice(1).map((d, k) => { const a = close[s].get(H[k]), b = close[s].get(d); return a && b ? b / a - 1 : null; }), mine = ret(x.s), P = [];
  if (mine.filter((v) => v != null).length >= 45) {
    for (const s of S) { if (s === x.s || !px[s].has(x.date) || !close[s].get(pd)) continue; const r = ret(s), q = r.flatMap((v, k) => (v != null && mine[k] != null ? [[mine[k], v]] : [])); if (q.length < 45) continue; const ma = avg(q.map((v) => v[0])), mb = avg(q.map((v) => v[1])); let ab = 0, aa = 0, bb = 0; for (const [a, b] of q) { ab += (a - ma) * (b - mb); aa += (a - ma) ** 2; bb += (b - mb) ** 2; } P.push([ab / Math.sqrt(aa * bb || 1), s, r]); }
    P.sort((a, b) => b[0] - a[0]); const T = P.slice(0, 5);
    if (T.length === 5) {
      const pr = H.slice(1).map((_, k) => avg(T.map((t) => t[2][k] ?? 0))), mb = avg(pr), ma = avg(mine.map((v) => v ?? 0)), beta = sum(pr.map((v, k) => (v - mb) * ((mine[k] ?? 0) - ma))) / (sum(pr.map((v) => (v - mb) ** 2)) || 1), now = avg(T.map((t) => px[t[1]].get(x.date) / close[t[1]].get(pd) - 1)) * 100;
      const res = mine.map((v, k) => (v ?? 0) - beta * pr[k]), today = x.move / 100 - (beta * now) / 100; let c = 0; const path = [0, ...res.map((v) => (c += v))], m = avg(path), sd = Math.sqrt(avg(path.map((v) => (v - m) ** 2))) || 1e-9, rs = Math.sqrt(avg(res.map((v) => v * v))) || 1e-9;
      f["#pairs: similarity to its 5 closest stocks"] = avg(T.map((t) => t[0])); f["#pairs: move of similar stocks %"] = now; f["#pairs: fall beyond similar stocks %"] = today * 100; f["#pairs: fall beyond similar stocks, in usual moves"] = today / rs; f["#pairs: 60-day gap to similar stocks, deviations"] = (c + today - m) / sd; f["#pairs: gap before today, deviations"] = (c - m) / sd;
      f["pairs: similar stocks also down 1%"] = now <= -1 ? 1 : 0; f["pairs: similar stocks are up"] = now > 0 ? 1 : 0; f["pairs: stretched 2+ deviations below similar"] = (c + today - m) / sd < -2 ? 1 : 0; f["pairs: was 1+ deviation above similar before today"] = (c - m) / sd > 1 ? 1 : 0;
    }
  } if (!P.length) miss.peers++;
  // events and index changes
  const fed = FED.some((d) => cal.find((c) => c > d) === x.date), rbi = RBI.includes(x.date), mo = x.date.slice(5, 7), l = left(x.date);
  Object.assign(f, { "events: RBI decision day": +rbi, "events: Budget or election result day": +BIG.includes(x.date), "events: morning after US Fed": +fed, "events: any of these": +(rbi || fed || BIG.includes(x.date)), "events: day before RBI decision": +RBI.includes(cal[i + 1]) });
  Object.assign(f, { "index: last 5 days before NIFTY change": +(["03", "09"].includes(mo) && l < 5), "index: last 3 days before MSCI change": +(["02", "05", "08", "11"].includes(mo) && l < 3), "index: either window": +((["03", "09"].includes(mo) && l < 5) || (["02", "05", "08", "11"].includes(mo) && l < 3)) });
  // options, from the evening before
  const O = read(`fostr_${pd}`), calc = (o, spot) => {
    if (!o?.f) return null; const c = Object.entries(o.C).map(([k, v]) => [+k, ...v]), p = Object.entries(o.P).map(([k, v]) => [+k, ...v]), K = [...new Set([...c, ...p].map((q) => q[0]))].sort((a, b) => a - b); if (c.length < 4 || p.length < 4) return null;
    let mp = K[0], lo = Infinity; for (const k of K) { const pain = sum(c.map(([s, oi]) => oi * Math.max(0, k - s))) + sum(p.map(([s, oi]) => oi * Math.max(0, s - k))); if (pain < lo) { lo = pain; mp = k; } }
    const both = K.filter((k) => o.C[k]?.[1] && o.P[k]?.[1]).sort((a, b) => Math.abs(a - o.f) - Math.abs(b - o.f))[0]; if (!both) return null;
    const t0 = Math.max(1, days(o.e, pd)) / 365, iv = Math.min(3, Math.max(0.05, (o.C[both][1] + o.P[both][1]) / (0.8 * o.f * Math.sqrt(t0)))), t = Math.max(0.3, days(o.e, x.date) + 0.3) / 365, g = (k) => { const d = (Math.log(spot / k) + 0.5 * iv * iv * t) / (iv * Math.sqrt(t)); return Math.exp(-d * d / 2) / 2.5066 / (spot * iv * Math.sqrt(t)); };
    const gc = sum(c.map(([k, oi]) => g(k) * oi)), gp = sum(p.map(([k, oi]) => g(k) * oi)), top = (q) => q.reduce((a, b) => (b[1] > a[1] ? b : a))[0], one = spot * spot * 0.01; // rupees to trade per 1% move
    return { mp, pw: top(p), cw: top(c), net: (gc - gp) * one, tot: (gc + gp) * one, share: (gc - gp) / (gc + gp || 1), left: days(o.e, x.date) };
  };
  const o = O?.[x.s], n = O?.NIFTY, spot = o?.f ? o.f * (1 + x.move / 100) : null, a = spot ? calc(o, spot) : null, b = n?.f ? calc(n, n.f) : null, pct = (v, r) => (v / r - 1) * 100; // strikes are not split-adjusted, so work from that evening's futures price
  if (a) {
    const turn = avg(cal.slice(i - 20, i).map((d) => value[x.s].get(d)).filter(Boolean));
    Object.assign(f, { "#maxpain: price vs max pain %": pct(spot, a.mp), "maxpain: 5%+ below max pain": +(pct(spot, a.mp) < -5), "maxpain: below it, 5 days or less to expiry": +(spot < a.mp && a.left <= 5), "#maxpain: price vs biggest put strike %": pct(spot, a.pw), "maxpain: below the biggest put strike": +(spot < a.pw), "maxpain: crossed the biggest put strike today": +(o.f > a.pw && spot < a.pw), "maxpain: just above the biggest put strike (1%)": +(spot >= a.pw && pct(spot, a.pw) < 1), "#maxpain: price vs biggest call strike %": pct(spot, a.cw) });
    Object.assign(f, { "#gamma: net dealer gamma vs daily trading %": (a.net / turn) * 100, "#gamma: all option gamma vs daily trading %": (a.tot / turn) * 100, "#gamma: call minus put share": a.share, "gamma: dealers negative (moves grow)": +(a.net < 0), "gamma: dealers positive (moves shrink)": +(a.net >= 0), "gamma: negative, 5 days or less to expiry": +(a.net < 0 && a.left <= 5) });
  } else miss.options++;
  if (b) Object.assign(f, { "#gamma: NIFTY call minus put share": b.share, "gamma: NIFTY dealers negative": +(b.net < 0), "gamma: NIFTY dealers positive": +(b.net >= 0), "#maxpain: NIFTY vs its max pain %": pct(n.f, b.mp) });
  out.push({ date: x.date, s: x.s, move: x.move, crore: x.crore, f, hold: x.hold, quick: x.quick });
}
fs.writeFileSync(process.env.OUT, JSON.stringify(out));
console.log(`${out.length} falling stocks; without options ${miss.options}, without similar stocks ${miss.peers}`);
const T = {}; for (const k of [...new Set(out.flatMap((x) => Object.keys(x.f)))].filter((q) => q[0] !== "#")) { const q = out.filter((x) => x.f[k] === 1), h = (g, st) => { const z = q.filter(g); return z.length ? avg(z.map((x) => x[st])).toFixed(2) : "-"; }, A = (x) => x.date < "2024-12-01", B = (x) => !A(x); T[k] = { stocks: q.length, days: new Set(q.map((x) => x.date)).size, "hold, halves": `${h(A, "hold")} / ${h(B, "hold")}`, "0.5% target, halves": `${h(A, "quick")} / ${h(B, "quick")}` }; }
console.table(T);
process.exit(0);
