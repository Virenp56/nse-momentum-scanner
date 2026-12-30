// server/backtest/long_7day_test.js
// Can the last 7 days of chart find ONE stock a day to BUY at 09:29 (1% stop, to
// 15:15 or a 0.5% target)? Every F&O stock with >= Rs 50 Cr traded by 09:28, over
// 4 years. The 7 days are 5-minute candles, today is 1-minute candles to 09:28.
// All rules were written before any result was seen. Only saved data is read.
//   data: PART=0..3 OUT=l7_0.json node backtest/long_7day_test.js
//   test: [ONLY=model: skip the rule tables] [LAM=200] IN=l7_0.json,.. MS=ms_0.json,.. node backtest/long_7day_test.js
import fs from "fs";
import path from "path";
import { CACHE_DIR, fnoSymbols, COST_PCT } from "./lib.js";
import { corporateActionsIn } from "./newsdata.js";

const sum = (a) => { let t = 0; for (const v of a) t += v; return t; }, avg = (a) => (a.length ? sum(a) / a.length : 0), pc = (a, b) => (a / b - 1) * 100;
const NUM = ["rise today %", "gap today %", "rise since open %", "last 5 minutes %", "above morning low %", "below morning high %", "vs today's VWAP %", "money traded (Cr)", "volume vs same time, 7 days",
  "1-day change %", "3-day change %", "7-day change %", "7-day trend slope", "7-day trend smoothness", "position in 7-day range %", "vs 7-day high %", "vs 7-day VWAP %", "up days of 7", "days with higher high and low",
  "yesterday's last hour %", "yesterday's close in its range %", "usual 9:30-15:15 change, 7 days", "days a buy reached +0.5% first", "sum of 7 overnight gaps", "average day range %", "yesterday's range vs 7 days", "5-min RSI", "5-min EMA 9 vs 21 %", "5-min EMA 50 vs 200 %", "5-min MACD histogram %", "5-min Bollinger position", "5-min Bollinger width %", "volume on rising candles %", "fall from 7-day high to lowest after %"];
const BIN = ["new 7-day high", "7-day resistance broken today (2+ touches)", "just above 7-day support (2+ touches)", "double bottom in 7 days", "bull flag in 7 days", "V recovery in 7 days", "narrowest day of 7 yesterday", "inside day yesterday", "yesterday's high broken", "yesterday's low held, now rising", "above all 7 closes", "first 5 minutes green", "above first 10-minute high", "pullback in an up-trend", "rising 3 days in a row"];

