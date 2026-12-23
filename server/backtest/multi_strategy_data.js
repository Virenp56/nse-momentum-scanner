// server/backtest/multi_strategy_data.js
// Step 1 of 2 for multi_strategy_test.js: adds what was known before 09:28
// about each trade from avoid_losers_test.js (last days, usual volume, how
// jumpy the stock is, first candle) and its 1-minute prices for the day.
// Usage: YEAR=0..3 IN=al_y.json OUT=ms_y.json node --max-old-space-size=2000 backtest/multi_strategy_data.js
import fs from "fs";
import path from "path";
import { loadData, toMin, CACHE_DIR } from "./lib.js";
const trades = JSON.parse(fs.readFileSync(process.env.IN, "utf8")), y = Number(process.env.YEAR);
const end = new Date("2026-12-17T00:00:00Z"); // same snapshot as avoid_losers_test.js
end.setUTCDate(end.getUTCDate() - 365 * (3 - y) - (y < 3 ? 1 : 0));
const { data, nifty } = await loadData(y < 3 ? 364 : 365, { endDate: end.toISOString().slice(0, 10), withDelivery: false });
const nd = [...nifty.daily.keys()].sort(), pc = (a, b) => (a / b - 1) * 100, avg = (a) => a.reduce((x, z) => x + z, 0) / a.length;
const out = trades.map((x) => {
  const { bars, daily } = data.get(x.s), D = [...daily.keys()].sort().filter((d) => d < x.date).slice(-11), c = D.map((d) => daily.get(d));
  const early = (d) => (bars.get(d) || []).filter((b) => b.t < toMin("09:25")).reduce((a, b) => a + b.v, 0);
  const past = [...bars.keys()].sort().filter((d) => d < x.date).slice(-10).map(early).filter((v) => v > 0);
  const t = bars.get(x.date) || [], b0 = t[0], n = nd.filter((d) => d < x.date).slice(-2).map((d) => nifty.daily.get(d));
  const f = { ...x.f, price: x.entry, weekday: new Date(x.date).getUTCDay(),
    prev1: c.length > 1 ? pc(c.at(-1), c.at(-2)) : null, prev5: c.length > 5 ? pc(c.at(-1), c.at(-6)) : null, prev10: c.length > 10 ? pc(c.at(-1), c[0]) : null,
    jumpy: c.length > 5 ? avg(c.slice(1).map((v, i) => Math.abs(pc(v, c[i])))) : null, relVol: past.length >= 5 ? early(x.date) / avg(past) : null,
    first5: b0 ? pc(b0.c, b0.o) : null, range: t.length ? pc(Math.max(...t.filter((b) => b.t < toMin("09:25")).map((b) => b.h)), Math.min(...t.filter((b) => b.t < toMin("09:25")).map((b) => b.l))) : null,
    niftyPrev: n.length > 1 ? pc(n[1], n[0]) : null };
  const j = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, `ux1m_${x.s}_${x.date}`.replace(/[^a-z0-9._-]/gi, "_"))));
  const m = j.data.candles.filter((k) => k[0].startsWith(x.date)).map((k) => [+k[0].slice(11, 13) * 60 + +k[0].slice(14, 16), k[1], k[2], k[3], k[4]]).sort((a, b) => a[0] - b[0]).filter((k) => k[0] < 915);
  return { date: x.date, s: x.s, same: x.fin === x.s, f, m };
});
fs.writeFileSync(process.env.OUT, JSON.stringify(out));
console.log(`year ${y}: ${out.length} trades, relVol known for ${out.filter((x) => x.f.relVol != null).length}`);
process.exit(0);
