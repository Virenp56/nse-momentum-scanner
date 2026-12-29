// src/outcomes.js
// Live track record: after the close, replays each day on 1-minute candles
// with exactly the instructions the app gave that morning (the 09:29 routine,
// backtest/avoid_losers_test.js):
//   - sell the 09:28 pick at market at 09:29 (that minute's open)
//   - the 09:30 scan has another stock or none: buy back at 09:31 (or one
//     minute after the scan finished, if it was late)
//   - otherwise stop 1% above the fill, exit 15:15
//   - no usable 09:28 answer: the app said to sell the 09:30 pick at about 09:31
//   - costs ~0.1% per trade (COST_PCT), the backtest's assumption
// Saved on the day as day.routine; also with a 0.5% target (quickNetPct),
// which is how the user usually closes. Days before the 09:28 pick existed
// (18 Dec 2026) keep the old per-pick result (pick.outcome) in History but do
// not count in the record: their entry rule was different.

import { fetch1mForDate } from "./nse.js";
import { getDoc, setDoc, listKeys } from "./db.js";
import { STRATEGY } from "./strategyConfig.js";

export const COST_PCT = 0.1;
export const QUICK_TARGET_PCT = 0.5;
// Backtest averages per trade for the same routine (Dec 2022 - Dec 2026, 460
// trades, Rs 50 Cr minimum): +121.5% held, -3.4% with the 0.5% target
export const BACKTEST = { trades: 460, avgNetPct: 0.264, quickAvgNetPct: -0.007, winPct: 40, quickWinPct: 68 };

