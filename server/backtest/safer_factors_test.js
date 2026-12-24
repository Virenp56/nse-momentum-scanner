// server/backtest/safer_factors_test.js
// Can more factors make the live routine safer? Step 2 of 2 (facts come from
// multi_strategy_data.js and safer_factors_data.js). All rules were written
// down before any result was seen:
//  1. each new fact: skip its lowest / highest third
//  2. all facts together in one model, trained on one half, used on the other
//  3. rules about yourself: pause after losses, size by how jumpy the stock is
// A skip rule counts only if the skipped trades lost in BOTH halves, and is
// compared with luck (the same rules on shuffled results).
// Live routine: sell 09:29, 1% stop, buy back 09:31 if 09:30 differs, 0.1% cost.
// Usage: MS=ms_0.json,.. ADD=sa.json,sm_0.json,.. node backtest/safer_factors_test.js
import fs from "fs";
const read = (l) => l.split(",").map((f) => JSON.parse(fs.readFileSync(f, "utf8")));
const add = {};
for (const f of read(process.env.ADD)) for (const [k, v] of Object.entries(f)) add[k] = { ...add[k], ...v };
const T = read(process.env.MS).flat().filter((x) => x.f.crore >= 50).sort((a, b) => (a.date < b.date ? -1 : 1));
const NEW = [...new Set(Object.values(add).flatMap((v) => Object.keys(v)))];
for (const x of T) Object.assign(x.f, Object.fromEntries(NEW.map((k) => [k, null])), add[`${x.date}|${x.s}`]);
const isA = (x) => x.date < "2024-12-01", sum = (a) => a.reduce((p, q) => p + q, 0), COST = 0.1;
const HALF = T.map(isA), ia = T.flatMap((x, i) => (HALF[i] ? [i] : [])), ib = T.flatMap((x, i) => (HALF[i] ? [] : [i]));

function trade(x, { sl = 1, tgt = 0, be = 0 } = {}) {
  const i0 = x.m.findIndex((b) => b[0] >= 569), e = x.m[i0][1], at = (p) => (1 - p / e) * 100;
  let stop = e * (1 + sl / 100), low = e, last = e;
  for (let i = i0; i < x.m.length; i++) {
    const [t, o, h, l, c] = x.m[i];
    if (!x.same && t >= 571) return at(o) - COST;
    if (h >= stop) return at(Math.max(stop, i > i0 ? o : 0)) - COST;
    if (tgt && i > i0 && l <= e * (1 - tgt / 100)) return tgt - COST;
    low = Math.min(low, l);
    if (be && at(low) >= be) stop = Math.min(stop, e);
    last = c;
  }
  return at(last) - COST;
}
const STYLES = { "hold to 15:15": {}, "hold, stop to entry after +0.75%": { be: 0.75 }, "0.5% target": { tgt: 0.5 } };
const R = Object.fromEntries(Object.entries(STYLES).map(([n, o]) => [n, T.map((x) => trade(x, o))]));

let seed = 11; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const shuffled = (r) => { const p = r.slice(); for (const g of [ia, ib]) for (let i = g.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [p[g[i]], p[g[j]]] = [p[g[j]], p[g[i]]]; } return p; };
// risk of a list of trades; size = multiple of the normal amount
function risk(r, size = () => 1) {
  let c = 0, pk = 0, dd = 0, ls = 0, ml = 0, n = 0, w = 0, big = 0; const mo = {}, h = [0, 0];
  r.forEach((v0, i) => { const z = size(i); if (!z) return; const v = v0 * z; n++; c += v; h[HALF[i] ? 0 : 1] += v; pk = Math.max(pk, c); dd = Math.min(dd, c - pk); ls = v < 0 ? ls + 1 : 0; ml = Math.max(ml, ls); if (v > 0) w++; if (v < -0.5) big++; const q = T[i].date.slice(0, 7); mo[q] = (mo[q] || 0) + v; });
  const m = Object.values(mo);
  return { trades: n, total: +c.toFixed(1), halves: `${h[0].toFixed(1)} / ${h[1].toFixed(1)}`, "won%": Math.round((100 * w) / n), "lost>0.5%": `${Math.round((100 * big) / n)}%`, worstStretch: +dd.toFixed(1), lossesInRow: ml, worstMonth: +Math.min(...m).toFixed(1), losingMonths: `${m.filter((v) => v < 0).length}/${m.length}` };
}
console.log(`${T.length} trades, ${T[0].date} to ${T.at(-1).date}; ${NEW.length} new facts`);
console.table(Object.fromEntries(Object.keys(STYLES).map((n) => [n, risk(R[n])])));

