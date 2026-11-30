// server/backtest/capital.js
// Rupee simulation of the backtest trades for a small intraday account.
// Reads backtest/results/report.json (run backtest.js first).
//
// Usage: node backtest/capital.js [capital=20000] [leverage=5]
//
// - Exposure per trade = capital x leverage, whole shares only.
// - Only one position at a time: if the 11:00 trade is still open at 13:00,
//   the 13:00 pick is skipped (margin is still blocked).
// - Two charge models:
//     "itemized": typical discount-broker intraday charges (approximate):
//        brokerage min(Rs 20, 0.03%) per order, STT 0.025% on the sell leg,
//        exchange txn 0.00297% both legs, SEBI Rs 10/crore, GST 18% on
//        (brokerage + exchange + SEBI), stamp duty 0.003% on the buy leg.
//     "flat":     0.1% of turnover per round trip (charges + slippage cushion)
// - Fixed mode: exposure always based on the starting capital.
//   Compounding mode: exposure based on current equity.

import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";

const CAPITAL = Number(process.argv[2]) || 20000;
const LEVERAGE = Number(process.argv[3]) || 5;
const dir = path.dirname(fileURLToPath(import.meta.url));
const { trades, period } = JSON.parse(await fs.readFile(path.join(dir, "results", "report.json"), "utf-8"));

function itemizedCharges(buyValue, sellValue) {
  const brokerage = Math.min(20, buyValue * 0.0003) + Math.min(20, sellValue * 0.0003);
  const stt = sellValue * 0.00025;
  const exchange = (buyValue + sellValue) * 0.0000297;
  const sebi = ((buyValue + sellValue) / 1e7) * 10;
  const gst = (brokerage + exchange + sebi) * 0.18;
  const stamp = buyValue * 0.00003;
  return brokerage + stt + exchange + sebi + gst + stamp;
}

function simulate(model, compounding) {
  let equity = CAPITAL, peak = CAPITAL, maxDd = 0, lowest = CAPITAL;
  const months = {};
  let skipped = 0, taken = 0, chargesTotal = 0;
  let busyUntil = { date: "", time: "00:00" };

  for (const t of trades) {
    // margin still blocked by an earlier trade the same day?
    if (busyUntil.date === t.date && busyUntil.time > t.time) { skipped++; continue; }
    const base = compounding ? equity : CAPITAL;
    const qty = Math.floor((base * LEVERAGE) / t.entry);
    if (qty < 1 || equity <= 0) { skipped++; continue; }
    const entryValue = qty * t.entry;
    const exitValue = qty * t.exit;
    const pnlGross = t.side === "LONG" ? exitValue - entryValue : entryValue - exitValue;
    const [buyValue, sellValue] = t.side === "LONG" ? [entryValue, exitValue] : [exitValue, entryValue];
    const charges = model === "flat" ? entryValue * 0.001 : itemizedCharges(buyValue, sellValue);
    const pnl = pnlGross - charges;

    equity += pnl;
    chargesTotal += charges;
    taken++;
    peak = Math.max(peak, equity);
    maxDd = Math.max(maxDd, peak - equity);
    lowest = Math.min(lowest, equity);
    busyUntil = { date: t.date, time: t.exitTime };

    const m = (months[t.date.slice(0, 7)] ||= { trades: 0, wins: 0, pnl: 0, charges: 0 });
    m.trades++; m.pnl += pnl; m.charges += charges; if (pnl > 0) m.wins++;
  }
  return { equity, maxDd, lowest, months, skipped, taken, chargesTotal };
}

const rs = (v) => `${v < 0 ? "-" : ""}Rs ${Math.abs(Math.round(v)).toLocaleString("en-IN")}`;

console.log(`Period ${period}. Capital ${rs(CAPITAL)} x ${LEVERAGE} leverage = up to ${rs(CAPITAL * LEVERAGE)} per trade, one position at a time.\n`);

for (const model of ["itemized", "flat"]) {
  const fixed = simulate(model, false);
  console.log(`=== Charges: ${model === "itemized" ? "itemized broker charges (~0.07%)" : "flat 0.1% (charges + slippage)"} | fixed Rs ${CAPITAL} capital ===`);
  console.table(Object.fromEntries(Object.entries(fixed.months).map(([m, v]) => [m, {
    trades: v.trades, "win %": +((v.wins / v.trades) * 100).toFixed(0),
    "profit Rs": Math.round(v.pnl), "charges Rs": Math.round(v.charges),
    "return on capital %": +((v.pnl / CAPITAL) * 100).toFixed(1),
  }])));
  const total = fixed.equity - CAPITAL;
  console.log(`Trades taken ${fixed.taken}, skipped (margin busy) ${fixed.skipped}. Total charges ${rs(fixed.chargesTotal)}.`);
  console.log(`YEAR: ${rs(total)} = ${((total / CAPITAL) * 100).toFixed(1)}% on ${rs(CAPITAL)}. Worst drawdown ${rs(fixed.maxDd)} (${((fixed.maxDd / CAPITAL) * 100).toFixed(1)}% of capital). Lowest account value ${rs(fixed.lowest)}.`);
  const comp = simulate(model, true);
  console.log(`Compounding (reinvest profits): ending equity ${rs(comp.equity)} (${(((comp.equity - CAPITAL) / CAPITAL) * 100).toFixed(1)}%), worst drawdown ${rs(comp.maxDd)}.\n`);
}
process.exit(0);