const SLOT = "09:30";
const toMin = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
const hhmm = (t) => `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
const istNow = () => new Date(Date.now() + 19800000);
const istToday = () => istNow().toISOString().slice(0, 10);
const istMinutes = () => { const d = istNow(); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
const istMinuteOf = (iso) => { const d = new Date(new Date(iso).getTime() + 19800000); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
const round2 = (v) => Math.round(v * 100) / 100;

// What the app told the user that morning:
//   { symbol, from, bailAt } from = minute of the sale, bailAt = minute to buy back, null = hold
//   { none: reason }   no trade
//   null               nothing usable saved (older days, server asleep, too late)
export function planOf(day) {
  const lk = day?.likely;
  const scan = (day?.scans || []).find((s) => s.time === SLOT);
  if (!lk || lk.for !== SLOT || lk.at < "09:27" || lk.at >= SLOT || (lk.coverage?.total && lk.coverage.loaded < lk.coverage.total * 0.8)) {
    if (!scan || !(day.date >= "2026-12-18")) return null; // before that date: another routine
    const p = scan.recommendations?.topPicks?.[0];
    if (!p) return { none: "no stock at 09:30" };
    return p.lateMins >= 2 ? null : { symbol: p.symbol, now: p.symbol, from: Math.max(toMin("09:31"), istMinuteOf(scan.timestamp) + 1), bailAt: null };
  }
  const sold = lk.candidates?.[0]?.symbol;
  if (!sold) return { none: lk.lowTraded ? `${lk.lowTraded.symbol} had only ₹${lk.lowTraded.crore} Cr traded` : "no stock at 09:28" };
  if (!scan) return null; // the 09:30 scan never ran: no instruction to replay
  const now = scan.recommendations?.topPicks?.[0]?.symbol || null;
  return { symbol: sold, now, from: toMin("09:29"), bailAt: now === sold ? null : Math.max(toMin("09:31"), istMinuteOf(scan.timestamp) + 1) };
}

// bars: 1-minute [{ t, o, h, l, c }]. Same rules as trade() in the backtest.
// Returns null while the day's candles are incomplete.
export function replayRoutine(bars, plan, { slPct = STRATEGY.slPct, squareOff = STRATEGY.squareOff } = {}) {
  const sq = toMin(squareOff), i0 = bars.findIndex((b) => b.t >= (plan.from ?? toMin("09:29")));
  if (i0 < 0 || !bars.some((b) => b.t >= sq - 1)) return null;
  const e = bars[i0].o, stop = e * (1 + slPct / 100);
  const run = (targetPct) => {
    const target = targetPct ? e * (1 - targetPct / 100) : -Infinity;
    let last = e;
    for (let i = i0; i < bars.length && bars[i].t < sq; i++) {
      const b = bars[i];
      if (plan.bailAt != null && b.t >= plan.bailAt) return { status: "bought back", exit: b.o, at: b.t };
      if (b.h >= stop) return { status: "stopped", exit: stop, at: b.t };
      if (i > i0 && b.l <= target) return { status: "target", exit: target, at: b.t };
      last = b.c;
    }
    return { status: "closed", exit: last, at: sq };
  };
  const net = (x) => round2(((e - x.exit) / e) * 100 - COST_PCT);
  const hold = run(0), quick = run(QUICK_TARGET_PCT);
  return {
    symbol: plan.symbol, status: hold.status, fillTime: hhmm(bars[i0].t), fillPrice: e,
    exitTime: hhmm(hold.at), exitPrice: round2(hold.exit), netPct: net(hold),
    quickStatus: quick.status, quickExitTime: hhmm(quick.at), quickNetPct: net(quick),
    ...(plan.bailAt != null ? { changedTo: plan.now } : {}), rule: "sell-0929",
  };
}

// Evaluates recent days without a result. Today only after 15:20 IST.
export async function evaluateOutcomes({ days = 10, force = false } = {}) {
  const today = istToday(), done = [];
  for (const key of await listKeys("day:", days)) {
    const day = await getDoc(key);
    if (!day?.date || (day.date === today && istMinutes() < toMin("15:20"))) continue;
    if (!force && day.routine && day.routine.status !== "error") continue;
    const plan = planOf(day);
    if (!plan) continue;
    let r;
    if (plan.none) r = { status: "no trade", note: plan.none, rule: "sell-0929" };
    else {
      try { r = replayRoutine(await fetch1mForDate(plan.symbol, day.date), plan); } catch (e) { r = { symbol: plan.symbol, status: "error", note: e.message.slice(0, 120) }; }
      if (!r) continue; // candles incomplete: try again later
    }
    // read again just before saving, so a scan saved meanwhile is not lost
    const fresh = (await getDoc(key)) || day;
    fresh.routine = { ...r, evaluatedAt: new Date().toISOString() };
    await setDoc(key, fresh);
    done.push(`${day.date} ${r.symbol || "-"}: ${r.status}${r.netPct != null ? ` ${r.netPct}% (0.5% target ${r.quickNetPct}%)` : ""}`);
  }
  return done;
}

const summary = (trades, field) => {
  const net = trades.map((x) => x[field]);
  const total = net.reduce((a, b) => a + b, 0);
  return { totalNetPct: round2(total), avgNetPct: net.length ? Math.round((total / net.length) * 1000) / 1000 : null, wins: net.filter((x) => x > 0).length };
};

// Live record for the History tab
export async function liveRecord({ days = 250 } = {}) {
  const rows = [];
  for (const key of await listKeys("day:", days)) {
    const day = await getDoc(key);
    if (day?.routine?.rule === "sell-0929") rows.push({ date: day.date, ...day.routine });
  }
  const trades = rows.filter((x) => x.netPct != null);
  return {
    trades, tradeCount: trades.length, noTradeDays: rows.length - trades.length,
    since: rows.map((x) => x.date).sort()[0] || null,
    hold: { ...summary(trades, "netPct"), stopped: trades.filter((x) => x.status === "stopped").length },
    quick: { ...summary(trades, "quickNetPct"), targetPct: QUICK_TARGET_PCT },
    boughtBack: trades.filter((x) => x.status === "bought back").length,
    backtest: BACKTEST, costPct: COST_PCT,
  };
}
