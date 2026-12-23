// server/backtest/avoid_losers_eval.js
// Step 2 of avoid_losers_test.js: skip rules judged on both halves (Dec 2022-
// Nov 2024, Dec 2024-Dec 2026). A rule helps only if the trades it skips lost
// money in BOTH halves. Rules were fixed before looking at any result.
// Usage: node backtest/avoid_losers_eval.js y0.json y1.json y2.json y3.json
import fs from "fs";
const T = process.argv.slice(2).flatMap((f) => JSON.parse(fs.readFileSync(f, "utf8"))).sort((a, b) => (a.date < b.date ? -1 : 1));
const RULES = {
  "opened above yesterday's close": (f) => f.gap > 0,
  "opened within 1% of yesterday's close": (f) => f.gap > -1,
  "gapped down 3% or more": (f) => f.gap <= -3,
  "fell 3% or more since the open": (f) => f.sinceOpen <= -3,
  "rising since the open": (f) => f.sinceOpen > 0,
  "already bounced 0.5% off the low": (f) => f.offLow >= 0.5,
  "already bounced 1% off the low": (f) => f.offLow >= 1,
  "within 0.2% of the low": (f) => f.offLow <= 0.2,
  "price rose in the last 5 min": (f) => f.last5 > 0,
  "price rose in the last 2 min": (f) => f.last2 > 0,
  "fell 0.5% or more in the last 5 min": (f) => f.last5 <= -0.5,
  "above VWAP": (f) => f.vwap > 0,
  "1% or more below VWAP": (f) => f.vwap <= -1,
  "down less than 3.5%": (f) => f.move > -3.5,
  "down 5% or more": (f) => f.move <= -5,
  "down 6% or more": (f) => f.move <= -6,
  "traded under Rs 20 Cr": (f) => f.crore < 20,
  "traded over Rs 100 Cr": (f) => f.crore > 100,
  "only stock in the 3-9.5% band": (f) => f.inBand === 1,
  "5 or more stocks in the band": (f) => f.inBand >= 5,
  "no results news": (f) => !f.results,
  "NIFTY up on the day": (f) => f.nifty > 0,
  "NIFTY rising since the open": (f) => f.niftyOpen > 0,
  "NIFTY down 0.5% or more": (f) => f.nifty <= -0.5,
};
const sum = (a, k) => a.reduce((x, y) => x + y[k], 0), A = (x) => x.date < "2024-12-01";
const row = (t, k) => `${sum(t.filter(A), k).toFixed(1)} / ${sum(t.filter((x) => !A(x)), k).toFixed(1)}`;
console.log(`${T.length} trades. All: hold ${row(T, "hold")} = ${sum(T, "hold").toFixed(1)}% | 0.5% target ${row(T, "quick")} = ${sum(T, "quick").toFixed(1)}%`);
const g = T.find((x) => x.date === "2026-12-15");
console.log("GAIL:", JSON.stringify(g, (k, v) => (typeof v === "number" ? +v.toFixed(2) : v)));
// NAUKRI 2026-12-23 at 09:28, from its 1-minute candles (not in the cached snapshot)
const N = {"move":-3.16,"gap":0.35,"sinceOpen":-3.5,"offLow":0.19,"last5":-0.21,"last2":-0.45,"vwap":-1.04,"crore":15.49,"inBand":1,"results":false,"nifty":-0.17,"niftyOpen":0.05};
console.log("NAUKRI:", JSON.stringify(N));
console.table(Object.entries(RULES).map(([name, fn]) => {
  const sk = T.filter((x) => fn(x.f)), dec = T.filter((x) => x.date >= "2026-12-01" && fn(x.f));
  return { "skip if": name, skipped: sk.length, "skipped made (hold)": row(sk, "hold"), "left (hold)": +(sum(T, "hold") - sum(sk, "hold")).toFixed(1), "skipped made (0.5%)": row(sk, "quick"),
    "helps both": ["hold", "quick"].filter((k) => sum(sk.filter(A), k) < 0 && sum(sk.filter((x) => !A(x)), k) < 0).join("+") || "-", GAIL: g && fn(g.f) ? "Y" : "", NAUKRI: fn(N) ? "Y" : "", "Dec skipped": dec.map((x) => x.s).join(",") };
}));
