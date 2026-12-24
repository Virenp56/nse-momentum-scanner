// server/backtest/min_fall_eval.js
// Minimum fall of the pick: other values against today's 3% (live routine,
// Rs 50 Cr minimum). Input: avoid_losers_test.js with MINS=..., one file a year.
// Usage: node backtest/min_fall_eval.js y0.json y1.json y2.json y3.json
import fs from "fs";
const A = process.argv.slice(2).flatMap((f) => JSON.parse(fs.readFileSync(f, "utf8"))).filter((x) => x.f.crore >= 50);
const H1 = (x) => x.date < "2024-12-01", s = (t, k) => t.reduce((a, x) => a + x[k], 0), r1 = (v) => +v.toFixed(1);
const worst = (T, k) => { let c = 0, top = 0, w = 0; for (const x of [...T].sort((a, b) => (a.date < b.date ? -1 : 1))) { c += x[k]; top = Math.max(top, c); w = Math.min(w, c - top); } return r1(w); };
const mins = [...new Set(A.map((x) => x.min))].sort((a, b) => a - b), of = (m) => A.filter((x) => x.min === m), base = new Map(of(3).map((x) => [x.date, x]));
console.table(mins.map((m) => { const t = of(m); return { min: m, trades: t.length, perMonth: r1(t.length / 48), hold: r1(s(t, "hold")), per: +(s(t, "hold") / t.length).toFixed(3), h1: r1(s(t.filter(H1), "hold")), h2: r1(s(t.filter((x) => !H1(x)), "hold")), won: Math.round((100 * t.filter((x) => x.hold > 0).length) / t.length), worst: worst(t, "hold"), quick: r1(s(t, "quick")), q1: r1(s(t.filter(H1), "quick")), q2: r1(s(t.filter((x) => !H1(x)), "quick")) }; }));
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
console.log("Against 3%: extra = days without a trade at 3%, changed = another stock or a lost trade");
console.table(mins.filter((m) => m !== 3).map((m) => {
  const t = new Map(of(m).map((x) => [x.date, x])), D = [];
  for (const d of new Set([...t.keys(), ...base.keys()])) { const a = t.get(d), b = base.get(d); if (a?.s === b?.s && a?.hold === b?.hold) continue; D.push({ date: d, extra: !b, hold: (a?.hold || 0) - (b?.hold || 0), quick: (a?.quick || 0) - (b?.quick || 0) }); }
  const ex = D.filter((x) => x.extra), ch = D.filter((x) => !x.extra), luck = (k) => { const real = s(D, k); let c = 0; for (let i = 0; i < 20000; i++) if (D.reduce((q, x) => q + (rnd() < 0.5 ? x[k] : -x[k]), 0) >= real) c++; return Math.round(c / 200) + "%"; };
  return { min: m, extraDays: ex.length, "extra hold": r1(s(ex, "hold")), "extra h1/h2": `${r1(s(ex.filter(H1), "hold"))} / ${r1(s(ex.filter((x) => !H1(x)), "hold"))}`, changedDays: ch.length, "changed hold": r1(s(ch, "hold")), "changed h1/h2": `${r1(s(ch.filter(H1), "hold"))} / ${r1(s(ch.filter((x) => !H1(x)), "hold"))}`, "luck hold": luck("hold"), "luck 0.5%": luck("quick") };
}));

// Where the difference comes from, and the narrower rule it suggests: results
// stocks (f.results) may be down less, all other stocks still need 3%.
const all = process.argv.slice(2).flatMap((f) => JSON.parse(fs.readFileSync(f, "utf8"))), big = (x) => (x && x.f.crore >= 50 ? x : null);
const byDay = (m) => new Map(all.filter((x) => x.min === m).map((x) => [x.date, x])), B = byDay(3), cause = [], narrow = [];
for (const m of mins.filter((x) => x < 3)) {
  const M = byDay(m), g = {}, T = [], D = [];
  for (const d of new Set([...M.keys(), ...B.keys()])) {
    const a = M.get(d), b = B.get(d), av = big(a), bv = big(b), v = (av?.hold || 0) - (bv?.hold || 0);
    if ((av || bv) && !(av && bv && av.s === bv.s && av.hold === bv.hold)) (g[`${bv ? "changed" : "extra"}, ${a?.f.results ? "results stock" : "other stock"}`] ??= []).push({ date: d, v });
    // same stock at 09:28: it is also bought back when a results stock (from m) leads at 09:30
    const c = a?.f.results ? a : b && a?.s === b.s && b.fin === b.s ? a : b, cv = big(c);
    if (cv) T.push(cv);
    const x = { date: d, hold: (cv?.hold || 0) - (bv?.hold || 0), quick: (cv?.quick || 0) - (bv?.quick || 0) };
    if (x.hold || x.quick) D.push(x);
  }
  for (const k of Object.keys(g).sort()) cause.push({ min: m, what: k, days: g[k].length, hold: r1(s(g[k], "v")), h1: r1(s(g[k].filter(H1), "v")), h2: r1(s(g[k].filter((x) => !H1(x)), "v")) });
  const real = s(D, "hold"); let n = 0; for (let i = 0; i < 20000; i++) if (D.reduce((q, x) => q + (rnd() < 0.5 ? x.hold : -x.hold), 0) >= real) n++;
  narrow.push({ resultsFrom: m, trades: T.length, perMonth: r1(T.length / 48), hold: r1(s(T, "hold")), h1: r1(s(T.filter(H1), "hold")), h2: r1(s(T.filter((x) => !H1(x)), "hold")), worst: worst(T, "hold"), quick: r1(s(T, "quick")), diffDays: D.length, luck: Math.round(n / 200) + "%" });
}
console.table(cause);
console.log("Results stocks from this fall, all others from 3%");
console.table(narrow);
