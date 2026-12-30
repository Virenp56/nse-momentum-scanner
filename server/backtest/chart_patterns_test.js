// server/backtest/chart_patterns_test.js
// Chart patterns, support / resistance and indicators: do they tell which falling
// stocks are good or bad to short? Step 2 of 2 (facts: chart_patterns_data.js).
//  A. all stocks that qualified (many examples): results with and without each sign
//  B. the live routine (one pick a day): skip the pick when the sign is there
//  C. the live rule, but moving on to the next faller when the sign is there
//  D. the best signs of one half, used on the other half
// A sign counts only if it points the same way in BOTH halves (before / after Dec
// 2024) and beats luck: the same number of signs on results with random signs
// (A, by day) or shuffled results (B).
// Usage: CP=cp_0.json,.. MS=ms_0.json,.. node backtest/chart_patterns_test.js
import fs from "fs";
const load = (l) => l.split(",").flatMap((f) => JSON.parse(fs.readFileSync(f, "utf8")));
const by = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.move - b.move);
const C = load(process.env.CP).sort(by), L = load(process.env.MS).filter((x) => x.f.crore >= 50).sort((a, b) => (a.date < b.date ? -1 : 1));
const sum = (a) => { let t = 0; for (const v of a) t += v; return t; }, avg = (a) => (a.length ? sum(a) / a.length : 0), isA = (d) => d < "2024-12-01", RUNS = 500;
let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const facts = [...new Set(C.flatMap((x) => Object.keys(x.f)))].sort();
const at = new Map(C.map((x) => [`${x.date}|${x.s}`, x]));

// each sign as a yes / no question: patterns as they are, numbers as lowest / highest third
const signs = [];
for (const k of facts) {
  if (k[0] !== "#") { signs.push([k, (f) => f[k] === 1]); continue; }
  const v = C.map((x) => x.f[k]).filter(Number.isFinite).sort((a, b) => a - b), lo = v[Math.floor(v.length / 3)], hi = v[Math.floor((v.length * 2) / 3)];
  signs.push([`${k.slice(1)} low (< ${lo.toFixed(2)})`, (f) => f[k] < lo], [`${k.slice(1)} high (> ${hi.toFixed(2)})`, (f) => f[k] > hi]);
}
const group = (n) => n.split(" ")[0];
console.log(`${C.length} falling stocks on ${new Set(C.map((x) => x.date)).size} days; ${L.length} live picks, facts known for ${L.filter((x) => at.has(`${x.date}|${x.s}`)).length}; ${signs.length} signs`);
for (const st of ["hold", "quick"]) console.log(`  all falling stocks, ${st}: average ${avg(C.map((x) => x[st])).toFixed(3)}% (halves ${avg(C.filter((x) => isA(x.date)).map((x) => x[st])).toFixed(3)} / ${avg(C.filter((x) => !isA(x.date)).map((x) => x[st])).toFixed(3)}), won ${((100 * C.filter((x) => x[st] > 0).length) / C.length).toFixed(0)}%`);

