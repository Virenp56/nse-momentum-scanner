// server/backtest/likely_pick_test.js
// The 09:28 "likely pick" on every day saved in the app's database.
// Rebuilds, from Upstox 5-minute candles (same rules as the live scan):
//   likely  = top 3 at the candle ending 09:25 (what the 09:28 preview uses)
//   final   = pick at the candle ending 09:30
// compares them with the pick the app actually saved, and replays a market
// sell at 09:31 (order screen prepared from the preview) on 1-minute prices:
// 0.5% target with no stop, and 1% stop held to 15:15. ~0.1% costs.
//
// Usage: node --max-old-space-size=4096 backtest/likely_pick_test.js <history.json>
import fs from "fs";
import { loadData, toMin, COST_PCT, upstoxJson, cached, isinMap } from "./lib.js";
import { boardMeetingsIn, corporateActionsIn } from "./newsdata.js";

const hist = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const dbDays = hist.map((d) => {
  const s = d.scans.find((x) => x.time === "09:30");
  const m = d.scans.find((x) => x.time > "09:30" && x.time < "10:00" && x.picks?.length);
  return { date: d.date, saved: s ? (s.picks?.[0]?.symbol || "no pick") : m ? `${m.picks[0].symbol} (manual ${m.time})` : "no 09:30 scan" };
}).sort((a, b) => (a.date < b.date ? -1 : 1));
const today = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
const { data, nifty, usable } = await loadData(40, { endDate: today, withDelivery: false });
const allDaily = [...nifty.daily.keys()].sort();
const months = [...new Set(dbDays.map((d) => d.date.slice(0, 7)).concat(dbDays.map((d) => { const x = new Date(d.date + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() - 7); return x.toISOString().slice(0, 7); })))];
const meet = (await Promise.all(months.map(boardMeetingsIn))).flat();
const acts = (await Promise.all(months.map(corporateActionsIn))).flat();
const isin = await isinMap();

function pickAt(date, scan, n) {
  const pd = allDaily.filter((x) => x < date).at(-1);
  const cands = [];
  for (const s of usable) {
    const bars = data.get(s).bars.get(date), prev = data.get(s).daily.get(pd);
    if (!bars || !prev) continue;
    const closed = bars.filter((b) => b.t + 5 <= scan);
    if (!closed.length) continue;
    const ltp = closed.at(-1).c, p = ((ltp - prev) / prev) * 100;
    const turn = (closed.reduce((a, b) => a + b.v, 0) * ltp) / 1e7;
    if (-p < 3 || -p > 9.5 || turn < 5) continue;
    if (acts.some((a) => a.s === s && a.d === date)) continue;
    cands.push({ s, p, ltp, results: meet.some((m) => m.s === s && m.results && (m.d === date || m.d === pd)) });
  }
  cands.sort((a, b) => a.p - b.p);
  return [...cands.filter((c) => c.results), ...cands.filter((c) => !c.results)].slice(0, n);
}
async function oneMin(s, date) {
  const j = await cached(`ux1m_${s}_${date}`, () => upstoxJson(`https://api.upstox.com/v3/historical-candle/${encodeURIComponent(`NSE_EQ|${isin.get(s)}`)}/minutes/1/${date}/${date}`));
  return (j?.data?.candles || []).filter((c) => String(c[0]).slice(0, 10) === date)
    .map(([ts, o, h, l, c]) => ({ t: +ts.slice(11, 13) * 60 + +ts.slice(14, 16), o, h, l, c })).sort((a, b) => a.t - b.t);
}
function exitFrom(b, i0, e, sl, tgt) {
  const stop = sl ? e * (1 + sl / 100) : Infinity, target = tgt ? e * (1 - tgt / 100) : -Infinity;
  let last = e;
  for (let i = i0; i < b.length && b[i].t < 915; i++) {
    if (b[i].h >= stop) return { n: -sl - COST_PCT, how: `stopped ${Math.floor(b[i].t / 60)}:${String(b[i].t % 60).padStart(2, "0")}` };
    if (i > i0 && b[i].l <= target) return { n: tgt - COST_PCT, how: `target after ${b[i].t - b[i0].t} min` };
    last = b[i].c;
  }
  return { n: ((e - last) / e) * 100 - COST_PCT, how: "closed 15:15" };
}
const rows = [];
for (const d of dbDays) {
  if (!data.get(usable[0])?.bars.get(d.date)) { rows.push({ date: d.date, note: "no candle data" }); continue; }
  const likely = pickAt(d.date, toMin("09:25"), 3), fin = pickAt(d.date, toMin("09:30"), 1)[0];
  const row = { date: d.date, "saved pick": d.saved, "likely 9:28 (#1, #2, #3)": likely.map((c) => `${c.s} ${c.p.toFixed(1)}%`).join(", ") || "none",
    "rebuilt 9:30": fin ? fin.s : "none", "#1 = 9:30?": fin && likely[0]?.s === fin.s ? "YES" : fin && likely.some((c) => c.s === fin.s) ? "backup" : fin ? "no" : "-" };
  if (fin && likely[0]?.s === fin.s) {
    const b = await oneMin(fin.s, d.date);
    const i0 = b.findIndex((x) => x.t >= toMin("09:31"));
    const e = b[i0]?.o;
    const tgt = exitFrom(b, i0, e, 0, 0.5), hold = exitFrom(b, i0, e, 1, 0);
    Object.assign(row, { "sell 9:31 @": e, "0.5% target, no stop": `${tgt.n.toFixed(2)}% (${tgt.how})`, "1% stop, hold": `${hold.n.toFixed(2)}% (${hold.how})` });
  }
  rows.push(row);
}
for (const r of rows) console.log(JSON.stringify(r));
process.exit(0);