// ---------------------------------------------------------------- 1. facts
const BIN = ["afterBreak", "resultsToday", "resultsYesterday"], masks = [];
const third = (k) => { const v = T.map((x) => x.f[k]).filter((q) => q != null).sort((p, q) => p - q); return [v[Math.floor(v.length / 3)], v[Math.floor((v.length * 2) / 3)]]; };
for (const k of NEW) {
  if (BIN.includes(k)) { masks.push([`${k} = yes`, T.map((x) => x.f[k] === 1)], [`${k} = no`, T.map((x) => x.f[k] === 0)]); continue; }
  const [lo, hi] = third(k);
  masks.push([`${k} low (< ${lo.toFixed(2)})`, T.map((x) => x.f[k] != null && x.f[k] < lo)], [`${k} high (> ${hi.toFixed(2)})`, T.map((x) => x.f[k] != null && x.f[k] > hi)]);
}
masks.push(["expiry day", T.map((x) => x.f.toExpiry === 0)], ["last 3 days before expiry", T.map((x) => x.f.toExpiry != null && x.f.toExpiry <= 3)], ["first 3 days of month", T.map((x) => x.f.dayOfMonth <= 3)],
  ["futures being sold (oi up)", T.map((x) => x.f.oiChg > 3)], ["same stock in last 5 trades", T.map((x, i) => T.slice(Math.max(0, i - 5), i).some((q) => q.s === x.s))]);
const score = (r, m) => { let a = 0, b = 0, n = 0; for (let i = 0; i < r.length; i++) if (m[i]) { n++; if (HALF[i]) a += r[i]; else b += r[i]; } return { a, b, n, gain: a < 0 && b < 0 ? -(a + b) : 0 }; };
for (const n of Object.keys(STYLES)) {
  const r = R[n], real = masks.map(([name, m]) => ({ name, m, ...score(r, m) })).sort((p, q) => q.gain - p.gain || p.a + p.b - q.a - q.b), best = [], cnt = [];
  for (let k = 0; k < 1000; k++) { const p = shuffled(r), s = masks.map(([, m]) => score(p, m).gain); best.push(Math.max(...s)); cnt.push(s.filter((v) => v > 0).length); }
  console.log(`\n== 1. SKIP RULES, ${n}. Of ${masks.length} rules, ${real.filter((x) => x.gain > 0).length} lost in both halves (luck alone gives ${(sum(cnt) / 1000).toFixed(1)})`);
  console.table(real.slice(0, 9).map((x) => { const k = risk(r, (i) => (x.m[i] ? 0 : 1)); return { "skip if": x.name, skipped: x.n, "skipped made": `${x.a.toFixed(1)} / ${x.b.toFixed(1)}`, "luck does as well": x.gain ? `${Math.round(best.filter((v) => v >= x.gain).length / 10)}%` : "-", "total after": k.total, "worst stretch": k.worstStretch, "losing months": k.losingMonths }; }));
}

