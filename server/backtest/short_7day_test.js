// server/backtest/short_7day_test.js
// On days when the live app gives no pick: short the stock that a model of 50
// facts from the last 7 days of chart likes best? Found by accident in
// long_7day_test.js, so this test is stricter:
//  - the model learns ONLY from earlier days (again every 3 months, first year
//    only for learning), as it would have to live
//  - main version fixed beforehand: all stocks >= Rs 50 Cr, LAM 1000, sell 09:29,
//    1% stop, hold to 15:15. The other rows only show how much depends on that.
// Usage: [FO=1] IN=l7_0.json,.. (from long_7day_test.js) MS=ms_0.json,.. node backtest/short_7day_test.js
import fs from "fs";
import path from "path";
import { CACHE_DIR } from "./lib.js";
const load = (l) => l.split(",").flatMap((f) => JSON.parse(fs.readFileSync(f, "utf8")));
const sum = (a) => { let t = 0; for (const v of a) t += v; return t; }, avg = (a) => (a.length ? sum(a) / a.length : 0);
let X = load(process.env.IN).map(([d, s, n, b, , , hold, quick, be, late]) => ({ d, s, n, b, hold, quick, be, late })); const D = new Map();
// FO=1: only stocks that had futures by that date (from the daily NSE files saved
// by safer_factors_data.js), not today's F&O list, which includes later joiners
if (process.env.FO === "1") {
  const first = new Map(); let files = 0;
  for (const d of [...new Set(X.map((x) => x.d))].sort()) { let j; try { j = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, `fosum_${d}`), "utf8")); } catch { continue; } files++; for (const s in j) if (j[s].exps?.length && !first.has(s)) first.set(s, files === 1 ? "0" : d); }
  const n = X.length; X = X.filter((x) => first.has(x.s) && first.get(x.s) < x.d);
  console.log(`stocks in F&O at the time: ${files} daily files, kept ${X.length} of ${n} stock-mornings; never found: ${[...new Set(load(process.env.IN).map((x) => x[1]))].filter((s) => !first.has(s)).join(", ") || "none"}`);
}
for (const x of X) { if (!D.has(x.d)) D.set(x.d, []); D.get(x.d).push(x); }
const dates = [...D.keys()].sort(), F = X[0].n.length + 1 + X[0].b.length, NN = X[0].n.length + 1;
for (const q of D.values()) { // each number becomes the stock's rank among that day's stocks
  const md = q.map((x) => x.n[0]).sort((a, b) => a - b)[q.length >> 1];
  for (const x of q) { x.n.push(x.n[0] - md); x.z = new Float64Array(F); x.b.forEach((v, i) => { x.z[NN + i] = v - 0.5; }); }
  for (let i = 0; i < NN; i++) [...q].sort((a, b) => a.n[i] - b.n[i]).forEach((x, k) => { x.z[i] = q.length > 1 ? k / (q.length - 1) - 0.5 : 0; });
}
// live routine, same rules as the app
const LIVE = new Map();
for (const x of load(process.env.MS).filter((q) => q.f.crore >= 50)) {
  const run = (tgt, be) => { const i0 = x.m.findIndex((b) => b[0] >= 569), e = x.m[i0][1], pct = (p) => (1 - p / e) * 100; let stop = e * 1.01, low = e, last = e; for (let i = i0; i < x.m.length; i++) { const [t, o, h, l, c] = x.m[i]; if (!x.same && t >= 571) return pct(o) - 0.1; if (h >= stop) return pct(Math.max(stop, i > i0 ? o : 0)) - 0.1; if (tgt && i > i0 && l <= e * (1 - tgt / 100)) return tgt - 0.1; low = Math.min(low, l); if (be && pct(low) >= be) stop = Math.min(stop, e); last = c; } return pct(last) - 0.1; };
  LIVE.set(x.date, { hold: run(0, 0), quick: run(0.5, 0), be: run(0, 0.75) });
}
const quarter = (d) => `${d.slice(0, 4)}-${Math.floor((+d.slice(5, 7) - 1) / 3)}`, START = dates.find((d) => d >= "2023-12-19");
const testDays = dates.filter((d) => d >= START), noPick = testDays.filter((d) => !LIVE.has(d)), H = (d) => (d < "2025-06-18" ? 0 : 1);

