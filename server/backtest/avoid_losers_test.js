// server/backtest/avoid_losers_test.js
// Which signs visible at 09:28 would have avoided losing trades (e.g. GAIL
// 2026-12-15, NAUKRI 2026-12-23)? Step 1 of 2: for every day, the live routine
// (likely #1 on 1-minute prices to 09:28, market sell 09:29, buy back 09:31 if
// the 09:30 pick differs, stop 1%) with what was visible at 09:28.
// Uses the cache of likely_1m_test.js. Step 2: avoid_losers_eval.js.
//
// LATE=1: instead sell the 09:30 pick at 09:31 (the 09:29 sale was missed, or
// 09:28 had no pick; `likely` tells which) and keep it.
// MINS=2.5,3,4: the same with other minimum falls (`min` tells which).
// Usage: YEAR=0..3 OUT=file.json node --max-old-space-size=3000 backtest/avoid_losers_test.js
import fs from "fs";
import { loadData, toMin, COST_PCT, upstoxJson, cached, isinMap } from "./lib.js";
import { boardMeetingsIn, corporateActionsIn } from "./newsdata.js";

const ymd = (d) => d.toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
const isin = await isinMap();
const todayIso = process.env.ASOF || "2026-12-17"; // the cached snapshot
let req = 0;
// 1-minute bars 09:15-09:31 for one stock and one calendar month: { date: [[t,o,h,l,c,v], ...] }
async function morningMonth(s, ym) {
  const code = isin.get(s);
  if (!code) return {};
  const [y, m] = ym.split("-").map(Number);
  const last = ymd(new Date(Date.UTC(y, m, 0)));
  const to = last < todayIso ? last : todayIso;
  const key = to === last ? `um1_${s}_${ym}` : `um1_${s}_${ym}_${todayIso}`;
  return cached(key, async () => {
    req++;
    if (req % 200 === 0) process.stdout.write(`  downloaded ${req} stock-months\n`);
    const j = await upstoxJson(`https://api.upstox.com/v3/historical-candle/${encodeURIComponent(`NSE_EQ|${code}`)}/minutes/1/${to}/${ym}-01`);
    const out = {};
    for (const [ts, o, h, l, c, v] of j?.data?.candles || []) {
      const t = +ts.slice(11, 13) * 60 + +ts.slice(14, 16);
      if (t > toMin("09:31")) continue;
      (out[ts.slice(0, 10)] ||= []).push([t, o, h, l, c, v || 0]);
    }
    for (const d of Object.keys(out)) out[d].sort((a, b) => a[0] - b[0]);
    return out;
  });
}
async function fullDay(s, date) {
  const j = await cached(`ux1m_${s}_${date}`, () => upstoxJson(`https://api.upstox.com/v3/historical-candle/${encodeURIComponent(`NSE_EQ|${isin.get(s)}`)}/minutes/1/${date}/${date}`));
  return (j?.data?.candles || []).filter((c) => String(c[0]).slice(0, 10) === date)
    .map(([ts, o, h, l, c]) => ({ t: +ts.slice(11, 13) * 60 + +ts.slice(14, 16), o, h, l, c })).sort((a, b) => a.t - b.t);
}
const RANK_AT = ["09:25", "09:26", "09:27", "09:28"]; // prices up to this time
const days = [];
const today = new Date(todayIso);
// DAYS=60: only the last 60 calendar days (quick check); default 4 years
const DAYS = Number(process.env.DAYS || 0);
const chunks = DAYS ? [{ len: DAYS, endDate: todayIso }] : [0, 1, 2, 3].map((y) => {
  const end = new Date(today);
  end.setUTCDate(end.getUTCDate() - 365 * (3 - y));
  if (y < 3) end.setUTCDate(end.getUTCDate() - 1);
  return { len: y < 3 ? 364 : 365, endDate: ymd(end) };
});
const LATE = process.env.LATE === "1";
const MINS = (process.env.MINS || "3").split(",").map(Number);
const YEAR = Number(process.env.YEAR || 0);
for (let y = YEAR; y <= YEAR; y++) {
  const { len, endDate } = chunks[y];
  const { data, nifty, usable, tradingDays } = await loadData(len, { endDate, withDelivery: false });
  const allDaily = [...nifty.daily.keys()].sort();
  const months = [...new Set(tradingDays.flatMap((d) => [addDays(d, -7).slice(0, 7), d.slice(0, 7)]))];
  const NEWS = process.env.NEWS !== "off"; // off: the picks as they are when NSE and BSE are blocked
  const meet = NEWS ? (await Promise.all(months.map(boardMeetingsIn))).flat() : [];
  const acts = NEWS ? (await Promise.all(months.map(corporateActionsIn))).flat() : [];
  const mm = new Map(); // `${s}|${ym}` -> month data
  for (const ym of [...new Set(tradingDays.map((d) => d.slice(0, 7)))]) for (const s of usable) mm.set(`${s}|${ym}`, await morningMonth(s, ym));
  for (const date of tradingDays) {
    if (date > endDate) continue;
    const pd = allDaily.filter((x) => x < date).at(-1);
    for (const MIN of MINS) {
    let info = null;
    const rank = (atMin, one) => {
      const c = [];
      for (const s of usable) {
        const prev = data.get(s).daily.get(pd);
        if (!prev) continue;
        let ltp, turn;
        if (one) {
          const bars = (mm.get(`${s}|${date.slice(0, 7)}`)?.[date] || []).filter((b) => b[0] + 1 <= atMin);
          if (!bars.length) continue;
          ltp = bars.at(-1)[4]; turn = (bars.reduce((a, b) => a + b[5], 0) * ltp) / 1e7;
        } else {
          const bars = (data.get(s).bars.get(date) || []).filter((b) => b.t + 5 <= atMin);
          if (!bars.length) continue;
          ltp = bars.at(-1).c; turn = (bars.reduce((a, b) => a + b.v, 0) * ltp) / 1e7;
        }
        const p = ((ltp - prev) / prev) * 100;
        if (-p < MIN || -p > 9.5 || turn < 5) continue;
        if (acts.some((a) => a.s === s && a.d === date)) continue;
        c.push({ s, p, results: meet.some((m) => m.s === s && m.results && (m.d === date || m.d === pd)) });
      }
      c.sort((a, b) => a.p - b.p);
      const top = c.find((x) => x.results) || c[0];
      if (one) info = top && { inBand: c.length, results: top.results };
      return top?.s || null;
    };
    const fin = rank(toMin("09:30"), false);
    const likely = rank(toMin("09:28"), true), s = LATE ? fin : likely;
    if (!s) continue;
    const m = (mm.get(`${s}|${date.slice(0, 7)}`)?.[date] || []).filter((x) => x[0] < toMin("09:28"));
    if (!m.length) continue;
    const prev = data.get(s).daily.get(pd), px = m.at(-1)[4], open = m[0][1];
    const nb = (nifty.bars.get(date) || []).filter((x) => x.t + 5 <= toMin("09:25")), np = nifty.daily.get(pd);
    const at = (t) => m.findLast((x) => x[0] < t)?.[4] ?? open;
    const vol = m.reduce((x, y) => x + y[5], 0);
    days.push({ date, s, fin, ...(process.env.MINS ? { min: MIN } : {}), ...(LATE ? { likely } : {}), f: {
      move: (px / prev - 1) * 100, gap: (open / prev - 1) * 100, sinceOpen: (px / open - 1) * 100,
      offLow: (px / Math.min(...m.map((x) => x[3])) - 1) * 100, last5: (px / at(toMin("09:23")) - 1) * 100, last2: (px / at(toMin("09:26")) - 1) * 100,
      vwap: (px / (m.reduce((x, y) => x + ((y[2] + y[3] + y[4]) / 3) * y[5], 0) / vol) - 1) * 100,
      crore: (vol * px) / 1e7, inBand: info?.inBand, results: info?.results,
      nifty: nb.length && np ? (nb.at(-1).c / np - 1) * 100 : null, niftyOpen: nb.length ? (nb.at(-1).c / nb[0].o - 1) * 100 : null } });
    }
  }
  process.stdout.write(`year ${y} done\n`);
}
function trade(b, i0, e, sl, tgt, bailAt) {
  const stop = sl ? e * (1 + sl / 100) : Infinity, target = tgt ? e * (1 - tgt / 100) : -Infinity;
  let last = e;
  for (let i = i0; i < b.length && b[i].t < 915; i++) {
    if (bailAt != null && b[i].t >= bailAt) return ((e - b[i].o) / e) * 100 - COST_PCT;
    if (b[i].h >= stop) return -sl - COST_PCT;
    if (i > i0 && b[i].l <= target) return tgt - COST_PCT;
    last = b[i].c;
  }
  return ((e - last) / e) * 100 - COST_PCT;
}
const out = [];
for (const d of days) {
  const b = await fullDay(d.s, d.date), i0 = b.findIndex((x) => x.t >= toMin(LATE ? "09:31" : "09:29"));
  if (i0 < 0) continue;
  const bail = d.fin === d.s ? null : toMin("09:31"), e = b[i0].o;
  out.push({ ...d, entry: e, hold: trade(b, i0, e, 1, 0, bail), quick: trade(b, i0, e, 1, 0.5, bail) });
}
fs.writeFileSync(process.env.OUT, JSON.stringify(out));
console.log(`year ${YEAR}: ${out.length} trades, hold ${out.reduce((a, x) => a + x.hold, 0).toFixed(1)}%, downloads ${req}`);
process.exit(0);
