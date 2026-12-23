// server/backtest/multi_strategy_test.js
// Ways to lose less on the live routine (09:28 likely pick with >= Rs 50 Cr
// traded, market sell 09:29, buy back 09:31 if the 09:30 pick differs, 1% stop,
// hold to 15:15). Every strategy below was written down before any result was
// seen. Judged on both halves (Dec 2022-Nov 2024 / Dec 2024-Dec 2026) and, for
// skip rules, against luck: the same rules on shuffled results.
// Within one minute the stop counts before the target. Costs 0.1% per trade.
// Usage: node backtest/multi_strategy_test.js ms_0.json ms_1.json ms_2.json ms_3.json
import fs from "fs";
const ALL = process.argv.slice(2).flatMap((f) => JSON.parse(fs.readFileSync(f, "utf8"))).sort((a, b) => (a.date < b.date ? -1 : 1));
const COST = 0.1, isA = (x) => x.date < "2024-12-01";

// ---- exits. m: [t,o,h,l,c]; short at price e from bar i0
export function exitTrade(m, i0, e, o = {}, bail = null) {
  const { sl = 1, tgt = 0, be = 0, trailFrom = 0, trail = 0, half = 0, end = 915, checkAt = 0, checkMin = 0 } = o;
  let stop = sl ? e * (1 + sl / 100) : Infinity, low = e, size = 1, got = 0, last = e;
  const at = (p) => (1 - p / e) * 100;
  for (let i = i0; i < m.length && m[i][0] < end; i++) {
    const [t, op, h, l, c] = m[i];
    if (bail != null && t >= bail) return got + size * at(op) - COST;
    if (checkAt && t === m[i0][0] + checkAt && at(op) < checkMin) return got + size * at(op) - COST;
    if (h >= stop) return got + size * at(Math.max(stop, i > i0 ? op : 0)) - COST;
    if (i > i0) {
      if (tgt && l <= e * (1 - tgt / 100)) return got + size * tgt - COST;
      if (half && size === 1 && l <= e * (1 - half / 100)) { got = half / 2; size = 0.5; }
    }
    low = Math.min(low, l); // applied from the next minute on
    if (be && at(low) >= be) stop = Math.min(stop, e);
    if (trail && at(low) >= trailFrom) stop = Math.min(stop, low * (1 + trail / 100));
    last = c;
  }
  return got + size * at(last) - COST;
}
// ---- entries: index and price, or null for no trade
const idx = (m, t) => m.findIndex((b) => b[0] >= t);
const px928 = (m) => m.filter((b) => b[0] < 568).at(-1)?.[4];
const ENTRY = {
  "sell 9:29 (now)": (x) => { const i = idx(x.m, 569); return i < 0 ? null : [i, x.m[i][1]]; },
  "9:29 only if at/below 9:28 price": (x) => { const i = idx(x.m, 569); return i < 0 || x.m[i][1] > px928(x.m) ? null : [i, x.m[i][1]]; },
  "9:29 only if above 9:28 price": (x) => { const i = idx(x.m, 569); return i < 0 || x.m[i][1] <= px928(x.m) ? null : [i, x.m[i][1]]; },
  "9:31 only if confirmed": (x) => { const i = idx(x.m, 571); return !x.same || i < 0 ? null : [i, x.m[i][1]]; },
  "9:31 confirmed and below 9:29 price": (x) => { const a = idx(x.m, 569), i = idx(x.m, 571); return !x.same || i < 0 || x.m[i][1] > x.m[a][1] ? null : [i, x.m[i][1]]; },
  "wait for a new day low (to 9:45)": (x) => brk(x, 585), "wait for a new day low (to 10:15)": (x) => brk(x, 615),
  "limit 0.3% higher (to 9:45)": (x) => lim(x, 0.3), "limit 0.5% higher (to 9:45)": (x) => lim(x, 0.5),
};
function brk(x, until) { if (!x.same) return null; const a = idx(x.m, 571), lo = Math.min(...x.m.slice(0, a).map((b) => b[3])); for (let i = a; i < x.m.length && x.m[i][0] < until; i++) if (x.m[i][3] < lo) return [i, Math.min(lo, x.m[i][1])]; return null; }
function lim(x, p) { if (!x.same) return null; const a = idx(x.m, 571), L = x.m[idx(x.m, 569)][1] * (1 + p / 100); for (let i = a; i < x.m.length && x.m[i][0] < 585; i++) if (x.m[i][2] >= L) return [i, Math.max(L, x.m[i][1])]; return null; }
const run = (x, en, ex) => { const e = ENTRY[en](x); return e && exitTrade(x.m, e[0], e[1], ex, x.same || x.m[e[0]][0] >= 571 ? null : 571); };

