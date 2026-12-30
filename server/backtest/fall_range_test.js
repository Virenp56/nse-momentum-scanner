// server/backtest/fall_range_test.js
// Would another range of falls (e.g. only 3-5%) pick better than 3-9.5%? Same
// routine as the app: pick at 09:28 (results stocks first, else biggest faller in
// the range; under Rs 50 Cr = no trade), sell 09:29, buy back at 09:31 if the
// 09:30 pick differs, 1% stop, to 15:15 or a 0.5% target, 0.1% cost.
// Prices: 1-minute to 09:31, then 5-minute candles. Only saved data is read.
//   data: PART=0..3 OUT=fr_0.json node backtest/fall_range_test.js
//   test: IN=fr_0.json,.. [CSV=picks.csv] node backtest/fall_range_test.js
import fs from "fs";
import path from "path";
import { CACHE_DIR, fnoSymbols, COST_PCT } from "./lib.js";
import { boardMeetingsIn, corporateActionsIn } from "./newsdata.js";

const read = (k) => { try { return JSON.parse(fs.readFileSync(path.join(CACHE_DIR, k.replace(/[^a-z0-9._-]/gi, "_")), "utf8")); } catch { return null; } };
const sum = (a) => { let t = 0; for (const v of a) t += v; return t; }, mins = (ts) => +ts.slice(11, 13) * 60 + +ts.slice(14, 16), yms = [];
for (let y = 2022, m = 12; y < 2027; m === 12 ? (y++, (m = 1)) : m++) yms.push(`${y}-${String(m).padStart(2, "0")}`);

async function collect() {
  const PART = +process.env.PART, out = [];
  const month5 = (s, ym) => {
    const first = `${ym}-01`, last = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5), 0)).toISOString().slice(0, 10); let L = read(`ux5m_${s}_${ym}`)?.data?.candles;
    if (!L && ym === "2026-12") for (let d = 30; d > 15 && !L; d--) L = read(`ux5m_${s}_${ym}_asof_2026-12-${d}`)?.data?.candles;
    if (!L) { const mid = new Date((+new Date(first) + +new Date(last)) / 2), a = mid.toISOString().slice(0, 10); mid.setUTCDate(mid.getUTCDate() + 1); L = [read(`ux5m_${s}_${first}_${a}`), read(`ux5m_${s}_${mid.toISOString().slice(0, 10)}_${last}`)].flatMap((q) => q?.data?.candles || []); }
    const M = {}; for (const [ts, o, h, l, c, v] of L) { const t = mins(ts); if (t >= 555 && t < 930) (M[ts.slice(0, 10)] ||= []).push([t, o, h, l, c, v || 0]); } for (const q of Object.values(M)) q.sort((a, b) => a[0] - b[0]); return M;
  };
  const trade = (b, e, tgt) => { let last = e, t = b[0]?.[0]; for (let i = 0; i < b.length && b[i][0] < 915; i++) { t = b[i][0]; if (b[i][2] >= e * 1.01) return [-1 - COST_PCT, "stop", t]; if (tgt && i && b[i][3] <= e * (1 - tgt / 100)) return [tgt - COST_PCT, "target", t]; last = b[i][4]; } return [(1 - last / e) * 100 - COST_PCT, "15:15", 915]; };
  for (const s of [...new Set(await fnoSymbols())].sort().filter((_, i) => i % 4 === PART)) {
    const day = []; for (let y = 2022; y <= 2026; y++) { let j = read(`uxdy_${s}_${y}`); if (y === 2026) for (let d = 30; d > 15 && !j; d--) j = read(`uxdy_${s}_2026_2026-12-${d}`); for (const c of j?.data?.candles || []) day.push([c[0].slice(0, 10), c[4]]); } day.sort((a, b) => (a[0] < b[0] ? -1 : 1));
    for (const ym of yms) {
      const M = read(`um1_${s}_${ym}`) || (ym === "2026-12" ? read(`um1_${s}_${ym}_2026-12-17`) : null); if (!M) continue; const F = month5(s, ym);
      for (const date of Object.keys(M)) {
        if (date < "2022-12-19" || date > "2026-12-16") continue;
        const prev = day.findLast((q) => q[0] < date)?.[1], f = F[date] || [], one = M[date], m = one.filter((b) => b[0] < 568), g = f.filter((b) => b[0] + 5 <= 570); if (!prev || !m.length) continue;
        const px = m.at(-1)[4], p = (px / prev - 1) * 100, cr = (sum(m.map((b) => b[5])) * px) / 1e7, px3 = g.at(-1)?.[4], p3 = px3 ? (px3 / prev - 1) * 100 : 99, cr3 = px3 ? (sum(g.map((b) => b[5])) * px3) / 1e7 : 0;
        if (p > -2 && p3 > -2) continue;
        const sell = one.find((b) => b[0] === 569), b571 = one.find((b) => b[0] === 571), r = { d: date, s, p, cr, p3, cr3 };
        if (sell && f.length) { const e = sell[1], P = [sell, ...f.filter((b) => b[0] >= 570)], early = one.filter((b) => b[0] >= 569 && b[0] < 571); r.e = e; r.hold = trade(P, e, 0); r.quick = trade(P, e, 0.5); r.bail = early.some((b) => b[2] >= e * 1.01) ? -1 - COST_PCT : b571 ? (1 - b571[1] / e) * 100 - COST_PCT : null; }
        out.push(r);
      }
    }
  }
  fs.writeFileSync(process.env.OUT, JSON.stringify(out)); console.log(`part ${PART}: ${out.length}`);
}