// ------------------------------------------------------- A. all falling stocks
const days = [...new Set(C.map((x) => x.date))], di = new Map(days.map((d, i) => [d, i])), half = days.map((d) => (isA(d) ? 0 : 1));
const MIN = 60, usedA = [];
for (const [name, fn] of signs) { const i = C.flatMap((x, j) => (fn(x.f) ? [j] : [])); if (i.length >= MIN && C.length - i.length >= MIN) usedA.push({ name, i, n: i.length }); }
console.log(`\n== A. ${usedA.length} signs seen on at least ${MIN} falling stocks (too rare to judge: ${signs.length - usedA.length})`);
console.log("   too rare: " + signs.map((s) => s[0]).filter((n) => !usedA.some((u) => u.name === n)).join("; "));
for (const st of ["hold", "quick"]) {
  const r = C.map((x) => x[st]), m = [0, 1].map((h) => avg(C.filter((x) => half[di.get(x.date)] === h).map((x) => x[st])));
  for (const u of usedA) { // result against the average of that half, added up per day (stocks of one day move together)
    const g = new Map(); let a = [0, 0], c = [0, 0];
    for (const j of u.i) { const d = di.get(C[j].date), h = half[d], e = r[j] - m[h]; g.set(d, (g.get(d) || 0) + e); a[h] += e; c[h]++; }
    u.day = [...g]; u.se = Math.sqrt(sum([...g.values()].map((v) => v * v))) || 1; u.z = (a[0] + a[1]) / u.se; u.ex = [a[0] / (c[0] || 1), a[1] / (c[1] || 1)]; u.same = c[0] >= 15 && c[1] >= 15 && Math.sign(a[0]) === Math.sign(a[1]);
  }
  const best = [], strong = [];
  for (let k = 0; k < RUNS; k++) { const w = days.map(() => (rnd() < 0.5 ? -1 : 1)); let mx = 0, c = 0; for (const u of usedA) { let t = 0; for (const [d, v] of u.day) t += v * w[d]; const z = Math.abs(t / u.se); if (z > mx) mx = z; if (z > 2) c++; } best.push(mx); strong.push(c); }
  const p = (z) => `${Math.round((100 * best.filter((v) => v >= Math.abs(z)).length) / RUNS)}%`, row = (u) => ({ sign: u.name, stocks: u.n, "vs average": `${u.ex[0].toFixed(2)} / ${u.ex[1].toFixed(2)}`, "both halves": u.same ? "yes" : "no", strength: +u.z.toFixed(1), "luck does as well": p(u.z) });
  const s = [...usedA].sort((a, b) => a.z - b.z);
  console.log(`\n-- ${st}: signs with strength over 2: ${usedA.filter((u) => Math.abs(u.z) > 2).length} (luck alone: ${avg(strong).toFixed(0)}, 1 in 20 times ${[...strong].sort((a, b) => a - b)[Math.floor(RUNS * 0.95)]}); needed to beat luck: ${[...best].sort((a, b) => a - b)[Math.floor(RUNS * 0.95)].toFixed(1)}`);
  console.log("WORSE than average"); console.table(s.slice(0, 12).map(row)); console.log("BETTER than average"); console.table(s.slice(-12).reverse().map(row));
  if (st === "hold") { const G = {}; for (const u of usedA) { const g = (G[group(u.name)] ||= { signs: 0, "over 2": 0, strongest: 0 }); g.signs++; if (Math.abs(u.z) > 2) g["over 2"]++; if (Math.abs(u.z) > Math.abs(g.strongest)) g.strongest = +u.z.toFixed(1); } console.table(G); }
}

// ------------------------------------------------------- B. the live routine
const T = L.filter((x) => at.has(`${x.date}|${x.s}`)), F = T.map((x) => at.get(`${x.date}|${x.s}`).f), HB = T.map((x) => (isA(x.date) ? 0 : 1)), ix = [0, 1].map((h) => T.flatMap((_, i) => (HB[i] === h ? [i] : [])));
function trade(x, { tgt = 0, be = 0 } = {}, m = x.m, same = x.same) {
  const i0 = m.findIndex((b) => b[0] >= 569), e = m[i0][1], pct = (p) => (1 - p / e) * 100; let stop = e * 1.01, low = e, last = e;
  for (let i = i0; i < m.length; i++) { const [t, o, h, l, c] = m[i]; if (!same && t >= 571) return pct(o) - 0.1; if (h >= stop) return pct(Math.max(stop, i > i0 ? o : 0)) - 0.1; if (tgt && i > i0 && l <= e * (1 - tgt / 100)) return tgt - 0.1; low = Math.min(low, l); if (be && pct(low) >= be) stop = Math.min(stop, e); last = c; }
  return pct(last) - 0.1;
}
const risk = (r, keep) => { let c = 0, pk = 0, dd = 0, n = 0, w = 0; const h = [0, 0]; r.forEach((v, i) => { if (!keep(i)) return; n++; c += v; h[HB[i]] += v; if (v > 0) w++; pk = Math.max(pk, c); dd = Math.min(dd, c - pk); }); return { trades: n, total: +c.toFixed(1), halves: `${h[0].toFixed(1)} / ${h[1].toFixed(1)}`, "won%": Math.round((100 * w) / n), "worst stretch": +dd.toFixed(1) }; };
const usedB = signs.flatMap(([name, fn]) => { const m = F.map(fn), n = m.filter(Boolean).length; return n >= 20 && n <= T.length - 60 ? [{ name, m, n, i: m.flatMap((v, i) => (v ? [i] : [])) }] : []; });
const STY = { "hold to 15:15": {}, "0.5% target": { tgt: 0.5 }, "hold, stop to entry after +0.75%": { be: 0.75 } };
console.log(`\n== B. LIVE ROUTINE, ${T.length} picks, ${usedB.length} signs seen on 20 or more picks`);
for (const [n, o] of Object.entries(STY)) {
  const r = T.map((x) => trade(x, o)), sc = (q, u) => { let a = 0, b = 0; for (const i of u.i) HB[i] ? (b += q[i]) : (a += q[i]); return { a, b, gain: a < 0 && b < 0 ? -(a + b) : 0 }; };
  const R = usedB.map((u) => ({ ...u, ...sc(r, u) })).sort((p, q) => q.gain - p.gain), best = [], cnt = [];
  for (let k = 0; k < RUNS; k++) { const q = r.slice(); for (const g of ix) for (let i = g.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [q[g[i]], q[g[j]]] = [q[g[j]], q[g[i]]]; } let mx = 0, c = 0; for (const u of usedB) { const g = sc(q, u).gain; if (g > mx) mx = g; if (g) c++; } best.push(mx); cnt.push(c); }
  const s = [...cnt].sort((a, b) => a - b);
  console.log(`\n-- ${n}: now`, JSON.stringify(risk(r, () => true)), `| signs whose picks lost in both halves: ${R.filter((x) => x.gain).length} (luck: ${avg(cnt).toFixed(0)}, 1 in 20 times ${s[Math.floor(RUNS * 0.95)]})`);
  console.table(R.slice(0, 12).map((x) => ({ "skip if": x.name, skipped: x.n, "skipped made": `${x.a.toFixed(1)} / ${x.b.toFixed(1)}`, "luck does as well": x.gain ? `${Math.round((100 * best.filter((v) => v >= x.gain).length) / RUNS)}%` : "-", ...risk(r, (i) => !x.m[i]) })));
}