async function collect() {
  const PART = +process.env.PART, read = (k) => { try { return JSON.parse(fs.readFileSync(path.join(CACHE_DIR, k.replace(/[^a-z0-9._-]/gi, "_")), "utf8")); } catch { return null; } };
  const mins = (ts) => +ts.slice(11, 13) * 60 + +ts.slice(14, 16), yms = [], ex = new Set(), out = [], stat = { noMonth: 0, split: 0 };
  for (let y = 2022, m = 12; y < 2027; m === 12 ? (y++, (m = 1)) : m++) yms.push(`${y}-${String(m).padStart(2, "0")}`);
  for (const ym of yms) for (const a of await corporateActionsIn(ym)) ex.add(`${a.s}|${a.d}`);
  const five = (s, ym) => {
    const first = `${ym}-01`, last = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5), 0)).toISOString().slice(0, 10);
    let L = read(`ux5m_${s}_${ym}`)?.data?.candles;
    if (!L && ym === "2026-12") for (let d = 30; d > 15 && !L; d--) L = read(`ux5m_${s}_${ym}_asof_2026-12-${d}`)?.data?.candles;
    if (!L) { const mid = new Date((+new Date(first) + +new Date(last)) / 2), a = mid.toISOString().slice(0, 10); mid.setUTCDate(mid.getUTCDate() + 1); L = [read(`ux5m_${s}_${first}_${a}`), read(`ux5m_${s}_${mid.toISOString().slice(0, 10)}_${last}`)].flatMap((q) => q?.data?.candles || []); }
    return L;
  };
  const ema = (a, n) => { const k = 2 / (n + 1); let e = a[0]; return a.map((v) => (e += k * (v - e))); };
  const trade = (b, e, side, tgt, be) => { // side 1 = buy, -1 = short; stop first when both are hit in one candle
    let last = e, moved = false; // be: once the trade is +be%, the stop moves to the entry price
    for (let i = 0; i < b.length && b[i].t < 915; i++) {
      if (moved && (side > 0 ? b[i].l <= e : b[i].h >= e)) return -COST_PCT;
      if (side > 0 ? b[i].l <= e * 0.99 : b[i].h >= e * 1.01) return -1 - COST_PCT;
      if (tgt && i && (side > 0 ? b[i].h >= e * (1 + tgt / 100) : b[i].l <= e * (1 - tgt / 100))) return tgt - COST_PCT;
      if (be && side * pc(side > 0 ? b[i].h : b[i].l, e) >= be) moved = true;
      last = b[i].c;
    }
    return side * pc(last, e) - COST_PCT;
  };
  for (const s of [...new Set(await fnoSymbols())].sort().filter((_, i) => i % 4 === PART)) {
    const days = new Map();
    for (const ym of yms) { const L = five(s, ym); if (!L.length) stat.noMonth++; for (const [ts, o, h, l, c, v] of L) { const t = mins(ts), d = ts.slice(0, 10); if (t < 555 || t >= 930) continue; if (!days.has(d)) days.set(d, []); days.get(d).push({ t, o, h, l, c, v: v || 0 }); } }
    const K = [...days.keys()].sort(); for (const q of days.values()) q.sort((a, b) => a.t - b.t);
    const S = K.map((d) => { const b = days.get(d), a = b.findIndex((x) => x.t >= 570), in30 = b.slice(Math.max(0, a)); return { d, b, o: b[0].o, c: b.at(-1).c, h: Math.max(...b.map((x) => x.h)), l: Math.min(...b.map((x) => x.l)), v15: sum(b.filter((x) => x.t < 570).map((x) => x.v)), day: a >= 0 ? pc((b.findLast((x) => x.t < 915) || b.at(-1)).c, b[a].o) : 0, hit: a >= 0 && trade(in30, b[a].o, 1, 0.5) > 0 ? 1 : 0 }; });
    let M = null, mym = "";
    for (let i = 7; i < K.length; i++) {
      const date = K[i], ym = date.slice(0, 7);
      if (date < "2022-12-19" || date > "2026-12-16" || ex.has(`${s}|${date}`)) continue;
      if (ym !== mym) { mym = ym; M = read(`um1_${s}_${ym}`) || (ym === "2026-12" ? read(`um1_${s}_${ym}_2026-12-17`) : null); }
      const all = (M?.[date] || []).map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v })), m = all.filter((b) => b.t < 568), sell = all.find((b) => b.t === 569);
      if (m.length < 5 || !sell) continue;
      const px = m.at(-1).c, vol = sum(m.map((b) => b.v)), crore = (vol * px) / 1e7;
      if (crore < 50) continue;
      const W = S.slice(i - 7, i), y = W[6], B = W.flatMap((q) => q.b);
      if (W.some((q, k) => k && Math.abs(pc(q.o, W[k - 1].c)) > 20) || Math.abs(pc(m[0].o, y.c)) > 20) { stat.split++; continue; }
      const c = [...B.map((b) => b.c), px], n = c.length, h7 = Math.max(...W.map((q) => q.h)), l7 = Math.min(...W.map((q) => q.l)), mh = Math.max(...m.map((b) => b.h)), ml = Math.min(...m.map((b) => b.l)), vwap = (q) => sum(q.map((b) => ((b.h + b.l + b.c) / 3) * b.v)) / (sum(q.map((b) => b.v)) || 1);
      const mx = (n - 1) / 2, my = avg(c), sxx = (n * (n * n - 1)) / 12, sxy = sum(c.map((v, k) => (k - mx) * (v - my))), syy = sum(c.map((v) => (v - my) ** 2)) || 1, slope = ((sxy / sxx) / my) * 100 * 75;
      const df = c.slice(-15).map((v, k, a) => (k ? v - a[k - 1] : 0)), up = sum(df.filter((v) => v > 0)), dn = -sum(df.filter((v) => v < 0)), e9 = ema(c, 9).at(-1), e21 = ema(c, 21).at(-1), e50 = ema(c, 50).at(-1), e200 = ema(c, 200).at(-1), a12 = ema(c, 12), a26 = ema(c, 26), mac = a12.map((v, k) => v - a26[k]), sg = ema(mac, 9).at(-1);
      const c20 = c.slice(-20), m20 = avg(c20), sd = Math.sqrt(avg(c20.map((v) => (v - m20) ** 2))) || 1e-9, rg = W.map((q) => pc(q.h, q.l)), hiAt = B.findIndex((b) => b.h === h7), loAfter = Math.min(...B.slice(hiAt).map((b) => b.l), ml), five5 = m.filter((b) => b.t < 560), ten = m.filter((b) => b.t < 565);
      const num = [pc(px, y.c), pc(m[0].o, y.c), pc(px, m[0].o), pc(px, m.findLast((b) => b.t < 563)?.c ?? m[0].o), pc(px, ml), pc(px, mh), pc(px, vwap(m)), crore, vol / (avg(W.map((q) => q.v15)) || 1),
        pc(y.c, W[5].c), pc(y.c, W[3].c), pc(y.c, W[0].o), slope, Math.sign(slope) * ((sxy * sxy) / (sxx * syy)), ((px - l7) / (h7 - l7 || 1)) * 100, pc(px, h7), pc(px, vwap(B)), W.filter((q, k) => q.c > (k ? W[k - 1].c : q.o)).length, W.filter((q, k) => k && q.h > W[k - 1].h && q.l > W[k - 1].l).length,
        pc(y.c, y.b.findLast((b) => b.t < 870)?.c ?? y.o), ((y.c - y.l) / (y.h - y.l || 1)) * 100, avg(W.map((q) => q.day)), sum(W.map((q) => q.hit)), sum(W.slice(1).map((q, k) => pc(q.o, W[k].c))), avg(rg), rg[6] / avg(rg), up + dn ? (100 * up) / (up + dn) : 50, pc(e9, e21), pc(e50, e200), ((mac.at(-1) - sg) / px) * 100, (px - m20) / (2 * sd), ((4 * sd) / m20) * 100, (100 * sum(B.filter((b) => b.c > b.o).map((b) => b.v))) / (sum(B.map((b) => b.v)) || 1), pc(loAfter, h7)];
      const touch = (key, p, t) => W.filter((q) => Math.abs(pc(q[key], p)) <= t).length, up7 = pc(y.c, W[0].o), poleTop = Math.max(...W.slice(0, 5).map((q) => q.h)), rest = W.slice(5), li = W.findIndex((q) => q.l === l7);
      const bin = [px > h7, W.some((q) => touch("h", q.h, 0.4) >= 2 && y.c < q.h && px > q.h), W.some((q) => touch("l", q.l, 0.4) >= 2 && px > q.l && pc(px, q.l) < 0.7), W.some((q, k) => W.some((z, j) => j >= k + 2 && Math.abs(pc(q.l, z.l)) < 0.5 && Math.min(q.l, z.l) <= l7 * 1.003 && pc(Math.max(...W.slice(k, j + 1).map((x) => x.h)), l7) > 3) && px > q.l),
        pc(poleTop, W[0].l) > 6 && Math.min(...rest.map((q) => q.l)) > poleTop - 0.5 * (poleTop - W[0].l) && Math.max(...rest.map((q) => q.h)) <= poleTop * 1.005, li >= 2 && li <= 5 && pc(l7, W[0].h) < -4 && pc(px, l7) > 4, rg[6] === Math.min(...rg), y.h <= W[5].h && y.l >= W[5].l, px > y.h, ml > y.l && px > m[0].o, px > Math.max(...W.map((q) => q.c)), five5.length && five5.at(-1).c > m[0].o, px > Math.max(...ten.map((b) => b.h)), up7 > 3 && pc(px, h7) < -1 && pc(px, h7) > -4 && px > e200, y.c > W[5].c && W[5].c > W[4].c && W[4].c > W[3].c];
      const P = [sell, ...S[i].b.filter((b) => b.t >= 570)];
      out.push([date, s, num.map((v) => +v.toFixed(3)), bin.map((v) => (v ? 1 : 0)), ...[[1, 0], [1, 0.5], [-1, 0], [-1, 0.5], [-1, 0, 0.75]].map(([sd1, t, be]) => +trade(P, sell.o, sd1, t, be).toFixed(3)), P[1] ? +trade(P.slice(1), P[1].o, -1, 0).toFixed(3) : 0]); // last: short sold at 09:30
    }
  }
  fs.writeFileSync(process.env.OUT, JSON.stringify(out));
  console.log(`part ${PART}: ${out.length} stock-mornings`, JSON.stringify(stat));
}

