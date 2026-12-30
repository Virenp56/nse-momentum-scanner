// server/backtest/chart_patterns_data.js
// Step 1 of 2 for chart_patterns_test.js. For every F&O stock that was down
// 3-9.5% at 09:28 with >= Rs 50 Cr traded (not only the pick), records which
// chart patterns, support / resistance situations and indicators were visible at
// 09:28, and what a short sold at 09:29 made (1% stop; to 15:15, or 0.5% target).
// Every rule was written before any result was seen. Only saved data is read.
//   candle patterns on 4 charts: d1 = days up to yesterday, d0 = with today so
//   far, m5 = today's 5-minute candles, m1 = today's 1-minute candles.
// Usage: [PIVOT=3 TOLX=1] PART=0..3 OUT=file.json node backtest/chart_patterns_data.js
import fs from "fs";
import path from "path";
import { CACHE_DIR, fnoSymbols, COST_PCT } from "./lib.js";
import { corporateActionsIn } from "./newsdata.js";

const PART = +process.env.PART, PARTS = 4;
// Other definitions of the chart shapes, to check a finding: PIVOT = days on each side of a swing point, TOLX = how equal two tops must be
const PIVOT = +(process.env.PIVOT || 3), TOLX = +(process.env.TOLX || 1);
const read = (key) => { try { return JSON.parse(fs.readFileSync(path.join(CACHE_DIR, key.replace(/[^a-z0-9._-]/gi, "_")), "utf8")); } catch { return null; } };
const recent = Array.from({ length: 16 }, (_, i) => `2026-12-${30 - i}`);
const firstOf = (keys) => { for (const k of keys) { const j = read(k); if (j) return j; } return null; };
const sum = (a) => a.reduce((x, y) => x + y, 0), avg = (a) => (a.length ? sum(a) / a.length : null), pc = (a, b) => (a / b - 1) * 100;
const mins = (ts) => +ts.slice(11, 13) * 60 + +ts.slice(14, 16);

function dailyOf(s) {
  const D = [];
  for (let y = 2021; y <= 2026; y++) {
    const j = y < 2026 ? read(`uxdy_${s}_${y}`) : firstOf([...recent.map((d) => `uxdy_${s}_2026_${d}`), `uxdy_${s}_2026`]);
    for (const [ts, o, h, l, c, v] of j?.data?.candles || []) D.push({ d: ts.slice(0, 10), o, h, l, c, v: v || 0 });
  }
  return D.sort((a, b) => (a.d < b.d ? -1 : 1));
}
function month5(s, ym) {
  const last = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5), 0)).toISOString().slice(0, 10), first = `${ym}-01`;
  let j = read(`ux5m_${s}_${ym}`) || (ym === "2026-12" ? firstOf(recent.map((d) => `ux5m_${s}_${ym}_asof_${d}`)) : null), L = j?.data?.candles;
  if (!L) {
    const mid = new Date((+new Date(first) + +new Date(last)) / 2), m = mid.toISOString().slice(0, 10);
    mid.setUTCDate(mid.getUTCDate() + 1);
    L = [read(`ux5m_${s}_${first}_${m}`), read(`ux5m_${s}_${mid.toISOString().slice(0, 10)}_${last}`)].flatMap((q) => q?.data?.candles || []);
  }
  const M = {};
  for (const [ts, o, h, l, c, v] of L) (M[ts.slice(0, 10)] ||= []).push({ t: mins(ts), o, h, l, c, v: v || 0 });
  for (const k of Object.values(M)) k.sort((a, b) => a.t - b.t);
  return M;
}

