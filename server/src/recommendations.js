// src/recommendations.js
// Local, rules-based NSE momentum engine (no external AI).
import { fetchChartData, fetchGetQuoteData, fetchAllIndices } from "./nse.js";

// ============================================================================
// SMALL HELPERS
// ============================================================================

const clamp = (v, min, max) => Math.min(Math.max(v, min), max);
const roundTick = (v, tick = 0.05) =>
  Number((Math.round(v / tick) * tick).toFixed(2));

// Run async work with limited concurrency so we don't hammer NSE
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (next < items.length) {
        const idx = next++;
        results[idx] = await fn(items[idx]);
      }
    }
  );
  await Promise.all(workers);
  return results;
}

// ============================================================================
// TECHNICAL INDICATORS
// ============================================================================

function calculateRSI(closes, period = 14) {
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

function calculateEMA(closes, period) {
  if (!closes || closes.length < period) return null;
  const k = 2 / (period + 1);
  let ema = closes.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < closes.length; i++) {
    ema = closes[i] * k + ema * (1 - k);
  }
  return ema;
}

function calculateATR(candles, period = 14) {
  if (!candles || candles.length < 2) return 0;
  const trList = [];
  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    trList.push(
      Math.max(
        cur.high - cur.low,
        Math.abs(cur.high - prev.close),
        Math.abs(cur.low - prev.close)
      )
    );
  }
  const slice = trList.slice(-period);
  return slice.reduce((a, b) => a + b, 0) / slice.length;
}

