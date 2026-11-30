// src/recommendations.js
// Rules-based intraday engine (no external AI). What it trades is set by
// STRATEGY in strategyConfig.js:
//   direction "short"      -> SHORT the biggest F&O loser within the move band
//   direction "long"       -> BUY the biggest F&O gainer within the move band
//   direction "with-nifty" -> long on green-NIFTY days, short on red days,
//                             no trade when NIFTY is within minNiftyMovePct
// Optional VWAP / 5m EMA confirmation, fixed % stop, optional fixed % target,
// otherwise hold until the square-off time.
//
// The rule functions (stockFeatures / checkRules / tradeLevels) are pure and
// shared with the backtest (server/backtest/lib.js).

import {
  fetchChartData,
  fetchGetQuoteData,
  fetchAllIndices,
  fetchIntraday5m,
} from "./nse.js";
import { STRATEGY } from "./strategyConfig.js";

// ============================================================================
// SMALL HELPERS
// ============================================================================

const roundTick = (v, tick = 0.05) =>
  Number((Math.round(v / tick) * tick).toFixed(2));

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const idx = next++;
      results[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return results;
}

// ============================================================================
// TECHNICAL INDICATORS
// ============================================================================

export function calculateRSI(closes, period = 14) {
  if (!closes || closes.length <= period) return 50;
  let gains = 0,
    losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  let avgGain = gains / period,
    avgLoss = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + (diff > 0 ? diff : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (diff < 0 ? -diff : 0)) / period;
  }
  if (avgLoss === 0) return 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

export function calculateEMA(closes, period) {
  if (!closes || closes.length < period) return null;
  const k = 2 / (period + 1);
  let ema = closes.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < closes.length; i++) ema = closes[i] * k + ema * (1 - k);
  return ema;
}

export function calculateATR(candles, period = 14) {
  if (!candles || candles.length < 2) return 0;
  const trList = [];
  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    trList.push(
      Math.max(cur.high - cur.low, Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close))
    );
  }
  const slice = trList.slice(-period);
  return slice.reduce((a, b) => a + b, 0) / slice.length;
}

// Aggregates 1-minute NSE chart rows [ts, o, h, l, c, v] into CLOSED 5-minute
// candles. A trailing partial chunk (still forming) is dropped.
export function resampleTo5mCandles(raw1mCandles) {
  if (!Array.isArray(raw1mCandles) || raw1mCandles.length < 5) return [];
  const candles5m = [];
  for (let i = 0; i + 5 <= raw1mCandles.length; i += 5) {
    const chunk = raw1mCandles.slice(i, i + 5);
    candles5m.push({
      open: chunk[0][1],
      high: Math.max(...chunk.map((c) => c[2])),
      low: Math.min(...chunk.map((c) => c[3])),
      close: chunk[chunk.length - 1][4],
      volume: chunk.reduce((sum, c) => sum + (c[5] || 0), 0),
    });
  }
  return candles5m;
}

// ============================================================================
// PURE RULES (shared with the backtest)
// ============================================================================

// side: +1 long, -1 short, 0 no trade
export function marketSide(niftyPChange, cfg = STRATEGY) {
  if (cfg.direction === "short") return -1;
  if (cfg.direction === "long") return 1;
  if (niftyPChange >= cfg.minNiftyMovePct) return 1;
  if (niftyPChange <= -cfg.minNiftyMovePct) return -1;
  return 0;
}

// inp: { symbol, ltp, pChange, vwap, totalTradedQty, candles5m }
export function stockFeatures(inp) {
  const closes = (inp.candles5m || []).map((c) => c.close);
  return {
    symbol: inp.symbol,
    ltp: inp.ltp,
    pChange: inp.pChange,
    vwap: inp.vwap,
    vwapDistPct: inp.vwap > 0 ? ((inp.ltp - inp.vwap) / inp.vwap) * 100 : 0,
    ema9: calculateEMA(closes, 9),
    ema20: calculateEMA(closes, 20),
    turnoverCr: ((inp.totalTradedQty || 0) * (inp.vwap || 0)) / 1e7,
  };
}

// Returns null when the stock qualifies, otherwise the rejection reason.
export function checkRules(f, side, cfg = STRATEGY) {
  const move = side * f.pChange; // % move in the trade direction
  if (!(f.ltp > 0) || !(f.vwap > 0)) return "no price/VWAP data";
  if (move < cfg.minMovePct) return "move too small";
  if (move > cfg.maxMovePct) return "move too extended";
  if (cfg.requireVwapSide && side * f.vwapDistPct <= 0)
    return side > 0 ? "below VWAP" : "above VWAP";
  if (cfg.requireEmaTrend) {
    if (f.ema9 == null || f.ema20 == null) return "not enough 5m candles";
    if (side * (f.ema9 - f.ema20) <= 0) return "5m EMA trend not aligned";
  }
  if (f.turnoverCr < cfg.minTurnoverCr) return "low turnover";
  return null;
}

// targetPct 0 = no target: hold until cfg.squareOff unless the stop is hit.
export function tradeLevels(entry, side, cfg = STRATEGY) {
  return {
    targetPrice:
      cfg.targetPct > 0 ? roundTick(entry * (1 + (side * cfg.targetPct) / 100)) : null,
    stopLossPrice: roundTick(entry * (1 - (side * cfg.slPct) / 100)),
    targetPct: cfg.targetPct,
    stopLossPct: cfg.slPct,
    riskReward:
      cfg.targetPct > 0
        ? `${cfg.slPct}% risk : ${cfg.targetPct}% reward`
        : `${cfg.slPct}% risk, no target (exit ${cfg.squareOff})`,
    squareOff: cfg.squareOff,
  };
}

// Rank: larger move in the trade direction first.
export const rankKey = (f, side) => side * f.pChange;