// ------------------------------------------------------------ candle patterns
function candles(C) {
  const n = C.length, k = (i) => C[n - i], R = {}, body = (b) => Math.abs(b.c - b.o), rng = (b) => b.h - b.l || 1e-9;
  const red = (b) => b.c < b.o, green = (b) => b.c > b.o, us = (b) => b.h - Math.max(b.o, b.c), ls = (b) => Math.min(b.o, b.c) - b.l;
  const base = C.slice(Math.max(0, n - 11), n - 1), ab = avg((base.length ? base : C).map(body)) || 1e-9, ar = avg((base.length ? base : C).map(rng)) || 1e-9;
  const big = (b) => body(b) > 1.2 * ab, small = (b) => body(b) < 0.6 * ab, doji = (b) => body(b) <= 0.1 * rng(b), mid = (b) => (b.o + b.c) / 2;
  const near = (a, b) => Math.abs(a - b) <= 0.1 * ar, top = (b) => Math.max(b.o, b.c), bot = (b) => Math.min(b.o, b.c);
  const trend = (i) => { const p = C.slice(Math.max(0, n - i - 8), n - i).map((b) => b.c); return p.length < 3 ? 0 : k(i + 1).c - p[0]; }; // before candle i
  const up = (i) => trend(i) > 0, dn = (i) => trend(i) < 0, put = (name, v) => { R[name] = v ? 1 : 0; };
  const a = k(1), b = k(2), c = k(3), d = k(4), e = k(5);
  if (!a) return R;
  put("doji", doji(a)); put("dragonfly doji", doji(a) && ls(a) > 0.6 * rng(a)); put("gravestone doji", doji(a) && us(a) > 0.6 * rng(a)); put("long-legged doji", doji(a) && ls(a) > 0.3 * rng(a) && us(a) > 0.3 * rng(a));
  put("spinning top", !doji(a) && body(a) < 0.35 * rng(a) && us(a) > body(a) && ls(a) > body(a));
  put("red marubozu", red(a) && body(a) > 0.9 * rng(a)); put("green marubozu", green(a) && body(a) > 0.9 * rng(a)); put("long red", red(a) && big(a)); put("long green", green(a) && big(a));
  const ham = ls(a) >= 2 * body(a) && us(a) <= 0.15 * rng(a), inv = us(a) >= 2 * body(a) && ls(a) <= 0.15 * rng(a);
  put("hammer", ham && dn(1)); put("hanging man", ham && up(1)); put("inverted hammer", inv && dn(1)); put("shooting star", inv && up(1)); put("long lower tail", ls(a) > 0.5 * rng(a)); put("long upper tail", us(a) > 0.5 * rng(a));
  put("bearish belt hold", red(a) && big(a) && us(a) < 0.05 * rng(a) && up(1)); put("bullish belt hold", green(a) && big(a) && ls(a) < 0.05 * rng(a) && dn(1));
  if (!b) return R;
  put("bearish engulfing", green(b) && red(a) && a.o >= b.c && a.c <= b.o && body(a) > body(b)); put("bullish engulfing", red(b) && green(a) && a.o <= b.c && a.c >= b.o && body(a) > body(b));
  const har = body(b) > body(a) && top(a) <= top(b) && bot(a) >= bot(b) && big(b);
  put("bearish harami", har && green(b)); put("bullish harami", har && red(b)); put("harami cross", har && doji(a));
  put("piercing line", red(b) && big(b) && green(a) && a.o < b.c && a.c > mid(b) && a.c < b.o); put("dark cloud cover", green(b) && big(b) && red(a) && a.o > b.c && a.c < mid(b) && a.c > b.o);
  put("tweezer top", near(a.h, b.h) && green(b) && red(a)); put("tweezer bottom", near(a.l, b.l) && red(b) && green(a));
  put("bearish kicker", green(b) && red(a) && a.o < b.o); put("bullish kicker", red(b) && green(a) && a.o > b.o);
  put("inside bar", a.h <= b.h && a.l >= b.l); put("outside bar", a.h > b.h && a.l < b.l); put("matching low", red(a) && red(b) && near(a.c, b.c));
  put("counterattack", ((red(b) && green(a)) || (green(b) && red(a))) && near(a.c, b.c) && big(a) && big(b));
  put("on / in neck", red(b) && big(b) && green(a) && a.o < b.l && a.c >= b.l - 0.05 * ar && a.c <= b.c + 0.1 * ar); put("thrusting", red(b) && big(b) && green(a) && a.o < b.c && a.c > b.c + 0.1 * ar && a.c <= mid(b));
  put("separating lines", near(a.o, b.o) && ((red(b) && green(a)) || (green(b) && red(a)))); put("gap down", a.h < b.l); put("gap up", a.l > b.h); put("open below last low", a.o < b.l); put("open above last high", a.o > b.h);
  if (!c) return R;
  const star = body(b) < 0.5 * body(c) && big(c);
  put("morning star", red(c) && star && green(a) && a.c > mid(c) && top(b) < mid(c)); put("evening star", green(c) && star && red(a) && a.c < mid(c) && bot(b) > mid(c));
  put("star with doji", star && doji(b) && ((red(c) && green(a) && a.c > mid(c)) || (green(c) && red(a) && a.c < mid(c))));
  put("abandoned baby", (red(c) && b.h < c.l && a.l > b.h) || (green(c) && b.l > c.h && a.h < b.l)); put("three stars (doji)", doji(a) && doji(b) && doji(c));
  put("three white soldiers", green(a) && green(b) && green(c) && a.c > b.c && b.c > c.c && a.o > b.o && b.o > c.o); put("three black crows", red(a) && red(b) && red(c) && a.c < b.c && b.c < c.c && a.o < b.o && b.o < c.o);
  put("three inside up", red(c) && big(c) && top(b) <= top(c) && bot(b) >= bot(c) && green(b) && green(a) && a.c > c.o); put("three inside down", green(c) && big(c) && top(b) <= top(c) && bot(b) >= bot(c) && red(b) && red(a) && a.c < c.o);
  put("three outside up", red(c) && green(b) && b.o <= c.c && b.c >= c.o && green(a) && a.c > b.c); put("three outside down", green(c) && red(b) && b.o >= c.c && b.c <= c.o && red(a) && a.c < b.c);
  put("two crows", green(c) && big(c) && red(b) && bot(b) > c.c && red(a) && a.o > b.c && a.c < b.c); put("downside tasuki gap", red(c) && red(b) && top(b) < bot(c) && green(a) && a.o > b.c && a.c > b.o && a.c < c.c); put("upside tasuki gap", green(c) && green(b) && bot(b) > top(c) && red(a) && a.o < b.c && a.c < b.o && a.c > c.c);
  put("stick sandwich", red(c) && green(b) && red(a) && near(a.c, c.c)); put("advance block", green(a) && green(b) && green(c) && body(a) < body(b) && body(b) < body(c) && us(a) > us(c)); put("three rising lows", a.l > b.l && b.l > c.l); put("three falling highs", a.h < b.h && b.h < c.h);
  if (d) {
    put("three-line strike", (red(d) && red(c) && red(b) && b.c < c.c && c.c < d.c && green(a) && a.o <= b.c && a.c >= d.o) || (green(d) && green(c) && green(b) && b.c > c.c && c.c > d.c && red(a) && a.o >= b.c && a.c <= d.o));
    put("narrowest of 4", rng(a) < Math.min(rng(b), rng(c), rng(d))); put("concealing swallow", red(a) && red(b) && red(c) && red(d) && a.h > b.h && a.l < b.l);
  }
  if (e) {
    const in3 = [b, c, d].every((q) => q.h <= e.h && q.l >= e.l);
    put("falling three methods", red(e) && big(e) && in3 && red(a) && a.c < e.c); put("rising three methods", green(e) && big(e) && in3 && green(a) && a.c > e.c);
    put("ladder bottom", red(e) && red(d) && red(c) && d.c < e.c && c.c < d.c && red(b) && us(b) > body(b) && green(a) && a.o > b.o); put("four red in a row", [a, b, c, d].every(red)); put("four green in a row", [a, b, c, d].every(green));
  }
  if (n >= 7) put("narrowest of 7", rng(a) <= Math.min(...C.slice(-7).map(rng)));
  return R;
}