// ------------------------------------------------ 2. all facts in one model
const FACTS = Object.keys(T[0].f).filter((k) => T.filter((x) => x.f[k] != null).length > T.length * 0.7);
function ridge(train, y, lam) { // features as ranks within the training half, so odd values cannot dominate
  const S = FACTS.map((k) => train.map((i) => T[i].f[k]).filter((v) => v != null).map(Number).sort((a, b) => a - b));
  const row = (i) => FACTS.map((k, j) => { const v = T[i].f[k]; if (v == null || !S[j].length) return 0; let lo = 0, hi = S[j].length; while (lo < hi) { const m = (lo + hi) >> 1; S[j][m] < +v ? (lo = m + 1) : (hi = m); } return lo / S[j].length - 0.5; });
  const X = train.map(row), n = FACTS.length, my = sum(train.map((i) => y[i])) / train.length;
  const M = Array.from({ length: n }, (_, a) => { const q = Array.from({ length: n + 1 }, (_, b) => (b < n ? sum(X.map((v) => v[a] * v[b])) + (a === b ? lam : 0) : sum(X.map((v, i) => v[a] * (y[train[i]] - my))))); return q; });
  for (let a = 0; a < n; a++) { let p = a; for (let i = a + 1; i < n; i++) if (Math.abs(M[i][a]) > Math.abs(M[p][a])) p = i; [M[a], M[p]] = [M[p], M[a]]; for (let i = 0; i < n; i++) if (i !== a) { const f = M[i][a] / M[a][a]; if (f) for (let j = a; j <= n; j++) M[i][j] -= f * M[a][j]; } }
  const w = M.map((q, a) => q[n] / q[a]);
  return (i) => sum(row(i).map((v, j) => v * w[j]));
}
console.log(`\n== 2. ONE MODEL on ${FACTS.length} facts: trained on one half, it skips the worst third of the OTHER half`);
const clip = (r) => r.map((v) => Math.min(v, 3)); // one huge winner must not teach the model
const modelRows = [];
for (const n of Object.keys(STYLES)) for (const lam of [3, 30]) {
  const r = R[n], test = (y) => { let kept = [], skipped = [0, 0], ns = 0; for (const [tr, te, h] of [[ia, ib, 1], [ib, ia, 0]]) { const p = ridge(tr, clip(y), lam), q = te.map((i) => [p(i), i]).sort((a, b) => a[0] - b[0]), cut = Math.floor(te.length / 3); q.slice(0, cut).forEach(([, i]) => { skipped[h] += y[i]; ns++; }); kept.push(...q.slice(cut).map((v) => v[1])); } return { kept: new Set(kept), skipped, ns }; };
  const a = test(r), k = risk(r, (i) => (a.kept.has(i) ? 1 : 0)), exp = [sum(ia.map((i) => r[i])) / 3, sum(ib.map((i) => r[i])) / 3];
  modelRows.push({ style: n, strength: lam, "skipped made": `${a.skipped[0].toFixed(1)} / ${a.skipped[1].toFixed(1)}`, "a random third makes": `${exp[0].toFixed(1)} / ${exp[1].toFixed(1)}`, "total after": k.total, "before": +sum(r).toFixed(1), "worst stretch": k.worstStretch, "losing months": k.losingMonths });
}
console.table(modelRows);

