// server/backtest/likely_1m_test.js
// Should the 09:28 likely pick rank stocks on fresher prices (1-minute data up
// to 09:26 / 09:27 / 09:28) instead of the 5-minute candle ending 09:25?
// Same rules as the live scan (3-9.5% down, >= Rs 5 Cr traded, ex-date skip,
// results first). Routine traded: sell likely #1 at the entry minute; if the
// 09:30 pick (5-minute candle, as live) is a different stock, buy back at
// 09:31. Exits: 1% stop held to 15:15, and 0.5% target with no stop.
// One-time download: 1-minute 09:15-09:31 bars for every F&O stock, one
// request per stock per month, kept compact in the cache (um1_*).
//
// Usage: [DAYS=60] node --max-old-space-size=6144 backtest/likely_1m_test.js
import { loadData, toMin, COST_PCT, upstoxJson, cached, isinMap } from "./lib.js";
import { boardMeetingsIn, corporateActionsIn } from "./newsdata.js";

const ymd = (d) => d.toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
const isin = await isinMap();
const todayIso = ymd(new Date(Date.now() + 19800000));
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
for (let y = 0; y < chunks.length; y++) {
  const { len, endDate } = chunks[y];
  const { data, nifty, usable, tradingDays } = await loadData(len, { endDate, withDelivery: false });
  const allDaily = [...nifty.daily.keys()].sort();
  const months = [...new Set(tradingDays.flatMap((d) => [addDays(d, -7).slice(0, 7), d.slice(0, 7)]))];
  const meet = (await Promise.all(months.map(boardMeetingsIn))).flat();
  const acts = (await Promise.all(months.map(corporateActionsIn))).flat();
  const mm = new Map(); // `${s}|${ym}` -> month data
  for (const ym of [...new Set(tradingDays.map((d) => d.slice(0, 7)))]) for (const s of usable) mm.set(`${s}|${ym}`, await morningMonth(s, ym));
  for (const date of tradingDays) {
    if (date > endDate) continue;
    const pd = allDaily.filter((x) => x < date).at(-1);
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
        if (-p < 3 || -p > 9.5 || turn < 5) continue;
        if (acts.some((a) => a.s === s && a.d === date)) continue;
        c.push({ s, p, results: meet.some((m) => m.s === s && m.results && (m.d === date || m.d === pd)) });
      }
      c.sort((a, b) => a.p - b.p);
      return (c.find((x) => x.results) || c[0])?.s || null;
    };
    const fin = rank(toMin("09:30"), false);
    const likely = { "09:25 (5-min, live now)": rank(toMin("09:25"), false) };
    for (const t of RANK_AT) likely[`${t} (1-min)`] = rank(toMin(t), true);
    days.push({ date, fin, likely });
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
const variants = Object.keys(days[0].likely);
const rows = [];
for (const v of variants) for (const entry of ["09:28", "09:29"]) {
  const entryMin = toMin(entry);
  // a ranking on prices up to 09:28 cannot be acted on at 09:28
  if (v.startsWith("09:28") && entry === "09:28") continue;
  const res = { t: [], u: [] };
  let same = 0, both = 0;
  for (const d of days) {
    const s = d.likely[v];
    if (s && d.fin) { both++; if (s === d.fin) same++; }
    if (!s) continue;
    const b = await fullDay(s, d.date);
    const i0 = b.findIndex((x) => x.t >= entryMin);
    if (i0 < 0) continue;
    const bail = d.fin === s ? null : toMin("09:31");
    res.t.push({ date: d.date, n: trade(b, i0, b[i0].o, 1, 0, bail) });
    res.u.push({ date: d.date, n: trade(b, i0, b[i0].o, 0, 0.5, bail) });
  }
  const sum = (a) => a.reduce((x, y) => x + y.n, 0);
  const fmt = (a) => { const A = a.filter((x) => x.date < "2024-12-01"), B = a.filter((x) => x.date >= "2024-12-01"); return `${sum(A).toFixed(1)} / ${sum(B).toFixed(1)} = ${sum(a).toFixed(1)}%`; };
  rows.push({ "rank on prices up to": v, "sell at": entry, "same as 9:30 pick": `${Math.round((same / Math.max(1, both)) * 100)}%`, trades: res.t.length,
    "1% stop, hold (halves = 4y)": fmt(res.t), "0.5% target, no stop": fmt(res.u) });
}
console.log(`\n${days.length} days; new 1-minute downloads this run: ${req}`);
console.table(rows);
process.exit(0);
