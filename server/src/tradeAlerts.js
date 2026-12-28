// src/tradeAlerts.js
// The other phone alerts (texts and rules; push.js sends them):
//   morningAlert  09:12: is everything ready, or what is missing
//   watchTrade    09:33-15:20, once a minute: 0.5% target, +0.75%, 1% stop,
//                 15:10 "close now" and the day's result
// The app cannot see the user's broker account: this follows the market price of
// the stock it told the user to sell, from that minute's opening price. One
// Upstox request a minute, never during the 09:28 / 09:30 scans.

import { fetch1mForDate } from "./nse.js";
import { getBrief, newsAsOf, istToday } from "./brief.js";
import { getDoc } from "./db.js";
import { getToday } from "./storage.js";
import { planOf, QUICK_TARGET_PCT, COST_PCT } from "./outcomes.js";
import { STRATEGY } from "./strategyConfig.js";
import { alertOnce } from "./push.js";

const MOVE_STOP_PCT = 0.75, LAST = 15 * 60 + 10, END = 15 * 60 + 15;
const clock = (t) => `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
const rs = (n) => `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 1 })}`;
const istMinute = (d = Date.now()) => { const x = new Date(new Date(d).getTime() + 19800000); return x.getUTCHours() * 60 + x.getUTCMinutes(); };

export function morningText({ closed, closes, newsDay, newsFrom, today }) {
  if (closed) return { title: "Market closed today", body: `${closed}. No scan and no trade today.` };
  const problems = [], yesterday = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
  if (!(closes >= 100)) problems.push("Yesterday's closing prices are missing; the app tries again at 9:24.");
  if (!newsDay) problems.push("There is no news, so results stocks can be missed. Turn on your laptop now.");
  else if (newsDay < yesterday) problems.push(`The news is old (${newsDay}), so results stocks can be missed. Turn on your laptop now.`);
  return problems.length ? { title: "Problem before the scan", body: problems.join(" ") }
    : { title: "Ready for today's scan", body: `Prices and news are ready (news from ${newsDay === today ? "today" : "yesterday"}${newsFrom ? `, ${newsFrom}` : ""}). Next alert at about 9:28.` };
}
export async function morningAlert(closed) {
  const today = istToday(), b = await getBrief().catch(() => null);
  const days = ["meetings", "actions"].map((f) => newsAsOf(b, f)).sort(); // the older of the two
  const closes = Object.keys((await getDoc(`prevclose:${today}`).catch(() => null))?.closes || {}).length;
  await alertOnce("morning", today, morningText({ closed, closes, newsDay: days.every(Boolean) ? days[0] : null, newsFrom: b?.newsSource, today }));
}

// The trade the app told the user to make: { symbol, from } (minute of the sale), or null.
export function tradeOf(day) {
  const plan = planOf(day), scan = day?.scans?.find((s) => s.time === "09:30");
  if (!scan || plan?.none || (plan && plan.bailAt != null)) return null; // no check yet, no trade, or bought back
  if (plan) return { symbol: plan.symbol, from: 9 * 60 + 29 };
  const p = scan.recommendations?.topPicks?.[0]; // no usable 09:28 answer: the 09:30 pick
  return p && !(p.lateMins >= 2) ? { symbol: p.symbol, from: Math.max(9 * 60 + 31, istMinute(scan.timestamp) + 1) } : null;
}

// Alerts due by now, oldest first. bars: 1-minute candles so far.
export function tradeTexts(bars, { symbol: s, from }, now) {
  const b = bars.filter((x) => x.t >= from && x.t < END), e = b[0]?.o, out = [];
  if (!e) return out;
  const stopAt = e * (1 + STRATEGY.slPct / 100), base = `Sold at about ${rs(e)} at ${clock(b[0].t)}.`;
  const first = (pct) => { const i = b.findIndex((x, k) => k > 0 && x.l <= e * (1 - pct / 100)); return i < 0 ? Infinity : i; };
  const stop = b.findIndex((x) => x.h >= stopAt), stopI = stop < 0 ? Infinity : stop; // same minute as a target: count the stop
  const quick = first(QUICK_TARGET_PCT), more = first(MOVE_STOP_PCT);
  if (quick < stopI) out.push({ kind: "target", title: `${s}: ${QUICK_TARGET_PCT}% target reached`, body: `At ${clock(b[quick].t)}, ${rs(e * (1 - QUICK_TARGET_PCT / 100))}. ${base} If you use this target, check that your trade is closed.` });
  if (more < stopI) out.push({ kind: "move", title: `${s}: now +${MOVE_STOP_PCT}%`, body: `At ${clock(b[more].t)}. If you still hold it, you can move the stop to your entry price (about ${rs(e)}).` });
  if (stopI < Infinity) out.push({ kind: "stop", title: `${s}: ${STRATEGY.slPct}% stop reached`, body: `At ${clock(b[stopI].t)}, ${rs(stopAt)}. ${base} If you still hold it, check in Groww now that your stop has closed the trade.` });
  else if (now >= LAST && now < END) out.push({ kind: "exit", title: `Close ${s} before 15:15`, body: "If you still hold it, buy it back now and cancel the open stop order." });
  if (now >= END + 5) {
    const last = b.at(-1), held = stopI < Infinity ? -STRATEGY.slPct : (1 - last.c / e) * 100, pct = (x) => `${x >= 0 ? "+" : ""}${(x - COST_PCT).toFixed(2)}%`;
    out.push({ kind: "result", title: `Today: ${s}`, body: `${quick < stopI ? `${QUICK_TARGET_PCT}% target reached at ${clock(b[quick].t)} (${pct(QUICK_TARGET_PCT)})` : `${QUICK_TARGET_PCT}% target not reached`}. Held with the stop: ${pct(held)}${stopI < Infinity ? `, stopped at ${clock(b[stopI].t)}` : ""}. After about ${COST_PCT}% cost, not your real trade.` });
  }
  return out;
}

let failures = 0, busy = false;
export async function watchTrade(now = istMinute()) {
  if (busy) return;
  busy = true;
  try {
    const day = await getToday(), t = day && !day.closed ? tradeOf(day) : null, date = istToday();
    if (!t) return;
    let bars;
    try { bars = await fetch1mForDate(t.symbol, date); if (!bars.length) throw new Error("no candles"); failures = 0; } catch {
      if (++failures === 10) await alertOnce("watch", date, { title: `Cannot follow ${t.symbol} now`, body: "Prices are not loading, so target and stop alerts may be missing. Watch the trade in Groww." });
      if (now >= LAST && now < END) await alertOnce("exit", date, { title: `Close ${t.symbol} before 15:15`, body: "If you still hold it, buy it back now and cancel the open stop order." });
      return;
    }
    // at 15:20 only the result, unless something was missed while the server slept
    for (const { kind, ...m } of tradeTexts(bars, t, now)) await alertOnce(kind, date, m);
  } catch (e) {
    console.error("[watch]", e.message);
  } finally {
    busy = false;
  }
}
