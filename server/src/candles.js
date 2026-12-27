// src/candles.js
// Complete, up-to-the-minute candles for the live scans.
//
// Upstox answers are cached for up to 30 s on its side. A request just after
// 09:30:00 can therefore return a copy made before 09:30:00, in which the
// 09:25 five-minute candle is still unfinished (2026-12-23, NAUKRI: 1183.60,
// volume 46,571 instead of the final 1181.60, volume 58,857), and nothing in
// the answer says so. One-minute candles only appear once their minute is
// over, so "the 09:29 candle is present" means the data is complete.

import { fetch1mForDate } from "./nse.js";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const istNow = () => new Date(Date.now() + 19800000);

// Run fn over items, `limit` at a time; a failed item gives null.
// `deadline` (ms since 1970): stop asking then and return what there is. On
// 2026-12-24 Upstox refused with "retry after 7 minutes" and, without a
// deadline, the 09:30 scan kept waiting stock by stock until it was cut off.
export async function pool(items, limit, fn, { deadline = Infinity, stats = {} } = {}) {
  const out = new Array(items.length).fill(null);
  let next = 0, closedUntil = 0; // no request before this time (Upstox said so)
  const waitTo = async (t) => { if (t >= deadline) return false; if (t > Date.now()) await sleep(t - Date.now()); return true; };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      // Upstox limits requests per time window (429): back off 2, 4, 8, 15 s
      const waits = [2000, 4000, 8000, 15000];
      for (let attempt = 0; attempt <= waits.length; attempt++) {
        if (Date.now() >= deadline || !(await waitTo(closedUntil))) return;
        try { out[i] = await fn(items[i]); break; } catch (e) {
          if (/429/.test(e.message)) {
            stats.refused = (stats.refused || 0) + 1;
            stats.retryAfterMs = Math.max(stats.retryAfterMs || 0, e.retryAfterMs || 0);
            if (e.retryAfterMs) closedUntil = Math.max(closedUntil, Date.now() + e.retryAfterMs);
          }
          if (attempt === waits.length || !/429|timed out|timeout|aborted|fetch failed/i.test(e.message)) break;
          if (!(await waitTo(Date.now() + waits[attempt]))) return;
        }
      }
    }
  }));
  return out;
}

// 1-minute candles up to `uptoMin` (minutes since midnight IST) per symbol.
// All symbols are asked once; those whose last minute is still missing are
// asked again every few seconds until it is there or maxWaitMs has passed
// (a little over Upstox's 30 s cache). `matters(symbol, bars)` limits that to
// stocks that could still affect the pick. Symbols without data are retried
// once. Never runs past `deadline` (60 s unless told otherwise). Returns
// { bars: Map, stale: [symbols still missing the last minute], stats }.
export async function freshBars(symbols, date, uptoMin, { matters = () => true, limit = 8, maxWaitMs = 33000, pauseMs = 6000, fetchBars = fetch1mForDate, deadline = Date.now() + 60000 } = {}) {
  const now = istNow();
  const nowMin = now.getUTCHours() * 60 + now.getUTCMinutes();
  const live = date === now.toISOString().slice(0, 10) && uptoMin <= 15 * 60 + 30 && nowMin - uptoMin < 10;
  const bars = new Map();
  const isStale = (s) => bars.has(s) && bars.get(s).at(-1).t < uptoMin - 1 && matters(s, bars.get(s));
  const t0 = Date.now(), stats = { refused: 0, retryAfterMs: 0 };
  let todo = symbols;
  for (let round = 0; ; round++) {
    const rows = await pool(todo, limit, async (s) => (await fetchBars(s, date)).filter((b) => b.t + 1 <= uptoMin), { deadline, stats });
    todo.forEach((s, i) => {
      const b = rows[i];
      if (b?.length && (!bars.has(s) || b.at(-1).t > bars.get(s).at(-1).t)) bars.set(s, b);
    });
    if (!live) return { bars, stale: [], stats };
    todo = symbols.filter((s) => isStale(s) || (round === 0 && !bars.has(s)));
    if (!todo.length || Date.now() - t0 > maxWaitMs || Date.now() + pauseMs >= deadline) break;
    await sleep(pauseMs);
  }
  return { bars, stale: symbols.filter(isStale), stats };
}

// 5-minute candles built from 1-minute ones; same as Upstox's own once complete.
export function toFiveMinute(bars) {
  const out = [];
  for (const b of bars) {
    const t = b.t - (b.t % 5), last = out.at(-1);
    if (last?.t === t) {
      last.h = Math.max(last.h, b.h);
      last.l = Math.min(last.l, b.l);
      last.c = b.c;
      last.v += b.v;
    } else out.push({ t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
  }
  return out;
}
