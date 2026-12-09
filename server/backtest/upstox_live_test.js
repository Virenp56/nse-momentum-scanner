// server/backtest/upstox_live_test.js
// Live feasibility: build the F&O losers list for TODAY from Upstox (all F&O
// stocks) at 09:30 and 13:00, time it, and compare with NSE's top-20 lists
// that the app saved today. Usage: node backtest/upstox_live_test.js <day.json>
import fs from "fs";
import { fnoSymbols, isinMap, upstoxJson } from "./lib.js";

const dayFile = process.argv[2];
const saved = dayFile ? JSON.parse(fs.readFileSync(dayFile, "utf8")) : null;
const today = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
const from = new Date(Date.now() + 19800000 - 12 * 86400000).toISOString().slice(0, 10);
const t0 = Date.now();
const syms = await fnoSymbols();
const isin = await isinMap();
let calls = 0, fails = 0;
const rows = [];
await Promise.all(Array.from({ length: 6 }, async (_, w) => {
  for (let i = w; i < syms.length; i += 6) {
    const s = syms[i], code = isin.get(s);
    if (!code) { fails++; continue; }
    const key = encodeURIComponent(`NSE_EQ|${code}`);
    try {
      calls += 2;
      const [intra, daily] = await Promise.all([
        upstoxJson(`https://api.upstox.com/v3/historical-candle/intraday/${key}/minutes/5`),
        upstoxJson(`https://api.upstox.com/v3/historical-candle/${key}/days/1/${today}/${from}`),
      ]);
      const bars = (intra?.data?.candles || []).map(([ts, o, h, l, c, v]) => ({ t: +ts.slice(11, 13) * 60 + +ts.slice(14, 16), c, h, l, v })).sort((a, b) => a.t - b.t);
      const prev = (daily?.data?.candles || []).map(([ts, , , , c]) => ({ d: ts.slice(0, 10), c })).filter((x) => x.d < today).sort((a, b) => (a.d < b.d ? 1 : -1))[0]?.c;
      if (bars.length && prev) rows.push({ s, bars, prev });
      else fails++;
    } catch { fails++; }
  }
}));
const secs = ((Date.now() - t0) / 1000).toFixed(0);
console.log(`Upstox: ${rows.length} of ${syms.length} F&O stocks loaded in ${secs}s (${calls} requests, ${fails} missing)`);

for (const [time, nseTime] of [["09:30", "09:33"], ["13:00", "13:00"]]) {
  const [h, m] = time.split(":").map(Number), scan = h * 60 + m;
  const list = rows.map((r) => {
    const closed = r.bars.filter((b) => b.t + 5 <= scan);
    if (!closed.length) return null;
    const ltp = closed.at(-1).c;
    let pv = 0, vol = 0;
    for (const b of closed) { pv += ((b.h + b.l + b.c) / 3) * b.v; vol += b.v; }
    return { s: r.s, p: ((ltp - r.prev) / r.prev) * 100, ltp, turnCr: (vol * ltp) / 1e7, vwap: pv / vol };
  }).filter(Boolean).sort((a, b) => a.p - b.p);
  const band = list.filter((x) => -x.p >= 3 && -x.p <= 9.5 && x.turnCr >= 5);
  console.log(`\n=== ${time} from Upstox: ${band.length} F&O stocks in the 3-9.5% band ===`);
  console.log(list.slice(0, 8).map((x, i) => `#${i + 1} ${x.s} ${x.p.toFixed(2)}% ltp ${x.ltp}`).join(" | "));
  const nse = saved?.scans?.find((s) => s.time === nseTime);
  if (nse) {
    const L = (nse.losers?.FOSec?.data || []).map((x) => ({ s: x.symbol, p: Number(x.perChange) }));
    console.log(`NSE top-20 at ${nseTime}: ${L.filter((x) => -x.p >= 3 && -x.p <= 9.5).map((x) => `${x.s} ${x.p}%`).join(", ") || "none in band"} | 20th loser ${L.at(-1)?.s} ${L.at(-1)?.p}%`);
    const missing = band.filter((x) => !L.some((y) => y.s === x.s));
    console.log(`in band on Upstox but NOT in NSE top-20: ${missing.map((x) => x.s).join(", ") || "none"}`);
    console.log(`app's pick at ${nseTime}: ${(nse.recommendations?.topPicks || []).map((p) => p.symbol).join(", ") || "none"}`);
  }
}
process.exit(0);
