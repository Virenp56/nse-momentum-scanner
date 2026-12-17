// server/backtest/early_entry_test.js
// Enter at 09:28 on the "likely pick" (rules at the 09:25 candle) or wait for
// the 09:30 pick? 4 years, F&O, same rules as the live scan, 1-minute prices.
//   A  likely #1, market sell at 09:28, keep it
//   B  likely #1 at 09:28; if the 09:30 pick is a different stock, buy back at 09:31
//   C  wait for the 09:30 pick, market sell at 09:31
//   D  09:30 pick, at 09:33 market sell only if price <= 09:30 price (current card)
// Exits: 1% stop held to 15:15, and 0.5% target with no stop (15:15 if not hit).
// ~0.1% costs per trade. Halves: Dec 2022-Nov 2024 / Dec 2024-Nov 2026.
//
// Usage: [ENTRY=09:29] node --max-old-space-size=4096 backtest/early_entry_test.js
import { loadData, toMin, COST_PCT, upstoxJson, cached, isinMap } from "./lib.js";
import { boardMeetingsIn, corporateActionsIn } from "./newsdata.js";

const ymd = (d) => d.toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
const isin = await isinMap();
const days = [];
const today = new Date(ymd(new Date(Date.now() + 19800000)));
for (let y = 0; y < 4; y++) {
  const end = new Date(today);
  end.setUTCDate(end.getUTCDate() - 365 * (3 - y));
  if (y < 3) end.setUTCDate(end.getUTCDate() - 1);
  const endDate = ymd(end);
  const { data, nifty, usable, tradingDays } = await loadData(y < 3 ? 364 : 365, { endDate, withDelivery: false });
  const allDaily = [...nifty.daily.keys()].sort();
  const months = [...new Set(tradingDays.flatMap((d) => [addDays(d, -7).slice(0, 7), d.slice(0, 7)]))];
  const meet = (await Promise.all(months.map(boardMeetingsIn))).flat();
  const acts = (await Promise.all(months.map(corporateActionsIn))).flat();
  for (const date of tradingDays) {
    if (date > endDate) continue;
    const pd = allDaily.filter((x) => x < date).at(-1);
    const pickAt = (scan) => {
      const c = [];
      for (const s of usable) {
        const bars = data.get(s).bars.get(date), prev = data.get(s).daily.get(pd);
        if (!bars || !prev) continue;
        const closed = bars.filter((b) => b.t + 5 <= scan);
        if (!closed.length) continue;
        const ltp = closed.at(-1).c, p = ((ltp - prev) / prev) * 100;
        const turn = (closed.reduce((a, b) => a + b.v, 0) * ltp) / 1e7;
        if (-p < 3 || -p > 9.5 || turn < 5) continue;
        if (acts.some((a) => a.s === s && a.d === date)) continue;
        c.push({ s, p, ltp, results: meet.some((m) => m.s === s && m.results && (m.d === date || m.d === pd)) });
      }
      c.sort((a, b) => a.p - b.p);
      return c.find((x) => x.results) || c[0] || null;
    };
    const likely = pickAt(toMin("09:25")), fin = pickAt(toMin("09:30"));
    if (likely || fin) days.push({ date, likely, fin });
  }
  process.stdout.write(`year ${y} done\n`);
}

let fetched = 0;
async function oneMin(s, date) {
  const code = isin.get(s);
  if (!code) return null;
  const j = await cached(`ux1m_${s}_${date}`, () => { fetched++; return upstoxJson(`https://api.upstox.com/v3/historical-candle/${encodeURIComponent(`NSE_EQ|${code}`)}/minutes/1/${date}/${date}`); });
  return (j?.data?.candles || []).filter((c) => String(c[0]).slice(0, 10) === date)
    .map(([ts, o, h, l, c]) => ({ t: +ts.slice(11, 13) * 60 + +ts.slice(14, 16), o, h, l, c })).sort((a, b) => a.t - b.t);
}
// short from bar i0 at price e; bailAt: buy back at that minute's open (if still open)
function trade(b, i0, e, sl, tgt, bailAt = null) {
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
const ENTRY = process.env.ENTRY || "09:28"; // when the likely pick is sold
const S = { A: { u: [], t: [] }, B: { u: [], t: [] }, C: { u: [], t: [] }, D: { u: [], t: [] } };
let same = 0, both = 0, onlyLikely = 0, onlyFinal = 0;
for (const d of days) {
  if (d.likely && d.fin) { both++; if (d.likely.s === d.fin.s) same++; }
  else if (d.likely) onlyLikely++; else onlyFinal++;
  const add = (k, b, i0, e, bail = null) => {
    S[k].u.push({ date: d.date, n: trade(b, i0, e, 0, 0.5, bail) });
    S[k].t.push({ date: d.date, n: trade(b, i0, e, 1, 0, bail) });
  };
  if (d.likely) {
    const b = await oneMin(d.likely.s, d.date);
    const i0 = b?.findIndex((x) => x.t >= toMin(ENTRY));
    if (b && i0 >= 0) {
      add("A", b, i0, b[i0].o);
      add("B", b, i0, b[i0].o, d.fin?.s === d.likely.s ? null : toMin("09:31"));
    }
  }
  if (d.fin) {
    const b = await oneMin(d.fin.s, d.date);
    if (b) {
      const i1 = b.findIndex((x) => x.t >= toMin("09:31"));
      if (i1 >= 0) add("C", b, i1, b[i1].o);
      const i3 = b.findIndex((x) => x.t >= toMin("09:33"));
      if (i3 >= 0 && b[i3].o <= d.fin.ltp) add("D", b, i3, b[i3].o);
    }
  }
}
const sum = (a) => a.reduce((x, y) => x + y.n, 0);
const fmt = (a) => { const A = a.filter((x) => x.date < "2024-12-01"), B = a.filter((x) => x.date >= "2024-12-01"); const all = a.map((x) => x.n); const g = all.filter((v) => v > 0).reduce((x, y) => x + y, 0), l = -all.filter((v) => v < 0).reduce((x, y) => x + y, 0); return `${sum(A).toFixed(1)} / ${sum(B).toFixed(1)} = ${sum(a).toFixed(1)}% (PF ${(l ? g / l : 0).toFixed(2)})`; };
console.log(`\n${days.length} days; likely #1 = 09:30 pick on ${same} of ${both} days with both; preview but no 09:30 pick ${onlyLikely}; 09:30 pick without preview ${onlyFinal}; new 1-min downloads ${fetched}`);
const names = { A: `A  likely #1, sell ${ENTRY}, keep`, B: `B  likely #1 at ${ENTRY}, buy back 9:31 if not the 9:30 pick`, C: "C  wait for 9:30 card, sell 9:31", D: "D  9:30 pick, sell 9:33 only if <= 9:30 price (current)" };
console.table(Object.entries(S).map(([k, v]) => ({ entry: names[k], trades: v.t.length, "0.5% target, no stop (halves = 4y)": fmt(v.u), "1% stop, hold (halves = 4y)": fmt(v.t) })));
process.exit(0);