// ============================================================================
// LIVE EVALUATION
// ============================================================================

// Reads the NSE gainers/losers payload into [{ symbol, pChange, ltp, volume }]
function parseVariationList(payload, categoryKey = "FOSec") {
  const raw = payload?.[categoryKey]?.data || payload?.data || [];
  return (Array.isArray(raw) ? raw : [])
    .map((g) => ({
      symbol: g.symbol || g.symbolName || g.identifier,
      pChange: Number(g.pChange ?? g.perChange ?? g.net_price) || 0,
      ltp: Number(g.lastPrice ?? g.ltp) || 0,
      volume: Number(g.totalTradedVolume ?? g.volume ?? g.trade_quantity) || 0,
    }))
    .filter((g) => g.symbol);
}

async function liveFeatures(cand) {
  // 5m candles: Upstox intraday first, NSE 1m chart (resampled) as fallback
  const [upstox5m, quote] = await Promise.all([
    fetchIntraday5m(cand.symbol).catch(() => null),
    fetchGetQuoteData(cand.symbol).catch(() => null),
  ]);
  const chartData = upstox5m?.length
    ? null
    : await fetchChartData(cand.symbol).catch(() => null);
  if (!quote?.metaData) return null;
  const meta = quote.metaData;
  const tradeInfo = quote.tradeInfo || {};
  const rows = Array.isArray(chartData?.data) ? chartData.data : [];
  const liveClose = rows.length ? Number(rows[rows.length - 1][4]) : 0;
  return stockFeatures({
    symbol: cand.symbol,
    ltp: liveClose || Number(meta.lastPrice) || cand.ltp,
    pChange: Number(meta.pChange ?? cand.pChange) || 0,
    vwap: Number(meta.averagePrice) || 0,
    totalTradedQty: Number(tradeInfo.totalTradedVolume || cand.volume) || 0,
    candles5m: upstox5m?.length ? upstox5m : resampleTo5mCandles(rows),
  });
}

// scan: { gainers, losers } payloads from ONE scan (scans are independent).
// options.exclude: symbols not to pick again (only when EXCLUDE_EARLIER_PICKS)
export async function buildRecommendations(scan, { exclude = [] } = {}) {
  const cfg = STRATEGY;
  try {
    const indices = await fetchAllIndices().catch(() => []);
    const niftyRow = (indices || []).find(
      (i) => (i?.index || i?.indexSymbol || "").trim() === "NIFTY 50"
    );
    if (!niftyRow) return { topPicks: [], note: "NIFTY 50 data unavailable" };
    const niftyPChange = Number(niftyRow.percentChange ?? niftyRow.pChange) || 0;

    const side = marketSide(niftyPChange, cfg);
    const niftyText = `NIFTY ${niftyPChange >= 0 ? "+" : ""}${niftyPChange.toFixed(2)}%`;
    if (side === 0) {
      return {
        topPicks: [],
        niftyPChange,
        note: `${niftyText}: market flat (within ±${cfg.minNiftyMovePct}%), no trade`,
      };
    }

    // Candidates: F&O gainers on green days, F&O losers on red days,
    // ranked by the size of the move in the trade direction.
    const list = parseVariationList(side > 0 ? scan.gainers : scan.losers);
    const excluded = new Set(exclude);
    const ranked = list
      .filter((c) => !excluded.has(c.symbol))
      .filter((c) => side * c.pChange >= cfg.minMovePct && side * c.pChange <= cfg.maxMovePct)
      .sort((a, b) => side * b.pChange - side * a.pChange)
      .slice(0, cfg.maxCandidates);

    const feats = await mapLimit(ranked, 3, (c) => liveFeatures(c));
    const passing = feats
      .filter(Boolean)
      .filter((f) => checkRules(f, side, cfg) === null)
      .sort((a, b) => rankKey(b, side) - rankKey(a, side));

    const f = passing[0];
    if (!f) {
      return {
        topPicks: [],
        niftyPChange,
        note: `${niftyText}: no ${side > 0 ? "gainer" : "loser"} passed the rules`,
      };
    }

    const reasons = [
      `${side > 0 ? "Biggest F&O gainer" : "Biggest F&O loser"} in the ${cfg.minMovePct}-${cfg.maxMovePct}% band: ${f.pChange >= 0 ? "+" : ""}${f.pChange.toFixed(2)}% today`,
      cfg.direction === "with-nifty"
        ? `${niftyText}: trading with the market`
        : `${niftyText} (no market filter)`,
      `${side > 0 ? "Above" : "Below"} VWAP (₹${f.vwap.toFixed(1)}) by ${Math.abs(f.vwapDistPct).toFixed(2)}%`,
      cfg.targetPct > 0
        ? `Target ${cfg.targetPct}%, stop ${cfg.slPct}%`
        : `No target: hold until ${cfg.squareOff}, stop ${cfg.slPct}%`,
    ];
    if (cfg.requireEmaTrend)
      reasons.splice(3, 0, `5m trend aligned (EMA9 ${side > 0 ? ">" : "<"} EMA20)`);

    return {
      niftyPChange,
      topPicks: [
        {
          symbol: f.symbol,
          side: side > 0 ? "buy" : "sell",
          signal: side > 0 ? "BUY" : "SELL (SHORT)",
          currentChange: f.pChange,
          reasons,
          entry: f.ltp,
          trade: tradeLevels(f.ltp, side, cfg),
          raw: { ltp: f.ltp, vwap: f.vwap, turnoverCr: Number(f.turnoverCr.toFixed(1)) },
        },
      ],
    };
  } catch (err) {
    console.error("Failed to build NSE recommendations:", err.message);
    return { topPicks: [], note: `Error: ${err.message}` };
  }
}