// ------------------------ C. choose another stock; D. learn on one half only
// Both use the falling-stock list (sold 09:29, 1% stop, no 09:30 check).
const byDay = days.map((d) => C.filter((x) => x.date === d));
const run = (list, bad, st) => { const h = [0, 0]; let n = 0; list.forEach((q, i) => { const x = q.find((y) => !bad(y)); if (x) { h[half[i]] += x[st]; n++; } }); return { h, n, t: h[0] + h[1] }; };
console.log("\n== C. BIGGEST FALLER WITHOUT THE SIGN (results-first rule and 09:30 check left out)");
for (const st of ["hold", "quick"]) {
  const base = run(byDay, () => false, st), rows = usedA.map((u) => { const S = new Set(u.i.map((j) => C[j])); return { u, ...run(byDay, (x) => S.has(x), st) }; }).filter((x) => x.h[0] > base.h[0] && x.h[1] > base.h[1]).sort((a, b) => b.t - a.t);
  console.log(`${st}: biggest faller ${base.t.toFixed(1)} (${base.h.map((v) => v.toFixed(1)).join(" / ")}), ${base.n} trades; better in both halves: ${rows.length} of ${usedA.length} signs`);
  console.table(rows.slice(0, 8).map((x) => ({ "avoid": x.u.name, trades: x.n, total: +x.t.toFixed(1), halves: x.h.map((v) => v.toFixed(1)).join(" / ") })));
}
console.log("\n== D. LEARNED ON ONE HALF, USED ON THE OTHER: each stock gets a point for each of the best / worst signs of the learning half");
const M = usedA.map((u) => { const a = new Uint8Array(C.length); for (const j of u.i) a[j] = 1; return a; }), rowsD = [];
for (const st of ["hold", "quick"]) for (const top of [10, 30, 100]) {
  const line = { style: st, "signs used each way": top };
  for (const tr of [0, 1]) {
    const J = C.flatMap((x, j) => (half[di.get(x.date)] === tr ? [j] : [])), m = avg(J.map((j) => C[j][st]));
    const z = usedA.map((_, u) => { const g = new Map(); let t = 0, n = 0; for (const j of J) if (M[u][j]) { const e = C[j][st] - m; t += e; n++; g.set(C[j].date, (g.get(C[j].date) || 0) + e); } return [n < 25 ? 0 : t / (Math.sqrt(sum([...g.values()].map((v) => v * v))) || 1), u]; }).sort((a, b) => a[0] - b[0]);
    const bad = z.slice(0, top).map((q) => q[1]), good = z.slice(-top).map((q) => q[1]), score = (j) => { let v = 0; for (const u of good) v += M[u][j]; for (const u of bad) v -= M[u][j]; return v; };
    const K = C.flatMap((x, j) => (half[di.get(x.date)] !== tr ? [[score(j), C[j][st], x.date]] : [])).sort((a, b) => a[0] - b[0]), n3 = Math.floor(K.length / 3);
    line[`used on half ${2 - tr}: worst third / all / best third`] = `${avg(K.slice(0, n3).map((q) => q[1])).toFixed(3)} / ${avg(K.map((q) => q[1])).toFixed(3)} / ${avg(K.slice(-n3).map((q) => q[1])).toFixed(3)}`;
    const D = new Map(); for (const [s, v, d] of K) if (!D.has(d) || s > D.get(d)[0]) D.set(d, [s, v]);
    line[`best-scored stock each day, half ${2 - tr}`] = `${sum([...D.values()].map((q) => q[1])).toFixed(1)} (biggest faller ${sum(byDay.flatMap((q, i) => (half[i] !== tr ? [q[0][st]] : []))).toFixed(1)})`;
  }
  rowsD.push(line);
}
for (const r of rowsD) console.log(JSON.stringify(r));
