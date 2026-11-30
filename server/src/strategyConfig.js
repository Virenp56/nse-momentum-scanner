// src/strategyConfig.js
// Shared by the live server (index.js) and the backtest (backtest/backtest.js).

// One scan a day at 09:30 (scans are independent; one pick per scan).
export const SCAN_TIMES = ["09:30"];
export const PICK_TIMES = SCAN_TIMES;
export const PICKS_PER_SLOT = 1;
// false = a later scan may pick the same stock as an earlier one
export const EXCLUDE_EARLIER_PICKS = false;

// "Opening-loser short": at 09:30 short the biggest F&O loser that is down
// 3-10%, stop 0.75%, no target, square off 15:15.
//
// Found by backtest/search.js (903k combinations, chosen on Dec 2023-Nov 2025)
// and confirmed by backtest/verify.js on Dec 2022-Nov 2023, a year no search
// had seen (+25.4%). Only works at the open: the same rule at 09:45 is flat
// and at 10:00 loses. Judge changes on 4 years, not the last few weeks.
// Changing a value here changes live picks.
export const STRATEGY = {
  direction: "short", // "short" | "long" | "with-nifty"
  minNiftyMovePct: 0.3, // only used by "with-nifty"
  minMovePct: 3, // stock must be down at least this % ...
  maxMovePct: 9.5, // ... and at most this % (a stock locked at its -10% band cannot be shorted)
  requireVwapSide: false, // require price on the trade side of VWAP
  requireEmaTrend: false, // require 5m EMA9/EMA20 aligned with the trade
  minTurnoverCr: 5, // Rs crore traded so far today (liquidity floor)
  maxCandidates: 8, // how many ranked losers to check per scan
  slPct: 0.75, // fixed stop-loss %
  targetPct: 0, // 0 = no target, hold until squareOff
  squareOff: "15:15",
};