const EXIT = {
  "1% stop, hold (now)": {}, "0.5% target, 1% stop": { tgt: 0.5 }, "0.5% target, no stop": { tgt: 0.5, sl: 0 },
  "0.75% stop": { sl: 0.75 }, "1.25% stop": { sl: 1.25 }, "1.5% stop": { sl: 1.5 }, "2% stop": { sl: 2 },
  "stop to entry after +0.5%": { be: 0.5 }, "stop to entry after +0.75%": { be: 0.75 }, "stop to entry after +1%": { be: 1 }, "stop to entry after +1.5%": { be: 1.5 },
  "trail 1% from the start": { trailFrom: 0, trail: 1 }, "trail 1% after +1%": { trailFrom: 1, trail: 1 }, "trail 1.5% after +1.5%": { trailFrom: 1.5, trail: 1.5 }, "trail 0.5% after +0.5%": { trailFrom: 0.5, trail: 0.5 }, "trail 2% after +2%": { trailFrom: 2, trail: 2 },
  "half at 0.5%, rest hold": { half: 0.5 }, "half at 0.5%, rest stop to entry": { half: 0.5, be: 0.5 }, "half at 1%, rest hold": { half: 1 }, "half at 1%, rest stop to entry": { half: 1, be: 1 },
  "target 1%": { tgt: 1 }, "target 1.5%": { tgt: 1.5 }, "target 2%": { tgt: 2 }, "target 3%": { tgt: 3 },
  "out after 15 min if losing": { checkAt: 15 }, "out after 30 min if losing": { checkAt: 30 }, "out after 60 min if losing": { checkAt: 60 }, "out after 30 min if under +0.5%": { checkAt: 30, checkMin: 0.5 },
  "exit 10:00": { end: 600 }, "exit 10:30": { end: 630 }, "exit 11:30": { end: 690 }, "exit 13:00": { end: 780 }, "exit 14:30": { end: 870 },
};
const sum = (a) => a.reduce((x, y) => x + y, 0);
function stats(rows) { // rows: [{date, r}]
  const a = rows.filter(isA).map((x) => x.r), b = rows.filter((x) => !isA(x)).map((x) => x.r), all = rows.map((x) => x.r);
  let run = 0, pk = 0, dd = 0, ls = 0, mls = 0; for (const v of all) { run += v; pk = Math.max(pk, run); dd = Math.min(dd, run - pk); ls = v < 0 ? ls + 1 : 0; mls = Math.max(mls, ls); }
  return { n: all.length, halves: `${sum(a).toFixed(1)} / ${sum(b).toFixed(1)}`, total: +sum(all).toFixed(1), avg: +(sum(all) / all.length).toFixed(3), "win%": Math.round((all.filter((v) => v > 0).length / all.length) * 100), "lost>0.5%": Math.round((all.filter((v) => v <= -0.5).length / all.length) * 100) + "%", worst: +Math.min(...all).toFixed(1), "worst stretch": +dd.toFixed(1), "losses in a row": mls };
}
const BASE = ALL.filter((x) => x.f.crore >= 50), NOW = "sell 9:29 (now)";
if (!process.env.PART || process.env.PART === "exits") {
  console.log(`\n== EXITS, ${BASE.length} trades with >= 50 Cr`);
  console.table(Object.entries(EXIT).map(([n, ex]) => ({ exit: n, ...stats(BASE.map((x) => ({ date: x.date, r: run(x, NOW, ex) })).filter((q) => q.r != null)) })));
  console.log("\n== ENTRIES (1% stop, hold)");
  console.table(Object.keys(ENTRY).map((en) => ({ entry: en, ...stats(BASE.map((x) => ({ date: x.date, r: run(x, en, {}) })).filter((q) => q.r != null)) })));
}
// ---- skip rules: lowest / highest third of each fact (no hand-picked limits)
if (!process.env.PART || process.env.PART === "skip") {
  const facts = Object.keys(BASE[0].f).filter((k) => !["results", "weekday", "inBand"].includes(k));
  const masks = [];
  for (const k of facts) {
    const v = BASE.map((x) => x.f[k]).filter((q) => q != null).sort((p, q) => p - q), lo = v[Math.floor(v.length / 3)], hi = v[Math.floor((v.length * 2) / 3)];
    masks.push([`${k} low (< ${lo.toFixed(2)})`, BASE.map((x) => x.f[k] != null && x.f[k] < lo)], [`${k} high (> ${hi.toFixed(2)})`, BASE.map((x) => x.f[k] != null && x.f[k] > hi)]);
  }
  ["Mon", "Tue", "Wed", "Thu", "Fri"].forEach((d, i) => masks.push([`weekday ${d}`, BASE.map((x) => x.f.weekday === i + 1)]));
  masks.push(["no results news", BASE.map((x) => !x.f.results)], ["results news", BASE.map((x) => !!x.f.results)], ["only stock in band", BASE.map((x) => x.f.inBand === 1)], ["5+ stocks in band", BASE.map((x) => x.f.inBand >= 5)]);
  for (const [style, ex] of [["1% stop, hold", {}], ["0.5% target, 1% stop", { tgt: 0.5 }]]) {
    const r = BASE.map((x) => run(x, NOW, ex)), A = BASE.map(isA), ia = A.flatMap((v, i) => (v ? [i] : [])), ib = A.flatMap((v, i) => (v ? [] : [i]));
    const score = (res, m) => { let a = 0, b = 0, n = 0; for (let i = 0; i < res.length; i++) if (m[i]) { n++; if (A[i]) a += res[i]; else b += res[i]; } return { a, b, n, gain: a < 0 && b < 0 ? -(a + b) : 0 }; };
    const real = masks.map(([name, m]) => ({ name, ...score(r, m) })).sort((p, q) => q.gain - p.gain || p.a + p.b - (q.a + q.b));
    let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const best = [], cnt = [];
    for (let k = 0; k < 1000; k++) { const p = r.slice(); for (const g of [ia, ib]) for (let i = g.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [p[g[i]], p[g[j]]] = [p[g[j]], p[g[i]]]; } const s = masks.map(([, m]) => score(p, m).gain); best.push(Math.max(...s)); cnt.push(s.filter((v) => v > 0).length); }
    best.sort((p, q) => p - q);
    console.log(`\n== SKIP RULES, ${style}: total ${sum(r).toFixed(1)}%. Of ${masks.length} rules, ${real.filter((x) => x.gain > 0).length} lost in both halves (luck alone: ${(sum(cnt) / 1000).toFixed(1)} on average). Best gain by luck: typical ${best[500].toFixed(1)}%, 1 in 20 above ${best[950].toFixed(1)}%`);
    console.table(real.slice(0, 10).map((x) => ({ "skip if": x.name, skipped: x.n, "skipped made": `${x.a.toFixed(1)} / ${x.b.toFixed(1)}`, gain: +x.gain.toFixed(1), "luck does as well": `${Math.round((best.filter((v) => v >= x.gain).length / 1000) * 100)}%` })));
  }
}
// ---- second round: neighbours of the exits that lost less, and combinations
if (process.env.PART === "round2") {
  const g = {};
  for (const f of [1.5, 2, 2.5, 3]) for (const t of [1.5, 2, 2.5, 3]) g[`trail ${t}% after +${f}%`] = { trailFrom: f, trail: t };
  for (const b of [0.6, 0.7, 0.75, 0.8, 0.9, 1, 1.25]) g[`to entry after +${b}%`] = { be: b };
  for (const b of [0.75, 1]) for (const [f, t] of [[2, 2], [2.5, 2], [2.5, 2.5], [3, 2]]) g[`to entry +${b}%, trail ${t}% after +${f}%`] = { be: b, trailFrom: f, trail: t };
  for (const sl of [0.75, 1.25]) g[`${sl}% stop, to entry after +0.75%`] = { sl, be: 0.75 };
  const base = BASE.map((x) => run(x, NOW, {}));
  console.log(`\n== ROUND 2, ${BASE.length} trades. z: gain over the live exit in standard errors; below 2 is within luck`);
  console.table(Object.entries({ "1% stop, hold (now)": {}, ...g }).map(([n, ex]) => {
    const r = BASE.map((x) => run(x, NOW, ex)), d = r.map((v, i) => v - base[i]), m = sum(d) / d.length, sd = Math.sqrt(sum(d.map((v) => (v - m) ** 2)) / d.length), z = sd ? (m * Math.sqrt(d.length)) / sd : 0;
    const y = {}; BASE.forEach((x, i) => (y[x.date.slice(0, 4)] = (y[x.date.slice(0, 4)] || 0) + r[i]));
    const { n: _, avg, ...st } = stats(BASE.map((x, i) => ({ date: x.date, r: r[i] })));
    return { exit: n, ...st, "vs now": +sum(d).toFixed(1), z: +z.toFixed(2), "2023-26": ["2023", "2024", "2025", "2026"].map((k) => y[k]?.toFixed(0)).join(" ") };
  }));
}