// --------------------------------------------- swing points and chart shapes
function pivots(D, w) { // confirmed swing highs / lows, alternating
  const P = [];
  for (let i = w; i < D.length - w; i++) {
    let hi = true, lo = true;
    for (let j = i - w; j <= i + w; j++) { if (D[j].h > D[i].h) hi = false; if (D[j].l < D[i].l) lo = false; }
    for (const [ok, k, p] of [[hi, "H", D[i].h], [lo, "L", D[i].l]]) {
      if (!ok) continue;
      const z = P.at(-1);
      if (z?.k === k) { if (k === "H" ? p > z.p : p < z.p) P[P.length - 1] = { i, k, p }; } else P.push({ i, k, p });
    }
  }
  return P;
}
const line = (q) => { const mx = avg(q.map((z) => z.i)), my = avg(q.map((z) => z.p)), b = sum(q.map((z) => (z.i - mx) * (z.p - my))) / (sum(q.map((z) => (z.i - mx) ** 2)) || 1); return { slope: (b / my) * 100, at: (i) => my + b * (i - mx) }; };
function shapes(D, px, atr) {
  const R = {}, put = (n, v) => { R[n] = v ? 1 : 0; }, n = D.length, X = D.slice(-130), P = pivots(X, PIVOT), N = X.length, tol = TOLX * Math.max(1.5, 0.5 * atr);
  const eq = (a, b, t = tol) => Math.abs(pc(a, b)) <= t, L = (k) => P.slice(-k), is = (q, s) => q.map((z) => z.k).join("") === s;
  const H5 = L(P.at(-1)?.k === "H" ? 5 : 6).slice(0, 5), L5 = L(P.at(-1)?.k === "L" ? 5 : 6).slice(0, 5), H3 = H5.slice(-3), L3 = L5.slice(-3);
  const both = (name, ok, broken) => { put(name, ok); put(`${name}, broken down`, ok && broken); };
  if (is(H5, "HLHLH")) { const [a, x, b, y, c] = H5.map((z) => z.p), neck = (x + y) / 2; both("head and shoulders", b > a && b > c && pc(b, Math.max(a, c)) > 1 && eq(a, c, 2 * tol), px < neck); both("triple top", eq(a, b) && eq(b, c), px < Math.min(x, y)); }
  if (is(L5, "LHLHL")) { const [a, , b, , c] = L5.map((z) => z.p); both("inverse head and shoulders", b < a && b < c && pc(b, Math.min(a, c)) < -1 && eq(a, c, 2 * tol), px < c); both("triple bottom", eq(a, b) && eq(b, c), px < Math.min(a, b, c)); }
  if (is(H3, "HLH")) { const [a, x, b] = H3.map((z) => z.p); both("double top", eq(a, b) && pc(x, a) < -4, px < x); }
  if (is(L3, "LHL")) { const [a, x, b] = L3.map((z) => z.p); both("double bottom", eq(a, b) && pc(x, a) > 4, px < Math.min(a, b)); }
  const hs = P.filter((z) => z.k === "H").slice(-3), lw = P.filter((z) => z.k === "L").slice(-3);
  if (hs.length === 3 && lw.length === 3) {
    const h = line(hs), l = line(lw), flat = 0.06, bk = px < l.at(N), hu = h.slope > flat, hd = h.slope < -flat, lu = l.slope > flat, ld = l.slope < -flat, par = Math.abs(h.slope - l.slope) <= 0.08;
    both("ascending triangle", !hu && !hd && lu, bk); both("descending triangle", hd && !lu && !ld, bk); both("symmetrical triangle", hd && lu, bk); both("broadening", hu && ld, bk); both("rectangle", !hu && !hd && !lu && !ld, bk);
    both("rising wedge", hu && lu && !par && l.slope > h.slope, bk); both("falling wedge", hd && ld && !par && h.slope < l.slope, bk); both("rising channel", hu && lu && par, bk); both("falling channel", hd && ld && par, bk);
    both("rising trendline", lu, bk); put("lower highs and lower lows", hs[2].p < hs[1].p && lw[2].p < lw[1].p); put("higher highs and higher lows", hs[2].p > hs[1].p && lw[2].p > lw[1].p); put("below falling highs line", hd && px < h.at(N) && pc(h.at(N), px) < 3);
  }
  // flags and pennants: a fast move of 8% in up to 6 days, then a 3-10 day pause
  let bear = false, bearBk = false, bull = false, bullBk = false, pen = false;
  for (let k = 3; k <= 10 && N > 20; k++) {
    const F = X.slice(-k), pole = X.slice(-k - 7, -k), fh = Math.max(...F.map((b) => b.h)), fl = Math.min(...F.map((b) => b.l)), ph = Math.max(...pole.map((b) => b.h)), pl = Math.min(...pole.map((b) => b.l)), end = pole.at(-1).c, start = pole[0].c, w = fh - fl;
    if (pc(end, start) <= -8 && w < 0.5 * (ph - pl) && fh < end + 0.5 * (ph - end)) { bear = true; if (px < fl) bearBk = true; }
    if (pc(end, start) >= 8 && w < 0.5 * (ph - pl) && fl > end - 0.5 * (end - pl)) { bull = true; if (px < fl) bullBk = true; }
    if (Math.abs(pc(end, start)) >= 8 && k >= 4 && F.at(-1).h < F[0].h && F.at(-1).l > F[0].l) pen = true;
  }
  both("bear flag", bear, bearBk); both("bull flag", bull, bullBk); put("pennant", pen);
  // cups and rounding
  let cup = false, dome = false;
  for (const w of [30, 45, 60, 90, 120]) {
    if (N < w + 3) continue;
    const Q = X.slice(-w), l = Q[0].c, r = Math.max(...Q.slice(-12).map((b) => b.h)), rl = Math.min(...Q.slice(-12).map((b) => b.l)), M = Q.slice(Math.floor(w / 4), Math.ceil(w * 0.75)), lo = Math.min(...M.map((b) => b.l)), hi = Math.max(...M.map((b) => b.h));
    if (Math.abs(pc(r, l)) < 5 && pc(lo, l) < -12 && pc(lo, l) > -40 && lo === Math.min(...Q.map((b) => b.l))) cup = true;
    if (Math.abs(pc(rl, l)) < 5 && pc(hi, l) > 12 && pc(hi, l) < 60 && hi === Math.max(...Q.map((b) => b.h))) dome = true;
  }
  put("cup and handle", cup); put("inverted cup", dome);
  if (N >= 40) { // smooth curve through 40 closes
    const y = X.slice(-40).map((b) => b.c), x = y.map((_, i) => (i - 19.5) / 20), x2 = x.map((v) => v * v), m2 = avg(x2), my = avg(y), a = sum(x2.map((v, i) => (v - m2) * (y[i] - my))) / sum(x2.map((v) => (v - m2) ** 2)), b = sum(x.map((v, i) => v * (y[i] - my))) / sum(x2), res = sum(y.map((v, i) => (v - my - a * (x2[i] - m2) - b * x[i]) ** 2)), tot = sum(y.map((v) => (v - my) ** 2)), ok = 1 - res / tot > 0.7 && Math.abs(a) > Math.abs(b) * 0.7;
    put("rounding top", ok && a < 0); put("rounding bottom", ok && a > 0);
  }
  const w15 = X.slice(-15), hiI = w15.reduce((m, b, i) => (b.h > w15[m].h ? i : m), 0), loI = w15.reduce((m, b, i) => (b.l < w15[m].l ? i : m), 0);
  put("V top", hiI >= 5 && hiI <= 13 && pc(w15[hiI].h, w15[0].c) > 8 && pc(px, w15[hiI].h) < -8); put("V bottom", loI >= 3 && loI <= 12 && pc(w15[loI].l, w15[0].c) < -8 && pc(X.at(-1).c, w15[loI].l) > 8);
  // gaps
  const g = X.slice(-11), gu = g.slice(1).some((b, i) => b.l > g[i].h * 1.005), y = X.at(-1);
  put("dead cat bounce", X.slice(-10).some((b, i, A) => i && pc(b.c, A[i - 1].c) < -7 && pc(Math.max(...A.slice(i).map((q) => q.h)), b.c) > 3));
  R._gapUp = gu; R._yl = y.l;
  // harmonic shapes ending at today's price: X low, A high, B low, C high, D now
  const q = P.at(-1)?.k === "H" ? P.slice(-4) : P.slice(-5, -1);
  if (is(q, "LHLH")) {
    const [x, a, b, c] = q.map((z) => z.p), xa = a - x, ab = (a - b) / xa, ad = (a - px) / xa, bc = (c - b) / (a - b), t = 0.07, ok = bc > 0.3 && bc < 0.95 && c < a, r = (v, lo, hi) => v >= lo - t && v <= hi + t;
    const har = { "Gartley": ok && r(ab, 0.618, 0.618) && r(ad, 0.786, 0.786), "Bat": ok && r(ab, 0.382, 0.5) && r(ad, 0.886, 0.886), "Butterfly": ok && r(ab, 0.786, 0.786) && r(ad, 1.27, 1.27), "Crab": ok && r(ab, 0.382, 0.618) && r(ad, 1.618, 1.618) };
    for (const [k, v] of Object.entries(har)) put(k, v);
    put("any harmonic pattern", Object.values(har).some(Boolean)); put("AB=CD", ok && Math.abs((c - px) / (a - b) - 1) < 0.1);
  }
  if (is(H5, "HLHLH")) { const [h1, l1, h2, l2, h3] = H5.map((z) => z.p); put("Elliott five waves down", h2 < h1 && l2 < l1 && h3 < l1 && h3 < h2 && px < l2 && h2 - l2 > Math.min(h1 - l1, h3 - px)); put("three drives down", l2 < l1 && px < l2 && h2 < h1 && h3 < h2); }
  R._P = pivots(D.slice(-250), 3); R._n = n;
  return R;
}

