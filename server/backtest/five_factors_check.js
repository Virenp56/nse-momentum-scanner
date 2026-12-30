// server/backtest/five_factors_check.js
// The one sign of five_factors_data.js that beat luck (fell much more than its 5
// most similar stocks): would picking by it beat the biggest faller? Then the same
// with only the stocks in F&O at the time. No results-first rule or 09:30 check here.
// Usage: FF=ff.json node backtest/five_factors_check.js
import fs from "fs";
import path from "path";
import { CACHE_DIR } from "./lib.js";
const X = JSON.parse(fs.readFileSync(process.env.FF, "utf8")), K = "#pairs: fall beyond similar stocks, in usual moves", first = new Map(); let files = 0;
for (let t = Date.parse("2022-12-01"); t <= Date.parse("2026-12-16"); t += 864e5) { const d = new Date(t).toISOString().slice(0, 10); let j; try { j = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, `fosum_${d}`), "utf8")); } catch { continue; } files++; for (const s in j) if (j[s].exps?.length && !first.has(s)) first.set(s, files === 1 ? "0" : d); }
const sum = (a) => a.reduce((t, v) => t + v, 0), A = (x) => x.date < "2024-12-01", r1 = (v) => +v.toFixed(1);
const stat = (T, st) => { let c = 0, top = 0, w = 0; for (const x of T) { c += x[st]; top = Math.max(top, c); w = Math.min(w, c - top); } return { trades: T.length, total: r1(c), halves: `${r1(sum(T.filter(A).map((x) => x[st])))} / ${r1(sum(T.filter((x) => !A(x)).map((x) => x[st])))}`, "won%": Math.round((100 * T.filter((x) => x[st] > 0).length) / T.length), "worst stretch": r1(w) }; };
for (const [name, U] of [["today's F&O list", X], ["in F&O at the time", X.filter((x) => first.has(x.s) && first.get(x.s) <= x.date)]]) {
  const D = new Map(); for (const x of U) (D.get(x.date) || D.set(x.date, []).get(x.date)).push(x);
  const pick = (f) => [...D.keys()].sort().map((d) => f(D.get(d))).filter(Boolean), least = (g) => (q) => q.filter((x) => Number.isFinite(g(x))).sort((a, b) => g(a) - g(b))[0];
  const R = { "biggest faller (now)": pick(least((x) => x.move)), "fell most beyond similar stocks": pick(least((x) => x.f[K])), "biggest faller, skip unless below -2.92": pick(least((x) => x.move)).filter((x) => x.f[K] < -2.92), "biggest faller among those below -2.92": pick((q) => least((x) => x.move)(q.filter((x) => x.f[K] < -2.92))) };
  for (const st of ["hold", "quick"]) { console.log(`\n${name}, ${U.length} falling stocks, ${st}`); console.table(Object.fromEntries(Object.entries(R).map(([k, T]) => [k, stat(T, st)]))); }
}
const no = X.filter((x) => !Object.keys(x.f).some((k) => k.startsWith("gamma: dealers")));
console.log(`no option facts: ${no.length}, of which not yet in F&O: ${no.filter((x) => !(first.get(x.s) <= x.date)).length}`);