// ------------------------------------------------ 3. rules about yourself
const r0 = R["hold to 15:15"], J = T.map((x) => x.f.jumpy), IV = T.map((x) => x.f.implied), RG = T.map((x) => x.f.range);
const medOf = (v) => { const q = v.filter((z) => z != null).sort((a, b) => a - b); return q[q.length >> 1]; };
const inv = (v) => { const md = medOf(v), z = v.map((q) => (q ? Math.min(1.5, Math.max(0.4, md / q)) : 1)), m = sum(z) / z.length; return (i) => z[i] / m; };
const pause = (r, losses, skip) => { let ls = 0, wait = 0; const z = r.map((v) => { if (wait) { wait--; return 0; } ls = v < 0 ? ls + 1 : 0; if (ls >= losses) { wait = skip; ls = 0; } return 1; }); return (i) => z[i]; };
const monthCap = (r, cap) => { const mo = {}; const z = r.map((v, i) => { const q = T[i].date.slice(0, 7); if ((mo[q] || 0) <= -cap) return 0; mo[q] = (mo[q] || 0) + v; return 1; }); return (i) => z[i]; };
const halfAfter = (r, losses) => { let ls = 0; const z = r.map((v) => { const s = ls >= losses ? 0.5 : 1; ls = v < 0 ? ls + 1 : 0; return s; }); return (i) => z[i]; };
const ddHalf = (r, cap) => { let c = 0, pk = 0; const z = r.map((v) => { const s = pk - c >= cap ? 0.5 : 1; c += v; pk = Math.max(pk, c); return s; }); return (i) => z[i]; };
for (const n of ["hold to 15:15", "hold, stop to entry after +0.75%"]) {
  const r = R[n], base = risk(r), rows = {};
  const put = (name, f) => { const k = risk(r, f), z = sum(r.map((_, i) => f(i))) / r.length; rows[name] = { ...k, "avg size": +z.toFixed(2), "total per 1% of worst stretch": +(k.total / -k.worstStretch).toFixed(1) }; };
  put("now", () => 1); put("half size always", () => 0.5);
  put("smaller size on jumpy stocks (10 days)", inv(J)); put("smaller size when options expect a big move", inv(IV)); put("smaller size after a wide morning range", inv(RG));
  for (const [l, s] of [[3, 1], [3, 3], [5, 3], [5, 5]]) put(`pause ${s} trade(s) after ${l} losses in a row`, pause(r, l, s));
  for (const c of [3, 5]) put(`stop for the month at -${c}%`, monthCap(r, c));
  for (const l of [2, 3]) put(`half size after ${l} losses in a row`, halfAfter(r, l));
  for (const c of [5, 8]) put(`half size while ${c}% below the best`, ddHalf(r, c));
  console.log(`\n== 3. SIZE AND PAUSE RULES, ${n} (base worst stretch ${base.worstStretch})`);
  console.table(rows);
}

// ------------------------------------------------ was the stock in F&O then?
const known = T.map((x) => x.f.oiChg != null);
console.log("\n== Stocks with a futures contract on that day / without (hold to 15:15)");
console.table({ "had futures": risk(r0, (i) => (known[i] ? 1 : 0)), "no futures then (or renamed)": risk(r0, (i) => (known[i] ? 0 : 1)) });
const by = {}; T.forEach((x, i) => { if (!known[i]) by[x.s] = [...(by[x.s] || []), x.date.slice(0, 7)]; });
console.log("without:", Object.entries(by).map(([s, d]) => `${s} ${d.length}x ${d[0]}..${d.at(-1)}`).join("; "));

// ---- 4. do the size rules lower the risk in any order of trades? Against the
// SAME average size used all the time, over 3000 reshuffled 4-year histories.
console.log("\n== 4. SIZE RULES in 3000 reshuffled histories (worst stretch, compared with the same average size all the time)");
const ddOf = (r, z) => { let c = 0, pk = 0, d = 0; for (let i = 0; i < r.length; i++) { c += r[i] * z(i); pk = Math.max(pk, c); d = Math.min(d, c - pk); } return -d; };
const RULES = { "always full size": () => () => 1, "half after 2 losses": (r) => halfAfter(r, 2), "half after 3 losses": (r) => halfAfter(r, 3), "half while 5% below best": (r) => ddHalf(r, 5), "always half size": () => () => 0.5 };
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return +s[Math.floor(p * (s.length - 1))].toFixed(1); };
for (const n of Object.keys(STYLES)) {
  const acc = Object.fromEntries(Object.keys(RULES).map((k) => [k, { dd: [], flat: [], tot: [], sz: [] }]));
  for (let k = 0; k < 3000; k++) { const p = shuffled(R[n]); for (const [name, f] of Object.entries(RULES)) { const z = f(p), sz = sum(p.map((_, i) => z(i))) / p.length, a = acc[name]; a.dd.push(ddOf(p, z)); a.flat.push(ddOf(p, () => sz)); a.tot.push(sum(p.map((v, i) => v * z(i)))); a.sz.push(sz); } }
  console.log(n);
  console.table(Object.fromEntries(Object.entries(acc).map(([k, a]) => [k, { "avg size": +(sum(a.sz) / 3000).toFixed(2), "typical total": q(a.tot, 0.5), "typical worst stretch": q(a.dd, 0.5), "same size all the time": q(a.flat, 0.5), "bad case (1 in 20)": q(a.dd, 0.95), "same size, bad case": q(a.flat, 0.95) }])));
}