// ------------------------------------------------------ support / resistance
function levels(D, px, S, m) {
  const R = {}, put = (n, v) => { R[n] = v ? 1 : 0; }, y = D.at(-1), pcl = y.c, below = (l, p) => l <= px && pc(px, l) <= p, above = (l, p) => l > px && pc(l, px) <= p, cross = (l) => pcl > l && px < l;
  const sorted = S._P.map((z) => z.p).sort((a, b) => a - b), Z = []; // swing points within 1% are one level
  for (const p of sorted) { const z = Z.at(-1); if (z && pc(p, z.lo) <= 1) { z.n++; z.s += p; } else Z.push({ lo: p, n: 1, s: p }); }
  const lv = Z.map((z) => ({ p: z.s / z.n, n: z.n })), s2 = lv.filter((z) => z.n >= 2), s3 = lv.filter((z) => z.n >= 3);
  for (const [n, A] of [["2+", s2], ["3+", s3]]) {
    put(`broke support today (${n} touches)`, A.some((z) => cross(z.p))); put(`just above support, 0.5% (${n} touches)`, A.some((z) => below(z.p, 0.5))); put(`support within 1% below (${n} touches)`, A.some((z) => below(z.p, 1)));
    put(`resistance within 1% above (${n} touches)`, A.some((z) => above(z.p, 1))); put(`no support for 3% below (${n} touches)`, !A.some((z) => below(z.p, 3)));
  }
  R["#supports broken today"] = s2.filter((z) => cross(z.p)).length;
  R["#distance to support %"] = Math.min(15, ...s2.filter((z) => z.p <= px).map((z) => pc(px, z.p))); R["#distance to resistance %"] = Math.min(15, ...s2.filter((z) => z.p > px).map((z) => pc(z.p, px)));
  const set = (n, h, l, c) => {
    const p = (h + l + c) / 3, r = h - l, s1 = 2 * p - h, sup2 = p - r, sup3 = l - 2 * (h - p);
    put(`${n} pivot: below S1`, px < s1); put(`${n} pivot: below S2`, px < sup2); put(`${n} pivot: below S3`, px < sup3); put(`${n} pivot: just above S1/S2/S3`, [s1, sup2, sup3].some((q) => below(q, 0.4))); put(`${n} pivot: just under S1/S2/S3`, [s1, sup2, sup3].some((q) => above(q, 0.4)));
    put(`${n} Camarilla: below L4`, px < c - (r * 1.1) / 2); put(`${n} Fibonacci pivot: below S3`, px < p - r);
    return Math.abs((h + l) / 2 - (2 * p - (h + l) / 2)) / p * 100;
  };
  R["#CPR width %"] = set("daily", y.h, y.l, y.c);
  const wk = (d) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); }, today = m.date;
  for (const [n, f] of [["weekly", wk], ["monthly", (d) => d.slice(0, 7)]]) {
    const cur = f(today), old = D.slice(-60).filter((b) => f(b.d) < cur), key = old.length ? f(old.at(-1).d) : null, Q = old.filter((b) => f(b.d) === key);
    if (!Q.length) continue;
    const l = Math.min(...Q.map((b) => b.l));
    set(n, Math.max(...Q.map((b) => b.h)), l, Q.at(-1).c); put(`below last ${n.slice(0, -2)}'s low`, px < l); put(`crossed last ${n.slice(0, -2)}'s low today`, cross(l));
  }
  put("below yesterday's low", px < y.l); for (const n of [5, 10, 20, 55, 100, 250]) if (D.length >= n) { const l = Math.min(...D.slice(-n).map((b) => b.l)); put(`new ${n}-day low`, px < l); put(`just above ${n}-day low (1%)`, below(l, 1)); }
  const step = 10 ** Math.floor(Math.log10(px)) / 10, rl = Math.floor(px / step) * step; put("just above a round number", below(rl, 0.3)); put("just under a round number", above(rl + step, 0.3)); put("crossed a big round number today", Math.floor(pcl / (step * 5)) > Math.floor(px / (step * 5)));
  const W = D.slice(-60), hi = Math.max(...W.map((b) => b.h)), lo = Math.min(...W.map((b) => b.l)), fib = (hi - px) / (hi - lo || 1), FL = [0.236, 0.382, 0.5, 0.618, 0.786];
  R["#Fibonacci position (60 days)"] = fib; put("just above a Fibonacci level", FL.some((f) => below(hi - f * (hi - lo), 0.4))); put("crossed a Fibonacci level today", FL.some((f) => cross(hi - f * (hi - lo)))); put("below the 61.8% level", fib > 0.618);
  const bins = Array(24).fill(0), bw = (hi - lo) / 24 || 1; for (const b of W) { const i0 = Math.floor((b.l - lo) / bw), i1 = Math.min(23, Math.floor((b.h - lo) / bw)); for (let i = i0; i <= i1; i++) bins[i] += b.v / (i1 - i0 + 1); }
  const poc = bins.indexOf(Math.max(...bins)), at = Math.floor((px - lo) / bw), tot = sum(bins); let va = bins[poc], a = poc, z = poc; while (va < 0.7 * tot) { if ((bins[a - 1] ?? -1) > (bins[z + 1] ?? -1)) va += bins[--a]; else if (z < 23) va += bins[++z]; else va += bins[--a]; }
  put("volume profile: below value area", at < a); put("volume profile: above value area", at > z); put("volume profile: thin area", at < 0 || bins[at] < 0.5 * (tot / 24)); put("volume profile: at busiest price", at === poc); R["#distance from busiest price %"] = pc(px, lo + (poc + 0.5) * bw);
  let gs = false; for (let i = D.length - 40; i < D.length; i++) if (i > 0 && D[i].l > D[i - 1].h * 1.005 && Math.min(...D.slice(i).map((b) => b.l)) > D[i - 1].h && px > D[i - 1].h && px < D[i].l) gs = true; put("inside an old unfilled gap", gs);
  put("resistance between price and 1% stop", s2.some((q) => above(q.p, 1)) || above(y.l, 1)); put("support before 0.5% target", s2.some((q) => below(q.p, 0.5)) || below(y.l, 0.5));
  return R;
}