// Aggregates 1-minute NSE chart rows [ts, o, h, l, c, v] into CLOSED 5-minute
// candles. A trailing partial chunk (still forming) is dropped.
function resampleTo5mCandles(raw1mCandles) {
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

// Opening-range / exhaustion guard for mid-morning entries
function validateIntradayStructure(candles5m, vwap, ltp) {
  if (!candles5m || candles5m.length < 6) {
    return { passed: true, isOrbBreakout: false };
  }

  // 09:15 - 09:45 (first 6 five-minute bars) = opening range
  const openingRangeHigh = Math.max(...candles5m.slice(0, 6).map((c) => c.high));

  const lastClosed = candles5m[candles5m.length - 1];
  const candleRange = lastClosed.high - lastClosed.low;

  // Shooting-star style rejection near the high
  if (candleRange > 0) {
    const upperWick =
      lastClosed.high - Math.max(lastClosed.open, lastClosed.close);
    if (
      upperWick / candleRange > 0.4 &&
      lastClosed.close < lastClosed.high - candleRange * 0.4
    ) {
      return { passed: false, reason: "Upper-wick rejection" };
    }
  }

  // Overextended from VWAP
  const vwapDistPct = vwap > 0 ? ((ltp - vwap) / vwap) * 100 : 0;
  if (vwapDistPct > 1.8) {
    return { passed: false, reason: "Overextended from VWAP (>1.8%)" };
  }

  const isOrbBreakout = ltp >= openingRangeHigh * 0.998;
  return { passed: true, isOrbBreakout, openingRangeHigh };
}

// ============================================================================
// SCAN-HISTORY FACTORS (pure functions, no network)
// ============================================================================

function streaks(scansData, symbol) {
  let current = 0;
  for (let i = scansData.length - 1; i >= 0; i--) {
    if (scansData[i].symbols.includes(symbol)) current++;
    else break;
  }
  let max = 0,
    temp = 0;
  for (const s of scansData) {
    if (s.symbols.includes(symbol)) {
      temp++;
      if (temp > max) max = temp;
    } else temp = 0;
  }
  return { current, max };
}

function rankScore(rankHistory) {
  if (rankHistory.length < 2) return 50;
  let up = 0;
  for (let i = 1; i < rankHistory.length; i++) {
    if (rankHistory[i] < rankHistory[i - 1]) up++;
  }
  const consistency = up / (rankHistory.length - 1);
  const delta = rankHistory[0] - rankHistory[rankHistory.length - 1];
  return clamp(50 + consistency * 30 + delta * 5, 0, 100);
}

// NSE gainers report CUMULATIVE day volume, so compare the volume traded
// BETWEEN scans (increments), not the raw totals.
function volumeAccelerationScore(volumes) {
  if (volumes.length < 3) return 50;
  const increments = [];
  for (let i = 1; i < volumes.length; i++) {
    increments.push(Math.max(volumes[i] - volumes[i - 1], 0));
  }
  const latest = increments[increments.length - 1];
  const prior = increments.slice(0, -1);
  const avgPrior = prior.reduce((a, b) => a + b, 0) / prior.length;
  if (avgPrior <= 0) return 50;
  const ratio = latest / avgPrior;
  return clamp((ratio - 1) * 40 + 50, 0, 100);
}

// ============================================================================
// CANDIDATE EVALUATION
// ============================================================================

async function evaluateCandidate(candidate, scansData, totalScans, indexMap) {
  const { symbol } = candidate;

  try {
    // ---- Persistence / ranking from our own scan history -------------------
    const { current: currentStreak, max: maxStreak } = streaks(
      scansData,
      symbol
    );

    // Momentum must still be live: once we have 2+ scans, the stock must be in
    // the most recent gainers list.
    if (totalScans >= 2 && currentStreak === 0) return null;

    const appearances = scansData.filter((s) =>
      s.symbols.includes(symbol)
    ).length;
    const appearanceScore = (appearances / Math.max(totalScans, 1)) * 100;
    const persistenceScore = Math.min(
      (currentStreak / 3) * 60 + (maxStreak / Math.max(totalScans, 1)) * 40,
      100
    );

    const rankHistory = scansData
      .map((s) => s.symbols.indexOf(symbol) + 1)
      .filter((r) => r !== 0);
    const rankImprovementScore = rankScore(rankHistory);

    const withSymbol = scansData.filter((s) => s.symbols.includes(symbol));
    const changeTrend = withSymbol
      .map((s) => s.pChangeMap.get(symbol))
      .filter((p) => p !== undefined);

    let priceVelocityScore = 50;
    if (changeTrend.length >= 2) {
      const delta =
        changeTrend[changeTrend.length - 1] -
        changeTrend[changeTrend.length - 2];
      priceVelocityScore = clamp(50 + delta * 20, 0, 100);
    }

    const volumes = scansData
      .map((s) => s.volumeMap.get(symbol))
      .filter((v) => v !== undefined && v > 0);
    const volumeScore = volumeAccelerationScore(volumes);

    // ---- Live data from NSE -------------------------------------------------
    const [chartData, quotePayload] = await Promise.all([
      fetchChartData(symbol).catch(() => null),
      fetchGetQuoteData(symbol).catch(() => null),
    ]);

    // No fabricated defaults: without a real quote we can't judge VWAP/delivery.
    if (!quotePayload?.metaData) return null;

    const meta = quotePayload.metaData;
    const tradeInfo = quotePayload.tradeInfo || {};
    const secInfo = quotePayload.secInfo || {};

    const vwap = Number(meta.averagePrice) || 0;
    const dayHigh = Number(meta.dayHigh) || 0;
    const dayLow = Number(meta.dayLow) || 0;
    const stockPChange = Number(meta.pChange ?? candidate.latestPChange) || 0;
    const delPct = parseFloat(tradeInfo.deliveryToTradedQuantity || 0);
    const totalTradedQty =
      Number(tradeInfo.totalTradedVolume || candidate.volume) || 0;

    // Prefer the live 1-minute close, then the scan price, then the quote.
    const rows = Array.isArray(chartData?.data) ? chartData.data : [];
    const liveClose = rows.length ? Number(rows[rows.length - 1][4]) : 0;
    const lastPrice =
      liveClose || candidate.lastPrice || Number(meta.closePrice) || 0;

    if (lastPrice <= 0 || vwap <= 0) return null;

    // ---- Hard filters --------------------------------------------------------
    if (lastPrice <= vwap) return null; // below VWAP
    if (delPct > 0 && delPct < 22) return null; // weak institutional delivery
    if (stockPChange > 7) return null; // already chasing a big move

    // ---- VWAP / range position ---------------------------------------------
    const vwapDistancePct = ((lastPrice - vwap) / vwap) * 100;
    let vwapScore = 30;
    if (vwapDistancePct >= 0.15 && vwapDistancePct <= 1.1) vwapScore = 100;
    else if (vwapDistancePct > 1.1 && vwapDistancePct <= 1.6) vwapScore = 75;

    let nearHighScore = 50;
    if (dayHigh > dayLow && dayHigh > 0) {
      const pos = (lastPrice - dayLow) / (dayHigh - dayLow);
      nearHighScore = pos >= 0.75 && pos <= 0.96 ? 95 : 60;
    }

    // ---- Relative strength --------------------------------------------------
    const niftyPChange = indexMap.get("NIFTY 50") || 0;
    const sectorName = (secInfo.pdSectorInd || "").trim();
    const sectorPChange = indexMap.get(sectorName) ?? niftyPChange;

    const rsNiftyDelta = stockPChange - niftyPChange;
    const rsSectorDelta = stockPChange - sectorPChange;
    const rsScore = (d) => clamp(d >= 0 ? 50 + d * 20 : 50 + d * 30, 0, 100);
    const rsNiftyScore = rsScore(rsNiftyDelta);
    const rsSectorScore = rsScore(rsSectorDelta);

    // ---- 5m technicals ------------------------------------------------------
    let technicalScore = 50;
    let rsiValue = 50;
    let isEmaBullish = false;
    let isOrbBreakout = false;
    let atrPct = 0;

    const candles5m = resampleTo5mCandles(rows);
    if (candles5m.length >= 3) {
      const closes5m = candles5m.map((c) => c.close);

      const structure = validateIntradayStructure(candles5m, vwap, lastPrice);
      if (!structure.passed) return null;
      isOrbBreakout = structure.isOrbBreakout;

      rsiValue = Math.round(calculateRSI(closes5m));
      let rsiPart = 30;
      if (rsiValue >= 52 && rsiValue <= 68) rsiPart = 100;
      else if (rsiValue > 68 && rsiValue <= 74) rsiPart = 55;

      const ema9 = calculateEMA(closes5m, 9);
      const ema20 = calculateEMA(closes5m, 20);
      const latestClose = closes5m[closes5m.length - 1];

      let emaPart = 50; // neutral when not enough bars yet
      if (ema9 && ema20) {
        if (latestClose >= ema9 && ema9 > ema20) {
          emaPart = 100;
          isEmaBullish = true;
        } else if (latestClose >= ema20) emaPart = 65;
        else emaPart = 20;
      }

      technicalScore = (rsiPart + emaPart) / 2;
      if (isOrbBreakout) technicalScore = Math.min(technicalScore + 10, 100);

      atrPct = (calculateATR(candles5m, 14) / lastPrice) * 100;
    }

    // ---- Final score ---------------------------------------------------------
    const baseScore =
      appearanceScore * 0.1 +
      persistenceScore * 0.05 +
      rankImprovementScore * 0.05 +
      priceVelocityScore * 0.1 +
      volumeScore * 0.15 +
      vwapScore * 0.15 +
      nearHighScore * 0.05 +
      rsNiftyScore * 0.15 +
      rsSectorScore * 0.1 +
      technicalScore * 0.1;

    const liquidityPenalty =
      totalTradedQty > 0 && totalTradedQty < 250000 ? 0.85 : 1.0;
    const finalScore = Math.round(baseScore * liquidityPenalty);

    // Be pickier when the broad market is weak
    const minScore = niftyPChange < -0.75 ? 65 : 60;
    if (finalScore < minScore) return null;

    // ---- Reasons (most informative first) -----------------------------------
    const reasons = [];
    if (currentStreak >= 2)
      reasons.push(`In top gainers for ${currentStreak} scans in a row`);
    if (isOrbBreakout)
      reasons.push("Holding above Opening Range (09:15-09:45)");
    if (volumeScore >= 70) reasons.push("Volume accelerating between scans");
    if (vwapDistancePct >= 0.15 && vwapDistancePct <= 1.2)
      reasons.push(`Consolidating above VWAP (₹${vwap.toFixed(1)})`);
    if (isEmaBullish) reasons.push("5m trend aligned (Price ≥ EMA9 > EMA20)");
    if (rsiValue >= 52 && rsiValue <= 68)
      reasons.push(`Healthy continuation RSI (${rsiValue})`);
    if (rankImprovementScore >= 70) reasons.push("Rank improving across scans");
    if (rsNiftyDelta > 1.0)
      reasons.push(`Outperforming NIFTY by +${rsNiftyDelta.toFixed(1)}%`);
    if (rsSectorDelta > 1.0 && sectorName)
      reasons.push(`Outperforming sector by +${rsSectorDelta.toFixed(1)}%`);

    // ---- Trade levels: volatility-adjusted, always 1:2 risk-reward ----------
    const stopLossPct = atrPct > 0 ? clamp(atrPct * 1.2, 0.4, 0.8) : 0.5;
    const roundedSl = Number(stopLossPct.toFixed(2));
    const targetPct = Number((roundedSl * 2).toFixed(2));

    return {
      symbol,
      signal: finalScore >= 72 ? "STRONG BUY" : "BUY",
      side: "buy",
      confidence: `${finalScore}%`,
      currentRank:
        rankHistory.length > 0 ? rankHistory[rankHistory.length - 1] : 1,
      currentChange: stockPChange,
      rankTrend: rankHistory.length > 0 ? rankHistory : [1],
      changeTrend: changeTrend.length > 0 ? changeTrend : [stockPChange],
      reasons: reasons.slice(0, 4),
      entry: lastPrice,
      trade: {
        targetPrice: roundTick(lastPrice * (1 + targetPct / 100)),
        targetPct,
        stopLossPrice: roundTick(lastPrice * (1 - roundedSl / 100)),
        stopLossPct: roundedSl,
        riskReward: "1:2",
      },
      raw: { ltp: lastPrice, vwap, dayHigh, deliveryPct: delPct },
      score: finalScore,
      rsiValue,
    };
  } catch (err) {
    console.error(`Error calculating factors for ${symbol}:`, err.message);
    return null;
  }
}

// ============================================================================
// SCAN PARSING + ENTRY POINT
// ============================================================================

function extractCategoryScans(scans, categoryKey) {
  const symbolMap = new Map();

  const scansData = scans.map((scan) => {
    const gainerObj = scan?.gainers || {};
    const rawList = gainerObj[categoryKey]?.data || gainerObj.data || [];
    const gainersList = Array.isArray(rawList) ? rawList : [];

    const symbols = [];
    const volumeMap = new Map();
    const pChangeMap = new Map();

    gainersList.forEach((g) => {
      const sym = g.symbol || g.symbolName || g.identifier;
      if (!sym) return;

      symbols.push(sym);
      const vol = g.totalTradedVolume || g.volume || g.trade_quantity || 0;
      const pChange = g.pChange || g.perChange || g.net_price || 0;
      const ltp = g.lastPrice || g.ltp || 0;

      volumeMap.set(sym, vol);
      pChangeMap.set(sym, pChange);

      const existing = symbolMap.get(sym);
      if (!existing) {
        symbolMap.set(sym, {
          symbol: sym,
          appearances: 1,
          latestPChange: pChange,
          lastPrice: ltp,
          volume: vol,
        });
      } else {
        existing.appearances += 1;
        existing.latestPChange = pChange;
        if (ltp > 0) existing.lastPrice = ltp;
        if (vol > 0) existing.volume = vol;
      }
    });

    return { time: scan.time, symbols, volumeMap, pChangeMap };
  });

  return { candidates: Array.from(symbolMap.values()), scansData };
}

export async function buildRecommendations(scans = []) {
  if (!Array.isArray(scans) || scans.length === 0) {
    return { topPicks: [] };
  }

  try {
    const totalScans = scans.length;

    const indicesList = await fetchAllIndices().catch(() => []);
    const indexMap = new Map();
    if (Array.isArray(indicesList)) {
      indicesList.forEach((idx) => {
        const key = (idx?.key || idx?.index || "").trim();
        if (key) indexMap.set(key, Number(idx.pChange) || 0);
      });
    }

    const foData = extractCategoryScans(scans, "FOSec");
    const shortlist = foData.candidates
      .sort(
        (a, b) =>
          b.appearances - a.appearances || b.latestPChange - a.latestPChange
      )
      .slice(0, 12);

    const evaluated = (
      await mapLimit(shortlist, 3, (cand) =>
        evaluateCandidate(cand, foData.scansData, totalScans, indexMap)
      )
    )
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);

    return { topPicks: evaluated.slice(0, 3) };
  } catch (err) {
    console.error("Failed to build NSE recommendations:", err.message);
    return { topPicks: [] };
  }
}
