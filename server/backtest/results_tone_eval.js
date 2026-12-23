// server/backtest/results_tone_eval.js
// Do results stocks do better as shorts when the results were bad? For the 255
// results picks of avoid_losers_test.js (4 years, live routine):
//   simple: net profit of the quarter vs the same quarter a year earlier
//           (NSE XBRL filings), only if the results were filed before 09:28
//   AI:     press releases filed before 09:28, read with company names and
//           dates hidden, marked good / bad / unclear before seeing any trade
// Input dir: al_*.json, filings.json, profits.json, blind_key.json, marks.json
// Usage: node backtest/results_tone_eval.js <dir>
import fs from "fs";
const dir = process.argv[2], J = (f) => JSON.parse(fs.readFileSync(`${dir}/${f}`, "utf8"));
const T = [0, 1, 2, 3].flatMap((y) => J(`al_${y}.json`)).filter((x) => x.f.results);
const id = (x) => `${x.date}_${x.s.replace(/[^A-Z0-9]/g, "_")}`;
const F = new Map(J("filings.json").map((x) => [id(x), x])), P = new Map(J("profits.json").map((x) => [id(x), x])), key = J("blind_key.json"), M = J("marks.json");
const tone = new Map(key.map((k, i) => [k, M.good.includes(i + 1) ? "good" : M.bad.includes(i + 1) ? "bad" : "unclear"]));
const isR = (a) => a.cat === "Result" || /financial result/i.test(a.sub + a.head) || (/board meeting/i.test(a.cat) && /outcome/i.test(a.sub + a.head));
for (const x of T) {
  const f = F.get(id(x)), p = P.get(id(x));
  x.filed = !f ? "unknown" : f.ann.some((a) => isR(a) && a.t < `${x.date}T09:28`) ? "before" : "after";
  const a = p?.now?.p, b = p?.yr?.p;
  x.yoy = x.filed === "before" && a != null && b != null ? (a - b) / Math.abs(b || 1) : null;
  x.ai = x.filed === "before" ? tone.get(id(x)) || null : null;
}
const s = (t, k) => t.reduce((q, x) => q + x[k], 0), cell = (t, k) => (t.length ? `${s(t, k).toFixed(1)}% (${(s(t, k) / t.length).toFixed(2)})` : "-"), H1 = (x) => x.date < "2024-12-01";
const show = (title, groups) => { for (const [n, min] of [["Rs 50 Cr or more (live rule)", 50], ["all sizes", 0]]) { console.log(`\n${title} - ${n}`); console.table(groups.map(([g, fn]) => { const t = T.filter((x) => x.f.crore >= min && fn(x)); return { group: g, trades: t.length, hold: cell(t, "hold"), "first half": cell(t.filter(H1), "hold"), "second half": cell(t.filter((x) => !H1(x)), "hold"), "0.5% target": cell(t, "quick"), "0.5% halves": `${s(t.filter(H1), "quick").toFixed(1)} / ${s(t.filter((x) => !H1(x)), "quick").toFixed(1)}` }; })); } };
show("When filed", [["before 09:28", (x) => x.filed === "before"], ["after 09:28 (not known yet)", (x) => x.filed === "after"], ["unknown", (x) => x.filed === "unknown"]]);
show("Simple check", [["profit down", (x) => x.yoy != null && x.yoy < 0], ["profit up", (x) => x.yoy >= 0 && x.yoy != null], ["profit down 20%+", (x) => x.yoy != null && x.yoy <= -0.2], ["profit up 20%+", (x) => x.yoy != null && x.yoy >= 0.2], ["no figure", (x) => x.filed === "before" && x.yoy == null]]);
show("AI reading", ["bad", "unclear", "good"].map((g) => [g, (x) => x.ai === g]));
const both = T.filter((x) => x.yoy != null && (x.ai === "good" || x.ai === "bad"));
console.log(`\nAI and the simple check agree on ${both.filter((x) => (x.yoy < 0) === (x.ai === "bad")).length} of ${both.length}`);
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
function luck(name, A, B, k) { // shuffle the labels: how often is the gap this big, in either direction
  const all = [...A, ...B], n = A.length, gap = (t) => s(t.slice(0, n), k) / n - s(t.slice(n), k) / (t.length - n), real = gap(all); let c = 0;
  for (let i = 0; i < 10000; i++) { const t = [...all]; for (let j = t.length - 1; j > 0; j--) { const r = Math.floor(rnd() * (j + 1)); [t[j], t[r]] = [t[r], t[j]]; } if (Math.abs(gap(t)) >= Math.abs(real)) c++; }
  console.log(`${name} (${k}): bad minus good ${real.toFixed(2)}% per trade, chance of such a gap by luck ${(c / 100).toFixed(0)}%`);
}
for (const min of [50, 0]) for (const k of ["hold", "quick"]) { const t = T.filter((x) => x.f.crore >= min); luck(`simple >=${min}Cr`, t.filter((x) => x.yoy != null && x.yoy < 0), t.filter((x) => x.yoy != null && x.yoy >= 0), k); luck(`AI >=${min}Cr`, t.filter((x) => x.ai === "bad"), t.filter((x) => x.ai === "good"), k); }