function test() {
  const X = process.env.IN.split(",").flatMap((f) => JSON.parse(fs.readFileSync(f, "utf8"))).map(([d, s, n, b, hold, quick, short]) => ({ d, s, n, b, hold, quick, short }));
  const live = new Set(process.env.MS.split(",").flatMap((f) => JSON.parse(fs.readFileSync(f, "utf8"))).filter((x) => x.f.crore >= 50).map((x) => x.date));
  const D = new Map(); for (const x of X) { if (!D.has(x.d)) D.set(x.d, []); D.get(x.d).push(x); }
  const dates = [...D.keys()].sort(), H = (d) => (d < "2024-12-01" ? 0 : 1);
  for (const q of D.values()) { const md = q.map((x) => x.n[0]).sort((a, b) => a - b)[q.length >> 1]; for (const x of q) x.n.push(x.n[0] - md); } const NM = [...NUM, "rise vs the other stocks %"];
  let seed = 5; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  console.log(`${X.length} stock-mornings, ${dates.length} days, about ${(X.length / dates.length).toFixed(0)} stocks a day; ${NM.length} chart numbers, ${BIN.length} patterns`);
  const half = (f) => [0, 1].map((h) => avg(X.filter((x) => H(x.d) === h).map(f)).toFixed(3)).join(" / ");
  console.log(`average of ALL stocks, after ${COST_PCT}% cost: buy and hold to 15:15 ${half((x) => x.hold)}; buy with 0.5% target ${half((x) => x.quick)}; short and hold ${half((x) => x.short)}`);
  const U = { "all stocks": () => true, "up 3-9.5% today": (x) => x.n[0] >= 3 && x.n[0] <= 9.5, "up 0.5-3% today": (x) => x.n[0] >= 0.5 && x.n[0] < 3, "down 1-9.5% today (rebound)": (x) => x.n[0] <= -1 && x.n[0] >= -9.5 };
  const stats = (L) => { let c = 0, pk = 0, dd = 0, w = 0; const h = [0, 0]; for (const [d, v] of L) { c += v; h[H(d)] += v; if (v > 0) w++; pk = Math.max(pk, c); dd = Math.min(dd, c - pk); } return { trades: L.length, total: +c.toFixed(1), halves: h.map((v) => v.toFixed(1)).join(" / "), "won%": Math.round((100 * w) / (L.length || 1)), "worst stretch": +dd.toFixed(1), h }; };
  if (process.env.ONLY !== "model") for (const st of ["hold", "quick"]) for (const [un, uf] of Object.entries(U)) {
    const Q = dates.map((d) => [d, D.get(d).filter(uf)]).filter((q) => q[1].length), rules = [];
    const one = (name, f, ok = () => true) => { const L = []; for (const [d, q] of Q) { let b = null, v = -Infinity; for (const x of q) if (ok(x) && f(x) > v) { v = f(x); b = x; } if (b) L.push([d, b[st]]); } if (L.length >= 60) rules.push({ name, ...stats(L) }); };
    NM.forEach((k, i) => { one(`highest ${k}`, (x) => x.n[i]); one(`lowest ${k}`, (x) => -x.n[i]); });
    BIN.forEach((k, i) => { one(`${k}, biggest riser`, (x) => x.n[0], (x) => x.b[i]); one(`${k}, most volume`, (x) => x.n[8], (x) => x.b[i]); });
    const best = [], base = []; // luck: random stock each day, as many rules as tried
    for (let k = 0; k < 150; k++) { let mx = -Infinity; for (const r of rules) { let h = [0, 0]; const p = r.trades / Q.length; for (const [d, q] of Q) if (p >= 1 || rnd() < p) h[H(d)] += q[Math.floor(rnd() * q.length)][st]; base.push(h[0] + h[1]); mx = Math.max(mx, Math.min(h[0], h[1])); } best.push(mx); }
    const both = rules.map((r) => ({ ...r, worse: Math.min(...r.h) })).sort((a, b) => b.worse - a.worse);
    console.log(`\n== BUY, ${st === "hold" ? "1% stop, hold to 15:15" : "1% stop, 0.5% target"}; ${un}: ${Q.length} days, ${rules.length} rules, ${both.filter((r) => r.worse > 0).length} made money in both halves; a random stock makes ${avg(base).toFixed(0)}`);
    console.table(both.slice(0, 5).map(({ h, worse, ...r }) => ({ ...r, "luck does as well": `${Math.round((100 * best.filter((v) => v >= worse).length) / best.length)}%` })));
  }
  // all chart facts together, learned on one half, used on the other
  const F = NM.length + BIN.length, LAM = +(process.env.LAM || 200); // LAM: how careful the model is
  for (const q of D.values()) { for (const x of q) x.z = new Float64Array(F); for (let i = 0; i < NM.length; i++) [...q].sort((a, b) => a.n[i] - b.n[i]).forEach((x, k) => { x.z[i] = q.length > 1 ? k / (q.length - 1) - 0.5 : 0; }); for (const x of q) x.b.forEach((v, i) => { x.z[NM.length + i] = v - 0.5; }); }
  console.log("\n== ALL FACTS TOGETHER: learned on one half, used on the other; best-scored stock each day");
  const rows = [];
  for (const st of ["hold", "quick", "short"]) {
    for (const h of [0, 1]) {
      const A = Array.from({ length: F }, () => new Float64Array(F + 1));
      for (const [d, q] of D) if (H(d) === h) { const m = avg(q.map((x) => Math.min(3, x[st]))); for (const x of q) { const y = Math.min(3, x[st]) - m; for (let a = 0; a < F; a++) { const v = x.z[a]; if (!v) continue; for (let b = 0; b < F; b++) A[a][b] += v * x.z[b]; A[a][F] += v * y; } } }
      for (let a = 0; a < F; a++) A[a][a] += LAM;
      for (let a = 0; a < F; a++) for (let i = 0; i < F; i++) if (i !== a) { const f = A[i][a] / A[a][a]; if (f) for (let j = a; j <= F; j++) A[i][j] -= f * A[a][j]; }
      const w = A.map((r, a) => r[F] / r[a]); for (const [d, q] of D) if (H(d) !== h) for (const x of q) x[`p${st}`] = sum(w.map((v, a) => v * x.z[a]));
    }
    const pick = (ok, ds = dates) => stats(ds.flatMap((d) => { const q = D.get(d).filter(ok); return q.length ? [[d, q.reduce((a, b) => (b[`p${st}`] > a[`p${st}`] ? b : a))[st]]] : []; }));
    const add = (n, s) => { const { h, ...r } = s; rows.push({ test: `${st === "short" ? "SHORT, hold" : st === "hold" ? "BUY, hold" : "BUY, 0.5% target"}: ${n}`, ...r }); };
    add("best of all", pick(() => true)); if (st === "short") {
      add("best of all, days with a live pick", pick(() => true, dates.filter((d) => live.has(d)))); add("best of all, days without a live pick", pick(() => true, dates.filter((d) => !live.has(d))));
      add("only stocks not down 3% yet", pick((x) => x.n[0] > -3)); add("only stocks not down 3% yet, days without a live pick", pick((x) => x.n[0] > -3, dates.filter((d) => !live.has(d)))); add("only stocks down 3-9.5%", pick((x) => x.n[0] <= -3 && x.n[0] >= -9.5));
      const no = dates.filter((d) => !live.has(d)), rs = Array.from({ length: 300 }, () => sum(no.map((d) => D.get(d)[Math.floor(rnd() * D.get(d).length)].short))).sort((a, b) => a - b); console.log(`random short on days without a live pick: typical ${rs[150].toFixed(1)}, 1 in 20 times above ${rs[285].toFixed(1)}`);
    } else { add("best of stocks up 3-9.5%", pick(U["up 3-9.5% today"])); add("best of all, days without a live short pick", pick(() => true, dates.filter((d) => !live.has(d)))); }
  }
  const fall = stats(dates.flatMap((d) => { const q = D.get(d).filter((x) => x.n[0] <= -3 && x.n[0] >= -9.5); return q.length ? [[d, q.reduce((a, b) => (b.n[0] < a.n[0] ? b : a)).short]] : []; })); delete fall.h;
  rows.push({ test: "for comparison, SHORT, hold: biggest faller 3-9.5%", ...fall });
  console.table(rows);
}
await (process.env.OUT ? collect() : test());
process.exit(0);
