// server/backtest/news_value_eval.js
// What is the news worth? The live routine (09:28 pick, sell 09:29, buy back
// 09:31 if the 09:30 pick differs, 1% stop, Rs 50 Cr minimum) with news
// (results first, ex-dates removed) and without it (NSE and BSE blocked).
// Input: avoid_losers_test.js output per year, normal and with NEWS=off.
// Usage: node backtest/news_value_eval.js <dir>   (al_0..3.json, nn_0..3.json)
import fs from "fs";
const dir = process.argv[2], load = (p) => [0, 1, 2, 3].flatMap((y) => JSON.parse(fs.readFileSync(`${dir}/${p}_${y}.json`, "utf8")));
const MIN = 50, live = (T) => T.filter((x) => x.f.crore >= MIN), W = live(load("al")), N = live(load("nn"));
const sum = (T, k) => T.reduce((a, x) => a + x[k], 0), pct = (n, d) => (d ? Math.round((100 * n) / d) + "%" : "-");
const HALF = { "4 years": () => true, "Dec22-Nov24": (x) => x.date < "2024-12-01", "Dec24-Dec26": (x) => x.date >= "2024-12-01" };
function worst(T, k) { let c = 0, top = 0, w = 0; for (const x of [...T].sort((a, b) => (a.date < b.date ? -1 : 1))) { c += x[k]; top = Math.max(top, c); w = Math.min(w, c - top); } return +w.toFixed(1); }
for (const k of ["hold", "quick"]) {
  console.log(`\n${k === "hold" ? "No target, hold to 15:15" : "0.5% target"}`);
  console.table(Object.entries(HALF).flatMap(([h, f]) => [["with news", W], ["without news", N]].map(([n, T]) => { const t = T.filter(f); return { period: h, routine: n, trades: t.length, "total %": +sum(t, k).toFixed(1), "per trade %": +(sum(t, k) / t.length).toFixed(3), won: pct(t.filter((x) => x[k] > 0).length, t.length), "worst stretch": worst(t, k) }; })));
}
// only the days on which the news changed the outcome
const w = new Map(W.map((x) => [x.date, x])), n = new Map(N.map((x) => [x.date, x]));
const diff = [...new Set([...w.keys(), ...n.keys()])].filter((d) => w.get(d)?.s !== n.get(d)?.s || w.get(d)?.fin !== n.get(d)?.fin).sort();
const D = diff.map((d) => ({ date: d, hold: (w.get(d)?.hold || 0) - (n.get(d)?.hold || 0), quick: (w.get(d)?.quick || 0) - (n.get(d)?.quick || 0) }));
console.log(`\nDays the news changed the trade: ${D.length} of ${new Set([...w.keys(), ...n.keys()]).size}`);
for (const [h, f] of Object.entries(HALF)) { const t = D.filter(f); console.log(`  ${h}: ${t.length} days, news added ${sum(t, "hold").toFixed(1)}% (hold), ${sum(t, "quick").toFixed(1)}% (0.5% target)`); }
// luck: flip the sign of each day's difference at random, 20000 times
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
for (const k of ["hold", "quick"]) { const real = sum(D, k); let c = 0; for (let i = 0; i < 20000; i++) if (D.reduce((a, x) => a + (rnd() < 0.5 ? x[k] : -x[k]), 0) >= real) c++; console.log(`  chance of a gain this big by luck (${k}): ${((100 * c) / 20000).toFixed(1)}%`); }