function walk(st, lam, name) { // score every stock with a model of earlier days only
  const A = Array.from({ length: F }, () => new Float64Array(F)), y = new Float64Array(F); let w = null, qd = "", i = 0;
  const W = [];
  for (const d of dates) {
    if (d >= START && quarter(d) !== qd) {
      qd = quarter(d);
      const M = A.map((r, a) => { const q = new Float64Array(F + 1); q.set(r); q[a] += lam; q[F] = y[a]; return q; });
      for (let a = 0; a < F; a++) for (let k = 0; k < F; k++) if (k !== a) { const f = M[k][a] / M[a][a]; if (f) for (let j = a; j <= F; j++) M[k][j] -= f * M[a][j]; }
      w = M.map((r, a) => r[F] / r[a]); W.push(w);
    }
    const q = D.get(d);
    if (w) for (const x of q) { let t = 0; for (let a = 0; a < F; a++) t += w[a] * x.z[a]; x[name] = t; }
    const m = avg(q.map((x) => Math.min(3, x[st])));
    for (const x of q) { const v = Math.min(3, x[st]) - m; for (let a = 0; a < F; a++) { const z = x.z[a]; if (!z) continue; const r = A[a]; for (let b = 0; b < F; b++) r[b] += z * x.z[b]; y[a] += z * v; } }
    i++;
  }
  return W;
}
const W = walk("hold", 1000, "p"); walk("hold", 200, "p200"); walk("hold", 5000, "p5000"); walk("quick", 1000, "pq");
const pick = (score, ok = () => true) => (d) => { let b = null; for (const x of D.get(d)) if (ok(x) && (!b || x[score] > b[score])) b = x; return b; };
const stat = (L) => { let c = 0, pk = 0, dd = 0, w = 0, ls = 0, ml = 0; const h = [0, 0], mo = {}, yr = {}; for (const [d, v] of L) { c += v; h[H(d)] += v; if (v > 0) w++; ls = v < 0 ? ls + 1 : 0; ml = Math.max(ml, ls); pk = Math.max(pk, c); dd = Math.min(dd, c - pk); mo[d.slice(0, 7)] = (mo[d.slice(0, 7)] || 0) + v; yr[d.slice(0, 4)] = (yr[d.slice(0, 4)] || 0) + v; } const m = Object.values(mo), n = L.length || 1; return { trades: L.length, total: +c.toFixed(1), "per trade": +(c / n).toFixed(3), halves: h.map((v) => v.toFixed(0)).join(" / "), years: Object.values(yr).map((v) => v.toFixed(0)).join(" / "), "won%": Math.round((100 * w) / n), worst: +dd.toFixed(1), "losses in row": ml, "losing months": `${m.filter((v) => v < 0).length}/${m.length}` }; };
const run = (days, f, st) => days.flatMap((d) => { const x = f(d); return x ? [[d, x[st]]] : []; });
let seed = 3; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
console.log(`learned from ${dates[0]}, tested ${START} to ${dates.at(-1)}: ${testDays.length} days, ${noPick.length} without a live pick; ${(X.length / dates.length).toFixed(0)} stocks a day`);

console.log("\n== 1. DAYS WITHOUT A LIVE PICK");
const luck = (days, st, ok = () => true) => { const Q = days.map((d) => D.get(d).filter(ok)).filter((q) => q.length), r = Array.from({ length: 1000 }, () => sum(Q.map((q) => q[Math.floor(rnd() * q.length)][st]))).sort((a, b) => a - b); return r; };
const rows = {}, put = (n, f, st, ok, days = noPick) => { const s = stat(run(days, f, st)), r = luck(days, st, ok); rows[n] = { ...s, "random stock": +r[500].toFixed(0), "luck does as well": `${(r.filter((v) => v >= s.total).length / 10).toFixed(1)}%` }; };
const fell = (x) => x.n[0] <= -0.5, cheap = (x) => x.n[0] > -3;
put("MAIN: hold, 1% stop", pick("p"), "hold"); put("0.5% target", pick("p"), "quick"); put("0.5% target, model learned for it", pick("pq"), "quick"); put("stop to entry after +0.75%", pick("p"), "be"); put("sell at 09:30", pick("p"), "late");
put("model setting 200", pick("p200"), "hold"); put("model setting 5000", pick("p5000"), "hold"); put("only stocks down 0.5% or more", pick("p", fell), "hold", fell); put("not stocks down 3% or more", pick("p", cheap), "hold", cheap);
const second = (d) => [...D.get(d)].sort((a, b) => b.p - a.p)[1]; put("2nd best stock", second, "hold"); put("3rd best stock", (d) => [...D.get(d)].sort((a, b) => b.p - a.p)[2], "hold");
put("all days, also with a live pick", pick("p"), "hold", undefined, testDays);
console.table(rows);

