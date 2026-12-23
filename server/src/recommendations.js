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
} from "./nse.js";
import { STRATEGY } from "./strategyConfig.js";
import { freshBars, toFiveMinute } from "./candles.js";
import { getTodaysBrief } from "./brief.js";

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

// News factors (tested in backtest/news_test.js, Dec 2022 - Nov 2026):
// results-driven losers carry the edge, ex-date drops are mechanical.
// events: { results: Set (results/board meeting today or last session),
//           exDate: Set (ex-date today) } from the morning brief.
export function newsEvents(brief) {
  if (!brief || !brief.meetings) return null;
  const days = new Set([brief.date, brief.lastSession]);
  return {
    results: new Set((brief.meetings || []).filter((m) => m.results && days.has(m.date)).map((m) => m.symbol)),
    exDate: new Set((brief.actions || []).filter((a) => a.exDate === brief.date).map((a) => a.symbol)),
  };
}

// Reorders ranked candidates: drop ex-date-today stocks, then put
// results-driven ones first (keeping the biggest-move order inside each group).
export function orderWithNews(ranked, events, cfg = STRATEGY) {
  if (!events || !cfg.news) return { ordered: ranked, skipped: [] };
  const skipped = cfg.news.skipExDateToday ? ranked.filter((c) => events.exDate.has(c.symbol)).map((c) => c.symbol) : [];
  const pool = ranked.filter((c) => !skipped.includes(c.symbol));
  if (cfg.news.resultsOnly) return { ordered: pool.filter((c) => events.results.has(c.symbol)), skipped };
  if (!cfg.news.preferResults) return { ordered: pool, skipped };
  return {
    ordered: [...pool.filter((c) => events.results.has(c.symbol)), ...pool.filter((c) => !events.results.has(c.symbol))],
    skipped,
  };
}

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

// Price, % change and VWAP are taken from the 5-minute candles up to the scan
// time, exactly as the backtests do: entry = close of the candle that ends at
// the scan time. NSE's quote is a snapshot that can lag; on 2026-12-16 it gave
// MAHABANK 96.55 while the 09:30 price was 96.20, so the limit never filled.
// NSE's quote is still used for the previous close and as a fallback.
// `one`: the stock's complete 1-minute candles up to the scan time (candles.js).
async function liveFeatures(cand, one) {
  const bars = toFiveMinute(one || []);
  const quote = await fetchGetQuoteData(cand.symbol).catch(() => null);
  const meta = quote?.metaData || {};
  const prevClose = Number(meta.previousClose) || (cand.ltp && cand.pChange != null ? cand.ltp / (1 + cand.pChange / 100) : 0);
  if (bars.length && prevClose > 0) {
    const ltp = bars.at(-1).c;
    let pv = 0, vol = 0;
    for (const b of bars) { pv += ((b.h + b.l + b.c) / 3) * b.v; vol += b.v; }
    const feat = stockFeatures({
      symbol: cand.symbol, ltp, pChange: ((ltp - prevClose) / prevClose) * 100,
      vwap: vol ? pv / vol : ltp, totalTradedQty: vol,
      candles5m: bars.map((b) => ({ open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v })),
    });
    feat.recent10mCr = one.slice(-10).reduce((a, b) => a + b.v * b.c, 0) / 1e7;
    const end = one.at(-1).t + 1;
    feat.priceFrom = `1m candles to ${String(Math.floor(end / 60)).padStart(2, "0")}:${String(end % 60).padStart(2, "0")}`;
    return feat;
  }
  // fallback: NSE quote (older behaviour)
  if (!quote?.metaData) return null;
  const tradeInfo = quote.tradeInfo || {};
  const feat = stockFeatures({
    symbol: cand.symbol,
    ltp: Number(meta.lastPrice) || cand.ltp,
    pChange: Number(meta.pChange ?? cand.pChange) || 0,
    vwap: Number(meta.averagePrice) || 0,
    totalTradedQty: Number(tradeInfo.totalTradedVolume || cand.volume) || 0,
    candles5m: [],
  });
  feat.recent10mCr = null;
  feat.priceFrom = "NSE quote";
  return feat;
}