async function test() {
  const X = process.env.IN.split(",").flatMap((f) => JSON.parse(fs.readFileSync(f, "utf8"))), meet = new Map(), ex = new Set(), first = new Map(); let files = 0;
  for (const ym of ["2022-11", ...yms]) { for (const a of await corporateActionsIn(ym)) ex.add(`${a.s}|${a.d}`); for (const m of await boardMeetingsIn(ym)) if (m.results) meet.set(`${m.s}|${m.d}`, 1); }
  const D = new Map(); for (const x of X) { if (!D.has(x.d)) D.set(x.d, []); D.get(x.d).push(x); }
  const cal = []; for (let y = 2022; y <= 2026; y++) { let j = read(`uxdy_RELIANCE_${y}`); if (y === 2026) for (let d = 30; d > 15 && !j; d--) j = read(`uxdy_RELIANCE_2026_2026-12-${d}`); for (const c of j?.data?.candles || []) cal.push(c[0].slice(0, 10)); } cal.sort();
  const dates = cal.filter((d) => d >= "2022-12-19" && d <= "2026-12-16");
  for (const d of cal) { const j = d >= "2022-12-01" ? read(`fosum_${d}`) : null; if (!j) continue; files++; for (const s in j) if (j[s].exps?.length && !first.has(s)) first.set(s, files === 1 ? "0" : d); }
  for (const [d, q] of D) { const pd = cal.filter((c) => c < d).at(-1); for (const x of q) { x.ex = ex.has(`${x.s}|${d}`); x.res = meet.has(`${x.s}|${d}`) || meet.has(`${x.s}|${pd}`); x.fo = first.has(x.s) && first.get(x.s) < d; } }
  // lo-hi: range; only: no trade when the biggest faller of the wide range is outside it; check: range of the 09:30 check
  const picks = (lo, hi, { only = false, wide930 = false, fo = false } = {}) => dates.flatMap((d) => {
    const rank = (k, c, a, b) => { const q = (D.get(d) || []).filter((x) => !x.ex && (!fo || x.fo) && -x[k] >= a && -x[k] <= b && x[c] >= 5).sort((x, y) => x[k] - y[k]); return q.find((x) => x.res) || q[0]; };
    const x = only ? rank("p", "cr", 3, 9.5) : rank("p", "cr", lo, hi); if (!x || -x.p < lo || -x.p > hi || x.cr < 50 || !x.hold) return [];
    const f = rank("p3", "cr3", lo, wide930 || only ? 9.5 : hi), same = f?.s === x.s, bail = !same && x.bail != null;
    return [{ d, x, bail, hold: bail ? x.bail : x.hold[0], quick: bail ? x.bail : x.quick[0] }];
  });
  const stat = (L, st) => { let c = 0, pk = 0, dd = 0, ls = 0, ml = 0; const h = [0, 0], y = {}; for (const t of L) { const v = t[st]; c += v; h[t.d < "2024-12-01" ? 0 : 1] += v; y[t.d.slice(0, 4)] = (y[t.d.slice(0, 4)] || 0) + v; pk = Math.max(pk, c); dd = Math.min(dd, c - pk); ls = v < 0 ? ls + 1 : 0; ml = Math.max(ml, ls); } const w = L.filter((t) => t[st] > 0).length; return { trades: L.length, won: w, lost: L.length - w, "won%": Math.round((100 * w) / L.length), total: +c.toFixed(1), "per trade": +(c / L.length).toFixed(3), halves: h.map((v) => v.toFixed(0)).join(" / "), years: Object.values(y).map((v) => v.toFixed(0)).join(" / "), worst: +dd.toFixed(1), "losses in row": ml, "bought back 09:31": L.filter((t) => t.bail).length }; };
  console.log(`${dates.length} trading days, ${X.length} falling stock-days`);
  const V = { "NOW 3-9.5%": picks(3, 9.5), "3-5%": picks(3, 5), "3-5%, 09:30 check up to 9.5%": picks(3, 5, { wide930: true }), "trade only if today's pick is down 3-5%": picks(3, 5, { only: true }), "pick is down 5-9.5%": picks(5, 9.5, { only: true }), "3-4%": picks(3, 4), "3-3.5%": picks(3, 3.5), "3-3.75%": picks(3, 3.75), "3-4.25%": picks(3, 4.25), "3.25-4.25%": picks(3.25, 4.25), "3-4%, 09:30 check up to 9.5%": picks(3, 4, { wide930: true }), "3-4%, only stocks in F&O then": picks(3, 4, { fo: true }), "3-4.5%": picks(3, 4.5), "3-5.5%": picks(3, 5.5), "3-6%": picks(3, 6), "3-7%": picks(3, 7), "NOW, only stocks in F&O then": picks(3, 9.5, { fo: true }), "3-5%, only stocks in F&O then": picks(3, 5, { fo: true }) };
  for (const st of ["hold", "quick"]) { console.log(`\n== ${st === "hold" ? "HOLD TO 15:15" : "0.5% TARGET"}, 1% stop`); console.table(Object.fromEntries(Object.entries(V).map(([n, L]) => [n, stat(L, st)]))); }
  const bands = [[3, 4], [4, 5], [5, 6], [6, 7], [7, 9.5]]; console.log("\n== the current picks, by how far they had fallen"); for (const st of ["hold", "quick"]) console.table(Object.fromEntries(bands.map(([a, b]) => [`${st} ${a}-${b}%`, stat(V["NOW 3-9.5%"].filter((t) => -t.x.p >= a && -t.x.p < b + (b === 9.5 ? 0.01 : 0)), st)])));
  // is the difference between the two routines on the days they differ more than luck?
  const A = new Map(V["NOW 3-9.5%"].map((t) => [t.d, t])), B = new Map(V["3-5%"].map((t) => [t.d, t]));
  for (const st of ["hold", "quick"]) { const diff = dates.map((d) => (B.get(d)?.[st] || 0) - (A.get(d)?.[st] || 0)).filter((v) => v), z = sum(diff) / Math.sqrt(sum(diff.map((v) => v * v))); console.log(`${st}: 3-5% minus now = ${sum(diff).toFixed(1)} over ${diff.length} days that differ; strength ${z.toFixed(2)} (2 or more would be unusual)`); }
  let seed = 9; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const rng = [[3, 3.5], [3, 3.75], [3, 4], [3, 4.25], [3, 4.5], [3, 5], [3, 5.5], [3, 6], [3, 7], [4, 6], [5, 9.5]], base = V["NOW 3-9.5%"];
  for (const st of ["hold", "quick"]) { // shuffle the results of the current picks between days of the same half: how good does the best range look by chance?
    const real = rng.map(([a, b]) => { const L = base.filter((t) => -t.x.p >= a && -t.x.p < b + 1e-9); return sum(L.map((t) => t[st])) / Math.sqrt(L.length); }), top = Math.max(...real), m = [0, 1].map((h) => base.map((t, i) => [i, t]).filter((q) => (q[1].d < "2024-12-01" ? 0 : 1) === h).map((q) => q[0])); let n = 0;
    for (let k = 0; k < 2000; k++) { const v = base.map((t) => t[st]); for (const g of m) for (let i = g.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [v[g[i]], v[g[j]]] = [v[g[j]], v[g[i]]]; } if (Math.max(...rng.map(([a, b]) => { let t = 0, c = 0; base.forEach((q, i) => { if (-q.x.p >= a && -q.x.p < b + 1e-9) { t += v[i]; c++; } }); return t / Math.sqrt(c); })) >= top) n++; }
    console.log(`${st}: best range among the current picks is ${rng[real.indexOf(top)].join("-")}%; chance does as well ${(n / 20).toFixed(0)}% of the time`);
  }
  const s34 = V["3-4%"]; for (const [n, L] of [["bought back at 09:31", s34.filter((t) => t.bail)], ["kept", s34.filter((t) => !t.bail)]]) console.log(`3-4%, ${n}: ${L.length} trades, 0.5% target ${sum(L.map((t) => t.quick)).toFixed(1)}, hold ${sum(L.map((t) => t.hold)).toFixed(1)}`);
  if (process.env.CSV) {
    const T = (t) => `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`, L = V["3-5%"], g = (d) => A.get(d);
    fs.writeFileSync(process.env.CSV, "\ufeff" + ["Date,Stock (3-5% rule),Fall at 9:28 %,Traded Rs Cr,Results news,Sold at 9:29,Hold: how it ended,Hold: about when,Hold: result %,Hold: won,0.5% target: how it ended,0.5% target: result %,0.5% target: won,Current rule's stock,Current rule: hold result %",
      ...dates.map((d) => { const t = L.find((q) => q.d === d), n = g(d), tail = n ? `${n.x.s},${n.hold.toFixed(2)}` : "no trade,"; if (!t) return `${d},no trade,,,,,,,,,,,,${tail}`; const end = (r) => (t.bail ? "bought back 9:31" : r[1] === "stop" ? "1% stop" : r[1] === "target" ? "target" : "3:15 PM"); return [d, t.x.s, t.x.p.toFixed(2), t.x.cr.toFixed(0), t.x.res ? "yes" : "no", t.x.e, end(t.x.hold), t.bail ? "9:31" : T(t.x.hold[2]), t.hold.toFixed(2), t.hold > 0 ? "won" : "lost", end(t.x.quick), t.quick.toFixed(2), t.quick > 0 ? "won" : "lost", tail].join(","); })].join("\r\n"));
    console.log(`list saved: ${process.env.CSV}`);
  }
}
await (process.env.OUT ? collect() : test());
process.exit(0);
