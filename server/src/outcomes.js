// src/outcomes.js
// Live track record: after the close, replays each slot pick on that day's
// 5-minute candles with exactly the card's instructions, the same way the
// backtest does:
//   - limit order at the pick price, valid entryValidMins after the pick
//     (short: fills if a bar trades at or above it; long: at or below)
//   - stop-loss at the card's stop (a bar touching it = stopped at the stop)
//   - otherwise exit at the close of the last bar before the square-off
//   - costs ~0.1% per trade (COST_PCT), the backtest's assumption
// The result is saved on the pick (pick.outcome) so History can compare the
// live record with the backtest.

import { fetch5mForDate, fetch1mForDate } from "./nse.js";
import { getDoc, setDoc, listKeys } from "./db.js";
import { PICK_TIMES } from "./strategyConfig.js";

export const COST_PCT = 0.1;
// Backtest averages per trade (Dec 2022 - Nov 2026), for comparison
export const BACKTEST = {
  // 09:30, entry rule "market at +3 min if still at/below the pick price",
  // stop 1%, exit 15:15 (backtest/entry_232_test.js): 24.9% over 475 trades
  "09:30": { avgNetPct: 0.052, pf: null, fillRate: 0.57 },
};

const toMin = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
const hhmm = (t) => `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
const istNow = () => new Date(Date.now() + 19800000);
const istToday = () => istNow().toISOString().slice(0, 10);
const istMinutes = () => { const d = istNow(); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
const round2 = (v) => Math.round(v * 100) / 100;

// bars: [{ t (minutes since midnight IST), o, h, l, c }] for the pick's day.
// Returns null when the candles do not yet cover the trade (still running).
export function replayPick(bars, pick) {
  const side = pick.side === "sell" ? -1 : 1;
  const start = toMin(pick.pickTime);
  const sq = toMin(pick.trade?.squareOff || "15:15");
  const validEnd = start + (pick.trade?.entryValidMins ?? 10);
  const limit = Number(pick.trade?.entryLimit ?? pick.entry);
  const stop = Number(pick.trade?.stopLossPrice);
  if (!(limit > 0) || !(stop > 0)) return { status: "no data", note: "pick has no entry/stop" };

  const fut = bars.filter((b) => b.t >= start && b.t < sq);
  if (!fut.length || fut.at(-1).t + 5 < sq) return null; // day not finished yet

  let fi = -1;
  for (let i = 0; i < fut.length && fut[i].t < validEnd; i++) {
    if (side < 0 ? fut[i].h >= limit : fut[i].l <= limit) { fi = i; break; }
  }
  if (fi < 0) return { status: "not filled", note: `price did not reach ${limit} by ${hhmm(validEnd)}` };

  let exit = fut.at(-1).c, exitTime = hhmm(sq), status = "closed";
  for (let i = fi; i < fut.length; i++) {
    if (side < 0 ? fut[i].h >= stop : fut[i].l <= stop) { exit = stop; exitTime = hhmm(fut[i].t); status = "stopped"; break; }
  }
  const pct = (side * (exit - limit) / limit) * 100;
  return {
    status, fillTime: hhmm(fut[fi].t), fillPrice: limit,
    exitTime, exitPrice: round2(exit),
    pct: round2(pct), netPct: round2(pct - COST_PCT),
  };
}

// The current 09:30 entry rule on 1-MINUTE candles: at pick time + checkBy
// minutes, sell at market (that minute's open) only if the price is at or
// below the pick price; otherwise the day is skipped. Stop % above the fill,
// exit 15:15. Returns null while the day is not finished.
export function replayMarketIfBelow(bars, pick) {
  const made = toMin(pick.scannedAt || pick.pickTime);
  const at = made + (pick.trade?.checkByMins ?? 3);
  const ref = Number(pick.trade?.entryLimit ?? pick.entry);
  const sl = Number(pick.trade?.stopLossPct ?? 1);
  const sq = toMin(pick.trade?.squareOff || "15:15");
  const i0 = bars.findIndex((b) => b.t >= at);
  if (i0 < 0 || !bars.some((b) => b.t >= sq - 1)) return null;
  const px = bars[i0].o;
  if (px > ref) return { status: "skipped", note: `at ${hhmm(at)} the price ${px} was above ${ref} (bounced): rule says skip` };
  const stop = px * (1 + sl / 100);
  let exit = null, exitTime = hhmm(sq), status = "closed";
  for (let i = i0; i < bars.length && bars[i].t < sq; i++) {
    if (bars[i].h >= stop) { exit = stop; exitTime = hhmm(bars[i].t); status = "stopped"; break; }
    exit = bars[i].c;
  }
  const pct = ((px - exit) / px) * 100;
  return { status, fillTime: hhmm(at), fillPrice: px, exitTime, exitPrice: round2(exit), pct: round2(pct), netPct: round2(pct - COST_PCT), rule: "market-if-at-or-below" };
}

const slotPicksOf = (day) =>
  (day.scans || []).filter((s) => PICK_TIMES.includes(s.time))
    .flatMap((s) => (s.recommendations?.topPicks || []).map((p) => { p.pickTime ||= s.time; return p; }));

// Evaluates slot picks without an outcome on recent days. A day is evaluated
// only after the square-off (today after 15:20 IST, earlier days any time).
export async function evaluateOutcomes({ days = 10, force = false } = {}) {
  const today = istToday();
  const keys = await listKeys("day:", days);
  const done = [];
  for (const key of keys) {
    const day = await getDoc(key);
    if (!day?.date) continue;
    if (day.date === today && istMinutes() < toMin("15:20")) continue;
    const picks = slotPicksOf(day).filter((p) => force || !p.outcome || p.outcome.status === "error");
    if (!picks.length) continue;
    let changed = false;
    for (const p of picks) {
      let outcome;
      try {
        outcome = p.trade?.entryRule === "market-if-at-or-below"
          ? replayMarketIfBelow(await fetch1mForDate(p.symbol, day.date), p)
          : replayPick(await fetch5mForDate(p.symbol, day.date), p);
        if (!outcome) continue; // candles incomplete: try again later
      } catch (e) {
        outcome = { status: "error", note: e.message.slice(0, 120) };
      }
      outcome.evaluatedAt = new Date().toISOString();
      // the same pick is stored in the scan and in the day's dashboard list
      for (const list of [day.recommendations?.topPicks || [], ...(day.scans || []).map((s) => s.recommendations?.topPicks || [])]) {
        for (const q of list) if (q.symbol === p.symbol && q.pickTime === p.pickTime) q.outcome = outcome;
      }
      changed = true;
      done.push(`${day.date} ${p.pickTime} ${p.symbol}: ${outcome.status}${outcome.netPct != null ? ` ${outcome.netPct}%` : ""}`);
    }
    if (changed) await setDoc(key, day);
  }
  return done;
}

// Live record per slot, for the History tab
export async function liveRecord({ days = 250 } = {}) {
  const keys = await listKeys("day:", days);
  const trades = [];
  for (const key of keys) {
    const day = await getDoc(key);
    for (const p of day ? slotPicksOf(day) : []) {
      if (p.outcome) trades.push({ date: day.date, slot: (p.rank || 1) > 1 ? `${p.pickTime} #${p.rank}` : p.pickTime, symbol: p.symbol, newsBasis: p.newsBasis ?? null, ...p.outcome });
    }
  }
  const slots = {};
  for (const slot of PICK_TIMES) {
    const t = trades.filter((x) => x.slot === slot && ["closed", "stopped", "not filled", "skipped"].includes(x.status));
    const filled = t.filter((x) => x.status === "closed" || x.status === "stopped");
    const net = filled.map((x) => x.netPct);
    const gains = net.filter((x) => x > 0).reduce((a, b) => a + b, 0), losses = -net.filter((x) => x < 0).reduce((a, b) => a + b, 0);
    slots[slot] = {
      picks: t.length, filled: filled.length, notFilled: t.length - filled.length,
      wins: net.filter((x) => x > 0).length, stopped: filled.filter((x) => x.status === "stopped").length,
      totalNetPct: round2(net.reduce((a, b) => a + b, 0)),
      avgNetPct: filled.length ? Math.round((net.reduce((a, b) => a + b, 0) / filled.length) * 1000) / 1000 : null,
      pf: losses ? round2(gains / losses) : null,
      backtest: BACKTEST[slot] || null,
    };
  }
  return { slots, trades, costPct: COST_PCT };
}