// scan: { gainers, losers } payloads from ONE scan (scans are independent).
// options.exclude: symbols not to pick again (only when EXCLUDE_EARLIER_PICKS)
// cfg: the rules for this scan slot (SLOT_STRATEGIES in strategyConfig.js)
// news: brief-shaped event lists from scanNews(), taken at scan time; when
// not given, the saved morning brief is used.
// features: Map symbol -> features already computed (Upstox backup scan);
// then no NSE quote / index calls are made.
// noTrade: set when the 09:28 preview already ruled today out (its
// lowTraded): the tested rule decides at 09:28, so 09:30 gives no pick either.
export async function buildRecommendations(scan, { exclude = [], cfg = STRATEGY, news, features = null, scanTime = null, noTrade = null } = {}) {
  try {
    let niftyPChange = null;
    if (!features) {
      const indices = await fetchAllIndices().catch(() => []);
      const niftyRow = (indices || []).find((i) => (i?.index || i?.indexSymbol || "").trim() === "NIFTY 50");
      if (niftyRow) niftyPChange = Number(niftyRow.percentChange ?? niftyRow.pChange) || 0;
    }
    // NIFTY only matters for the "with-nifty" direction; the live short
    // rules do not use it, so a missing index no longer blocks the pick.
    if (niftyPChange == null && cfg.direction === "with-nifty") return { topPicks: [], note: "NIFTY 50 data unavailable" };

    const side = marketSide(niftyPChange ?? 0, cfg);
    const niftyText = niftyPChange == null ? "NIFTY n/a" : `NIFTY ${niftyPChange >= 0 ? "+" : ""}${niftyPChange.toFixed(2)}%`;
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
    const inBand = list
      .filter((c) => !excluded.has(c.symbol))
      .filter((c) => side * c.pChange >= cfg.minMovePct && side * c.pChange <= cfg.maxMovePct)
      .sort((a, b) => side * b.pChange - side * a.pChange);

    // News factors from the morning brief: results-driven movers first,
    // ex-date-today stocks dropped. Then check candidates in that order.
    const newsSrc = news !== undefined ? news : await getTodaysBrief().catch(() => null);
    const events = cfg.news ? newsEvents(newsSrc) : null;
    const { ordered, skipped } = orderWithNews(inBand, events, cfg);
    const ranked = ordered.slice(0, cfg.maxCandidates);

    let feats;
    if (features) feats = ranked.map((c) => features.get(c.symbol) || null);
    else {
      const today = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
      const uptoMin = scanTime ? Number(scanTime.slice(0, 2)) * 60 + Number(scanTime.slice(3, 5)) : null;
      const one = uptoMin ? (await freshBars(ranked.map((c) => c.symbol), today, uptoMin)).bars : new Map();
      feats = await mapLimit(ranked, 3, (c) => liveFeatures(c, one.get(c.symbol)));
    }
    const order = new Map(ranked.map((c, i) => [c.symbol, i]));
    const passing = feats
      .filter(Boolean)
      .filter((f) => checkRules(f, side, cfg) === null)
      .sort((a, b) => order.get(a.symbol) - order.get(b.symbol));

    const f = passing[0];
    if (!f) {
      return {
        topPicks: [],
        niftyPChange,
        note: cfg.news?.resultsOnly
          ? events
            ? `No results-driven F&O ${side > 0 ? "gainer" : "loser"} qualified (this slot only trades stocks with results today or last session)`
            : "Morning brief unavailable: this results-only slot cannot pick"
          : `${niftyText}: no ${side > 0 ? "gainer" : "loser"} passed the rules`,
      };
    }

    // Too little money traded in the chosen stock: no trade today
    const low = noTrade || (f.turnoverCr < (cfg.minPickTurnoverCr || 0)
      ? { symbol: f.symbol, changePct: Number(f.pChange.toFixed(2)), crore: Number(f.turnoverCr.toFixed(1)), min: cfg.minPickTurnoverCr } : null);
    if (low) {
      return {
        topPicks: [], niftyPChange, lowTraded: low,
        note: `No trade today: ${low.symbol} (${low.changePct}%) had only ₹${low.crore} Cr traded, under the ₹${low.min} Cr minimum`,
      };
    }

    // cfg.picks: how many of the passing stocks to give (in rank order)
    const buildPick = (f, rank) => {
      const resultsDriven = !!events?.results.has(f.symbol);
      const reasons = [
        events
          ? resultsDriven
            ? cfg.news?.resultsOnly
              ? "Results-driven drop below VWAP: results/board meeting today or last session (this slot trades only these)"
              : "Results-driven drop: results/board meeting today or last session (the strongest case in 4-year tests)"
            : "No results-driven loser today: normal pick (weaker case in tests)"
          : "Morning brief unavailable: news factors not applied",
        `${rank === 1 ? (side > 0 ? "Biggest F&O gainer" : "Biggest F&O loser") : `${side > 0 ? "Gainer" : "Loser"} #${rank}`} in the ${cfg.minMovePct}-${cfg.maxMovePct}% band${resultsDriven ? " among results stocks" : ""}: ${f.pChange >= 0 ? "+" : ""}${f.pChange.toFixed(2)}% today`,
        cfg.direction === "with-nifty"
          ? `${niftyText}: trading with the market`
          : `${niftyText} (no market filter)`,
        `${side > 0 ? "Above" : "Below"} VWAP (₹${f.vwap.toFixed(1)}) by ${Math.abs(f.vwapDistPct).toFixed(2)}%`,
        cfg.targetPct > 0
          ? `Target ${cfg.targetPct}%, stop ${cfg.slPct}%`
          : `No target: hold until ${cfg.squareOff}, stop ${cfg.slPct}%`,
      ];
      if (rank === 2)
        reasons.splice(1, 0, "Second pick: in 4-year tests the 2nd results-driven loser did about as well as the 1st (+0.11% vs +0.125% per trade)");
      if (cfg.requireEmaTrend)
        reasons.splice(3, 0, `5m trend aligned (EMA9 ${side > 0 ? ">" : "<"} EMA20)`);
      if (skipped.length) reasons.push(`Skipped (ex-date today): ${skipped.join(", ")}`);
      return {
        symbol: f.symbol,
        rank,
        side: side > 0 ? "buy" : "sell",
        // "results" = results-driven pick, "normal" = no results stock today,
        // null = brief unavailable (news factors not applied)
        newsBasis: events ? (resultsDriven ? "results" : "normal") : null,
        signal: side > 0 ? "BUY" : "SELL (SHORT)",
        currentChange: f.pChange,
        reasons,
        entry: f.ltp,
        trade: {
          ...tradeLevels(f.ltp, side, cfg),
          // backtest/entry_window_test.js: a limit order at the pick price (or
          // better), valid 10 minutes, kept the 4-year result (09:30 +65.8% vs
          // +66.3%, 13:00 +33.8% vs +35.2%, ~99% of days filled). Entering
          // 0.1% worse, or at market 5-10 min later, lost much of the edge.
          entryLimit: roundTick(f.ltp), // reference price for the entry rule
          entryRule: cfg.entry?.rule || "limit",
          checkFromMins: cfg.entry?.checkFromMins ?? 0,
          checkByMins: cfg.entry?.checkByMins ?? 10,
        },
        raw: {
          ltp: f.ltp, vwap: f.vwap, turnoverCr: Number(f.turnoverCr.toFixed(1)), priceFrom: f.priceFrom || (features ? "Upstox 5m candle" : null),
          recent10mCr: f.recent10mCr != null ? Number(f.recent10mCr.toFixed(2)) : null,
        },
      };
    };

    return {
      niftyPChange,
      topPicks: passing.slice(0, cfg.picks || 1).map((p, i) => buildPick(p, i + 1)),
    };
  } catch (err) {
    console.error("Failed to build NSE recommendations:", err.message);
    return { topPicks: [], note: `Error: ${err.message}` };
  }
}