// ------------------------------------------------------------- indicators
const ema = (a, n) => { const k = 2 / (n + 1); let e = a[0]; return a.map((v) => (e += k * (v - e))); };
const wild = (a, n) => { let e = avg(a.slice(0, n)); return a.map((v, i) => (i < n ? e : (e = (e * (n - 1) + v) / n))); };
const rsi = (c, n) => { const d = c.slice(1).map((v, i) => v - c[i]), u = wild(d.map((v) => Math.max(0, v)), n).at(-1), w = wild(d.map((v) => Math.max(0, -v)), n).at(-1); return u + w ? (100 * u) / (u + w) : 50; };
const sd = (a) => { const m = avg(a); return Math.sqrt(avg(a.map((v) => (v - m) ** 2))); };
function indicators(D0, T) {
  const D = [...D0, T].slice(-260), R = {}, c = D.map((b) => b.c), n = D.length, px = T.c, put = (k, v) => { if (Number.isFinite(v)) R["#" + k] = v; }, yes = (k, v) => { R[k] = v ? 1 : 0; };
  const H = (k) => Math.max(...D.slice(-k).map((b) => b.h)), L = (k) => Math.min(...D.slice(-k).map((b) => b.l)), ma = (k) => avg(c.slice(-k)), Y = D.slice(0, -1);
  const tr = D.slice(1).map((b, i) => Math.max(b.h - b.l, Math.abs(b.h - c[i]), Math.abs(b.l - c[i]))), atr = wild(tr, 14);
  put("RSI 14", rsi(c, 14)); put("RSI 2", rsi(c, 2)); put("RSI 14 yesterday", rsi(c.slice(0, -1), 14)); put("stochastic 14", ((px - L(14)) / (H(14) - L(14))) * 100);
  const e12 = ema(c, 12), e26 = ema(c, 26), mac = e12.map((v, i) => v - e26[i]), sig = ema(mac, 9); put("MACD % of price", (mac.at(-1) / px) * 100); put("MACD histogram %", ((mac.at(-1) - sig.at(-1)) / px) * 100); yes("MACD crossed down in 3 days", mac.at(-1) < sig.at(-1) && mac.at(-4) > sig.at(-4)); yes("MACD above zero", mac.at(-1) > 0);
  const tp = D.map((b) => (b.h + b.l + b.c) / 3), t20 = tp.slice(-20), m20 = avg(t20); put("CCI 20", (tp.at(-1) - m20) / (0.015 * avg(t20.map((v) => Math.abs(v - m20)))));
  const pdm = [], ndm = []; for (let i = 1; i < n; i++) { const u = D[i].h - D[i - 1].h, w = D[i - 1].l - D[i].l; pdm.push(u > w && u > 0 ? u : 0); ndm.push(w > u && w > 0 ? w : 0); }
  const p = wild(pdm, 14), q = wild(ndm, 14), dx = p.map((v, i) => (Math.abs(v - q[i]) / (v + q[i] || 1)) * 100); put("ADX 14", wild(dx, 14).at(-1)); put("+DI minus -DI", ((p.at(-1) - q.at(-1)) / atr.at(-1)) * 100);
  const s20 = sd(c.slice(-20)), sma = ma(20), y20 = c.slice(-21, -1), ys = sd(y20), ym = avg(y20); put("Bollinger position", (px - (sma - 2 * s20)) / (4 * s20)); put("Bollinger width yesterday %", ((4 * ys) / ym) * 100); yes("below lower Bollinger band", px < ym - 2 * ys); yes("Bollinger inside Keltner (squeeze)", 2 * ys < 1.5 * atr.at(-2)); yes("below lower Keltner band", px < ema(c, 20).at(-2) - 2 * atr.at(-2));
  put("fall in ATRs", (px - c.at(-2)) / atr.at(-2)); put("ATR %", (atr.at(-2) / c.at(-2)) * 100); put("ATR 5 vs 20", avg(tr.slice(-6, -1)) / avg(tr.slice(-21, -1))); put("yesterday's range vs ATR", tr.at(-2) / atr.at(-3)); put("yesterday's move %", pc(c.at(-2), c.at(-3)));
  let st = 1, ub = Infinity, lb = -Infinity; for (let i = 15; i < n; i++) { const mid = (D[i].h + D[i].l) / 2, u = mid + 3 * atr[i - 1], w = mid - 3 * atr[i - 1]; ub = c[i - 1] > ub ? u : Math.min(ub, u); lb = c[i - 1] < lb ? w : Math.max(lb, w); if (st > 0 && c[i] < lb) { st = -1; ub = u; } else if (st < 0 && c[i] > ub) { st = 1; lb = w; } if (i === n - 2) R._s = st; } yes("Supertrend down", st < 0); yes("Supertrend turned down today", st < 0 && R._s > 0); delete R._s;
  let up = true, sar = D[0].l, ep = D[0].h, af = 0.02; for (let i = 1; i < n; i++) { sar += af * (ep - sar); if (up ? D[i].l < sar : D[i].h > sar) { up = !up; sar = ep; ep = up ? D[i].h : D[i].l; af = 0.02; } else if (up ? D[i].h > ep : D[i].l < ep) { ep = up ? D[i].h : D[i].l; af = Math.min(0.2, af + 0.02); } } yes("Parabolic SAR down", !up);
  const mid = (k, off = 0) => { const Q = D.slice(n - k - off, n - off); return (Math.max(...Q.map((b) => b.h)) + Math.min(...Q.map((b) => b.l))) / 2; }; if (n > 80) { const a = (mid(9, 26) + mid(26, 26)) / 2, b = mid(52, 26); yes("below Ichimoku cloud", px < Math.min(a, b)); yes("above Ichimoku cloud", px > Math.max(a, b)); yes("Ichimoku lines crossed down", mid(9) < mid(26)); }
  for (const k of [5, 9, 20, 50, 100, 200]) if (n > k) { const v = avg(c.slice(-k - 1, -1)); yes(`below ${k}-day average`, px < v); yes(`crossed ${k}-day average today`, c.at(-2) > v && px < v); }
  if (n > 200) { yes("50-day average below 200-day", ma(50) < ma(200)); } if (n > 50) yes("20-day average below 50-day", ma(20) < ma(50));
  let obv = 0; const O = Y.map((b, i) => (obv += i ? Math.sign(b.c - Y[i - 1].c) * b.v : 0)), v20 = sum(Y.slice(-20).map((b) => b.v)) || 1; put("OBV change 20 days", (O.at(-1) - O.at(-21)) / v20);
  put("Chaikin money flow", sum(Y.slice(-20).map((b) => (((b.c - b.l) - (b.h - b.c)) / (b.h - b.l || 1)) * b.v)) / v20); const mf = Y.slice(-15).map((b) => [(b.h + b.l + b.c) / 3, b.v]); let a1 = 0, a2 = 0; for (let i = 1; i < mf.length; i++) mf[i][0] > mf[i - 1][0] ? (a1 += mf[i][0] * mf[i][1]) : (a2 += mf[i][0] * mf[i][1]); put("money flow index", (100 * a1) / (a1 + a2 || 1));
  const w25 = Y.slice(-25), ih = w25.reduce((m, b, i) => (b.h >= w25[m].h ? i : m), 0), il = w25.reduce((m, b, i) => (b.l <= w25[m].l ? i : m), 0); put("Aroon", (ih - il) * 4); for (const k of [3, 10, 20, 60]) if (Y.length > k) put(`change over ${k} days %`, pc(Y.at(-1).c, Y.at(-1 - k).c));
  put("distance from average, in deviations", (px - ym) / (ys || 1)); put("volume yesterday vs 20 days", Y.at(-1).v / (v20 / 20)); let k = 0; for (let i = Y.length - 1; i > 0 && Y[i].c < Y[i - 1].c; i--) k++; put("falling days in a row", k); yes("rose yesterday", c.at(-2) > c.at(-3));
  const cl = Y.slice(-14).map((b) => b.c), r14 = [rsi(Y.slice(0, -10).map((b) => b.c), 14), rsi(Y.map((b) => b.c), 14)]; yes("bearish RSI divergence", cl.at(-1) > cl[3] && r14[1] < r14[0] - 3); yes("bullish RSI divergence", px < Math.min(...cl) && rsi(c, 14) > r14[0]);
  const ha = []; for (const b of D.slice(-40)) { const h = (b.o + b.h + b.l + b.c) / 4, z = ha.at(-1); ha.push({ o: z ? (z.o + z.c) / 2 : (b.o + b.c) / 2, c: h }); } yes("Heikin-Ashi turned red", ha.at(-1).c < ha.at(-1).o && ha.at(-2).c > ha.at(-2).o);
  return { R, atrPct: (atr.at(-2) / c.at(-2)) * 100 };
}

