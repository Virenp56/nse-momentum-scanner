// src/strategyConfig.js
// Shared by the live server (index.js) and the backtest (backtest/backtest.js).

// One scan a day at 09:30 (scans are independent; one pick per scan).
// 09:30 only (2026-12-17, user's choice): the 13:00 slot is no longer scanned.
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
  // No trade today when the chosen stock has less than this traded so far
  // (Rs crore). It does NOT move on to the next stock: only skipping the day
  // was tested. backtest/avoid_losers_test.js (09:29 routine, 1% stop, hold,
  // 4 years): picks under 50 Cr by 09:28 lost -19.2% / -12.1% in the two
  // halves (359 trades); the other 460 made +33.4% / +88.1%. Every limit from
  // 10 to 50 Cr was negative in both halves.
  minPickTurnoverCr: 50,
  maxCandidates: 8, // how many ranked losers to check per scan
  // News factors (backtest/news_test.js, 4 years): prefer losers whose
  // results / board meeting was today or last session, and skip stocks with
  // an ex-date today. Raised the 4-year result from +28.7% to +65.1%
  // (better in both halves). Set news: null to turn off.
  news: { preferResults: true, skipExDateToday: true },
  // Stop 1% above the FILL price. backtest/entry_232_test.js (1-minute data,
  // entry rule below): stop 0.75% +27%, 1% +25%, 1.5% +37% over 4 years.
  slPct: 1,
  // Entry a person can take (2026-12-17): the old "limit at the pick price
  // within 10 min" only worked if filled in the first minute (1-minute
  // replay: order placed at 09:31 +5%, at 09:32 -33%). Rule: 3 minutes after
  // the pick, sell at MARKET only if the price is still at or below the pick
  // price (still falling); if it bounced above it, skip the day.
  // 4 years: 475 trades (57% of days), +7.2% / +20.0% in the two halves.
  // Replaced on the card 2026-12-23 by the 09:29 routine (sell the 09:28 pick,
  // buy back at 09:31 if not confirmed: avoid_losers_test.js, +121.5% / 460).
  entry: { rule: "market-if-at-or-below", checkFromMins: 2, checkByMins: 3 },
  targetPct: 0, // 0 = no target, hold until squareOff
  squareOff: "15:15",
};

// 13:00 pick: ONLY results-driven F&O losers (results / board meeting today
// or last session), trading below VWAP, stop 1.5%, held to 15:15.
// backtest/news13_test.js (4 years, F&O): +16.3% / +18.9% in the two halves,
// +35.2% over 274 trades (0.13%/trade, PF 1.34); 8 of 12 nearby variants
// were profitable in both halves. Without the results filter, no 13:00 rule
// (shorts or longs, 120 tested) was profitable in both halves, so on days
// with no results-driven loser there is no 13:00 pick.
//
// Second pick (backtest/second_pick_test.js): the next results-driven loser
// below VWAP did about as well as the first (+6.3% / +9.6% in the two halves,
// +15.9% over 145 trades, 0.11%/trade, PF 1.28 vs 0.125%, PF 1.34 for #1),
// so 13:00 can give 2 picks. The third did not (-7.3%). At 09:30 the second
// stock lost (-8.3%, -30.4% in the recent half), so 09:30 stays at one.
export const STRATEGY_1300 = {
  ...STRATEGY,
  minPickTurnoverCr: 0, // only tested for 09:30
  requireVwapSide: true,
  slPct: 1.5,
  news: { preferResults: true, skipExDateToday: true, resultsOnly: true },
  picks: 2,
};

// Rules per scan time (manual scans at other times use the 09:30 rules)
export const SLOT_STRATEGIES = { "09:30": STRATEGY, "13:00": STRATEGY_1300 };

// ---------------------------------------------------------------------------
// MONTHLY "Momentum + Low-Volatility" strategy (swing / positional, long only)
// Found and checked with backtest/stocks.js: chosen on 2010-2018, unseen
// 2019-2026 gave ~21% a year with a ~14% worst drop (NIFTY: 11%, 38%).
// Once a month, on the last trading day's close:
//   universe = top `universe` NSE EQ stocks by traded value on the first
//              trading day of the month (>= minValueCr traded, >= minPrice)
//   score    = average of (rank by momentumMonths return, skipping the latest
//              skipDays) and (rank by lowest volDays daily volatility)
//   hold the best `topN`, equal amounts; buy at the next day's open
// The server runs it at 08:30 IST on the first weekday of each month (on the
// previous month's final close), so orders go in at that morning's open.
//   trend switch: if NIFTY closes below its trendSma-day average, hold cash
export const MONTHLY = {
  topN: 20,
  universe: 500,
  minPrice: 20,
  minValueCr: 1,
  momentumMonths: 12,
  skipDays: 21,
  volDays: 252,
  minVolObs: 200,
  minHistoryDays: 260,
  trendSma: 200,
  runAt: "08:30", // IST, first weekday of each month
};