console.log("== 2. LOWER RISK? (main version, days without a live pick; limits use earlier days only)");
const safe = {}, med = (d) => { const v = D.get(d).map((x) => x.n[0]).sort((a, b) => a - b); return v[v.length >> 1]; };
const past = []; const strong = new Map(); for (const d of testDays) { const x = pick("p")(d), s = [...past].sort((a, b) => a - b); strong.set(d, s.length < 40 ? null : s.filter((v) => v < x.p).length / s.length); past.push(x.p); }
const cond = { "all": () => true, "score in the upper half": (d) => strong.get(d) >= 0.5, "score in the upper quarter": (d) => strong.get(d) >= 0.75, "market falling (typical stock down)": (d) => med(d) < 0, "market rising": (d) => med(d) >= 0, "picked stock already down": (d) => pick("p")(d).n[0] < 0, "picked stock up": (d) => pick("p")(d).n[0] >= 0, "day range of the stock under 3%": (d) => pick("p")(d).n[24] < 3, "day range 3% or more": (d) => pick("p")(d).n[24] >= 3 };
for (const [n, c] of Object.entries(cond)) safe[n] = stat(run(noPick.filter(c), pick("p"), "hold"));
console.table(safe);

console.log("== 3. TOGETHER WITH THE LIVE ROUTINE, same period");
const tog = {};
for (const [n, st] of [["hold", "hold"], ["0.5% target", "quick"], ["stop to entry", "be"]]) {
  const f = pick("p"), li = testDays.filter((d) => LIVE.has(d)).map((d) => [d, LIVE.get(d)[st]]), ex = run(noPick, f, st);
  tog[`${n}: live routine only`] = stat(li); tog[`${n}: + model on other days`] = stat([...li, ...ex].sort((a, b) => (a[0] < b[0] ? -1 : 1))); tog[`${n}: + model at half size`] = stat([...li, ...ex.map(([d, v]) => [d, v / 2])].sort((a, b) => (a[0] < b[0] ? -1 : 1)));
}
console.table(tog);

console.log("== 4. COSTS (main version): total at 0.1% / 0.15% / 0.2% cost a trade");
const mt = stat(run(noPick, pick("p"), "hold")); console.log([0, 0.05, 0.1].map((c) => (mt.total - c * mt.trades).toFixed(1)).join(" / "));
const r0 = run(noPick, pick("p"), "hold").map((q) => q[1]), top = [...r0].sort((a, b) => b - a); console.log(`without its 5 best trades: ${(sum(r0) - sum(top.slice(0, 5))).toFixed(1)}; without its 10 best: ${(sum(r0) - sum(top.slice(0, 10))).toFixed(1)}`);
const dds = []; for (let k = 0; k < 3000; k++) { const p = r0.slice(); for (let i = p.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; } let c = 0, pk = 0, m = 0; for (const v of p) { c += v; pk = Math.max(pk, c); m = Math.min(m, c - pk); } dds.push(m); } dds.sort((a, b) => a - b); console.log(`worst stretch in 3000 reshuffled orders: typical ${dds[1500].toFixed(1)}, 1 in 20 times ${dds[150].toFixed(1)}`);
const NAMES = JSON.parse(process.env.NAMES || "[]"), w = W.at(-1); if (NAMES.length === F) console.log("strongest facts in the last model (+ = favours a short):", w.map((v, i) => [v, NAMES[i]]).sort((a, b) => Math.abs(b[0]) - Math.abs(a[0])).slice(0, 10).map(([v, n]) => `${v > 0 ? "+" : "-"} ${n}`).join("; "));
const c = {}; for (const d of noPick) { const s = pick("p")(d).s; c[s] = (c[s] || 0) + 1; } console.log("most picked:", Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, 8).map((q) => q.join(" ")).join(", "), `(${Object.keys(c).length} different stocks)`);