// ---------------------------------------------------- today's first 13 minutes
function morning(m, y) {
  const R = {}, yes = (k, v) => { R[k] = v ? 1 : 0; }, put = (k, v) => { if (Number.isFinite(v)) R["#" + k] = v; }, px = m.at(-1).c, L = (a) => Math.min(...a.map((b) => b.l)), H = (a) => Math.max(...a.map((b) => b.h));
  const f = (t) => m.filter((b) => b.t < 555 + t), c = m.map((b) => b.c), low = L(m), li = m.findLastIndex((b) => b.l === low), v = sum(m.map((b) => b.v)) || 1;
  yes("below first 5-minute low", px < L(f(5))); yes("below first 10-minute low", px < L(f(10))); yes("above first 5-minute high", px > H(f(5))); yes("above the open", px > m[0].o); yes("first 5 minutes green", f(5).at(-1).c > m[0].o); yes("first candle is the day's range", H(m) === m[0].h && low === m[0].l);
  for (const p of [0.5, 1, 1.5]) yes(`bounced ${p}% from the low`, pc(px, low) >= p); yes("at the day's low (0.2%)", pc(px, low) < 0.2); put("position in today's range %", ((px - low) / (H(m) - low || 1)) * 100); put("minutes since the low", m.length - 1 - li);
  yes("double bottom this morning", m.some((b, i) => i < li - 3 && Math.abs(pc(b.l, low)) < 0.15) && pc(px, low) > 0.3); yes("last 3 minutes rising", c.at(-1) > c.at(-2) && c.at(-2) > c.at(-3) && c.at(-3) > c.at(-4)); yes("last 3 minutes falling", c.at(-1) < c.at(-2) && c.at(-2) < c.at(-3) && c.at(-3) < c.at(-4));
  if (m.length >= 9) { const a = m.slice(-9, -6), b = m.slice(-6, -3), d = m.slice(-3); yes("lower highs this morning", H(d) < H(b) && H(b) < H(a)); yes("higher lows this morning", L(d) > L(b) && L(b) > L(a)); yes("tight pause (bear flag, minutes)", pc(H([...b, ...d]), L([...b, ...d])) < 0.8 && pc(px, m[0].o) < -1); }
  put("1-minute RSI", rsi([y.c, ...c], 7)); const e = ema([y.c, ...c], 9).at(-1); put("distance from 9-minute average %", pc(px, e)); put("volume in last 3 minutes %", (sum(m.slice(-3).map((b) => b.v)) / v) * 100); put("volume at the low minute %", (m[li].v / v) * 100);
  const w = sum(m.map((b) => ((b.h + b.l + b.c) / 3) * b.v)) / v, s = Math.sqrt(sum(m.map((b) => b.v * ((b.h + b.l + b.c) / 3 - w) ** 2)) / v); put("VWAP deviations", (px - w) / (s || 1)); put("morning range %", pc(H(m), low)); put("gap filled %", y.c > m[0].o ? ((H(m) - m[0].o) / (y.c - m[0].o)) * 100 : 0);
  return R;
}

