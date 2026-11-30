// server/backtest/backtest.js
// Backtest the CURRENT live strategy (src/strategyConfig.js) over the last N
// calendar days.  Usage:  node --max-old-space-size=8192 backtest/backtest.js [days=365]
//
// Replays the 11:00 and 13:00 scans with the same rule functions the live
// server uses, enters at the scan price, fixed % stop and target (stop is
// checked first inside a bar), squares off at STRATEGY.squareOff, and deducts
// ~0.1% round-trip costs. Prints results at 0.05-0.15% costs too.

import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { STRATEGY } from "../src/strategyConfig.js";
import { loadData, replay, runStrategy, summarize, COST_PCT } from "./lib.js";

const DAYS = Number(process.argv[2]) || 365;
const OUT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "results");

const group = (trades, key) => {
  const m = new Map();
  trades.forEach((t) => { const k = key(t); if (!m.has(k)) m.set(k, []); m.get(k).push(t); });
  return Object.fromEntries([...m.entries()].sort().map(([k, v]) => [k, summarize(v)]));
};

// Long periods are processed one year at a time (oldest first) so only one
// year of candles is in memory; trades are combined afterwards.
const COSTS = [0.05, 0.08, 0.1, 0.15];
const ymd = (d) => d.toISOString().slice(0, 10);
const today = new Date(ymd(new Date(Date.now() + 19800000)));
const windows = [];
for (let remaining = DAYS; remaining > 0; remaining -= 365) {
  const end = new Date(today);
  end.setUTCDate(end.getUTCDate() - (remaining - Math.min(remaining, 365)));
  windows.push({ days: Math.min(remaining, 365), endDate: ymd(end) });
}

let trades = [];
const rejections = {};
const costTotals = Object.fromEntries(COSTS.map((c) => [c, []]));
const seen = new Set();
let tradingDays = 0, universe = 0, firstDate = null, lastDate = null;
for (const w of windows) {
  const loaded = await loadData(w.days, { endDate: w.endDate, withDelivery: false });
  const days = (await replay(loaded)).filter((d) => !seen.has(d.date)); // windows share an edge day
  days.forEach((d) => seen.add(d.date));
  const res = runStrategy(days, STRATEGY, { collectRejections: true });
  trades.push(...res.trades);
  for (const [k, v] of Object.entries(res.rejections)) rejections[k] = (rejections[k] || 0) + v;
  for (const c of COSTS) costTotals[c].push(...runStrategy(days, STRATEGY, { costPct: c }).trades);
  tradingDays += days.length;
  universe = Math.max(universe, loaded.usable.length);
  firstDate ||= days[0]?.date;
  lastDate = days.at(-1)?.date || lastDate;
}
trades.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));

const report = {
  period: `${firstDate} to ${lastDate}`,
  tradingDays,
  universe,
  costPctRoundTrip: COST_PCT,
  strategy: STRATEGY,
  overall: summarize(trades),
  byYear: group(trades, (t) => t.date.slice(0, 4)),
  bySide: group(trades, (t) => t.side),
  bySlot: group(trades, (t) => t.time),
  byMonth: group(trades, (t) => t.date.slice(0, 7)),
  costSensitivity: Object.fromEntries(COSTS.map((c) => [`${c}%`, summarize(costTotals[c]).totalNetPct])),
  rejections,
};

await fs.mkdir(OUT_DIR, { recursive: true });
await fs.writeFile(path.join(OUT_DIR, "report.json"), JSON.stringify({ ...report, trades }, null, 2));
const cols = Object.keys(trades[0] || {});
await fs.writeFile(path.join(OUT_DIR, "trades.csv"), [cols.join(","), ...trades.map((t) => cols.map((c) => t[c]).join(","))].join("\n"));

console.log(`\nPeriod ${report.period} (${report.tradingDays} trading days, ${report.universe} stocks)`);
console.log("=== OVERALL ==="); console.table([report.overall]);
console.log("=== BY YEAR ==="); console.table(report.byYear);
console.log("=== BY SIDE ==="); console.table(report.bySide);
console.log("=== BY SLOT ==="); console.table(report.bySlot);
console.log("=== BY MONTH ==="); console.table(report.byMonth);
console.log("=== TOTAL NET % AT DIFFERENT COSTS PER TRADE ==="); console.table([report.costSensitivity]);
console.log("=== WHY CANDIDATES / SLOTS WERE SKIPPED ==="); console.table(rejections);
console.log(`\nSaved: ${path.join(OUT_DIR, "report.json")} and trades.csv`);
process.exit(0);