function trade(b, e, tgt) { // same rules as the live routine without the 09:30 swap
  let last = e;
  for (let i = 0; i < b.length && b[i].t < 915; i++) {
    if (b[i].h >= e * 1.01) return -1 - COST_PCT;
    if (tgt && i && b[i].l <= e * (1 - tgt / 100)) return tgt - COST_PCT;
    last = b[i].c;
  }
  return (1 - last / e) * 100 - COST_PCT;
}

const out = [], stat = { stocks: 0, noDaily: 0, no1m: 0, no5m: 0, jump: 0 }, yms = [];
for (let y = 2022, m = 12; y < 2027; m === 12 ? (y++, (m = 1)) : m++) yms.push(`${y}-${String(m).padStart(2, "0")}`);
const ex = new Set();
for (const ym of yms) for (const a of await corporateActionsIn(ym)) ex.add(`${a.s}|${a.d}`);
const symbols = [...new Set(await fnoSymbols())].sort().filter((_, i) => i % PARTS === PART);
for (const s of symbols) {
  const D = dailyOf(s), idx = new Map(D.map((b, i) => [b.d, i]));
  stat.stocks++;
  if (D.length < 60) { stat.noDaily++; continue; }
  for (const ym of yms) {
    const M = read(`um1_${s}_${ym}`) || (ym === "2026-12" ? read(`um1_${s}_${ym}_2026-12-17`) : null);
    if (!M) { stat.no1m++; continue; }
    let five = null;
    for (const date of Object.keys(M).sort()) {
      let i = idx.get(date); if (i == null) i = D.findIndex((b) => b.d > date); if (i < 0) i = D.length;
      if (i < 45 || date < "2022-12-19" || date > "2026-12-16" || ex.has(`${s}|${date}`)) continue;
      const all = M[date].map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v })), m = all.filter((b) => b.t < 568), pd = D[i - 1];
      if (m.length < 5) continue;
      const px = m.at(-1).c, move = pc(px, pd.c), crore = (sum(m.map((b) => b.v)) * px) / 1e7;
      if (-move < 3 || -move > 9.5 || crore < 50) continue;
      five ||= month5(s, ym);
      const f5 = five[date], sell = all.find((b) => b.t === 569);
      if (!f5 || !sell) { stat.no5m++; continue; }
      const H = D.slice(Math.max(0, i - 260), i);
      if (H.slice(1).some((b, k) => Math.abs(pc(b.c, H[k].c)) > 30)) stat.jump++; // split not adjusted, or a real shock
      const T = { d: date, o: m[0].o, h: Math.max(...m.map((b) => b.h)), l: Math.min(...m.map((b) => b.l)), c: px, v: 0 }, f = {}, add = (p, o) => { for (const [k, v] of Object.entries(o)) if (k[0] !== "_") f[k[0] === "#" ? `#${p}${k.slice(1)}` : p + k] = v; };
      const m5 = [0, 5, 10].map((a) => m.filter((b) => b.t >= 555 + a && b.t < 560 + a)).filter((q) => q.length).map((q) => ({ o: q[0].o, h: Math.max(...q.map((b) => b.h)), l: Math.min(...q.map((b) => b.l)), c: q.at(-1).c }));
      add("d1 ", candles(H.slice(-30))); add("d0 ", candles([...H.slice(-30), T])); add("m5 ", candles(m5)); add("m1 ", candles(m));
      const { R, atrPct } = indicators(H, T), S = shapes(H, px, atrPct), y = H.at(-1);
      S["island top"] = S._gapUp && T.h < y.l ? 1 : 0; S["breakaway gap down"] = T.o < y.l && px < Math.min(...H.slice(-20).map((b) => b.l)) ? 1 : 0; S["exhaustion gap down"] = T.o < y.l && pc(y.c, H.at(-6).c) < -7 ? 1 : 0;
      add("shape: ", S); add("level: ", levels(H, px, S, { date })); add("ind: ", R); add("morning: ", morning(m, y));
      const path5 = [sell, ...f5.filter((b) => b.t >= 570)];
      out.push({ date, s, move, crore, f, hold: trade(path5, sell.o), quick: trade(path5, sell.o, 0.5) });
    }
  }
}
fs.writeFileSync(process.env.OUT, JSON.stringify(out));
console.log(`part ${PART}: ${out.length} falling stocks, ${JSON.stringify(stat)}, hold avg ${avg(out.map((x) => x.hold))?.toFixed(3)}`);
process.exit(0);
