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
export async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      // Upstox limits requests per time window (429): back off 2, 4, 8, 15 s
      const waits = [2000, 4000, 8000, 15000];
      for (let attempt = 0; attempt <= waits.length; attempt++) {
        try { out[i] = await fn(items[i]); break; } catch (e) {
          out[i] = null;
          if (attempt === waits.length || !/429|timed out|timeout|aborted|fetch failed/i.test(e.message)) break;
          await sleep(waits[attempt]);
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
// once. Returns { bars: Map, stale: [symbols still missing the last minute] }.
export async function freshBars(symbols, date, uptoMin, { matters = () => true, limit = 8, maxWaitMs = 33000, pauseMs = 6000, fetchBars = fetch1mForDate } = {}) {
  const now = istNow();
  const nowMin = now.getUTCHours() * 60 + now.getUTCMinutes();
  const live = date === now.toISOString().slice(0, 10) && uptoMin <= 15 * 60 + 30 && nowMin - uptoMin < 10;
  const bars = new Map();
  const isStale = (s) => bars.has(s) && bars.get(s).at(-1).t < uptoMin - 1 && matters(s, bars.get(s));
  const t0 = Date.now();
  let todo = symbols;
  for (let round = 0; ; round++) {
    const rows = await pool(todo, limit, async (s) => (await fetchBars(s, date)).filter((b) => b.t + 1 <= uptoMin));
    todo.forEach((s, i) => {
      const b = rows[i];
      if (b?.length && (!bars.has(s) || b.at(-1).t > bars.get(s).at(-1).t)) bars.set(s, b);
    });
    if (!live) return { bars, stale: [] };
    todo = symbols.filter((s) => isStale(s) || (round === 0 && !bars.has(s)));
    if (!todo.length || Date.now() - t0 > maxWaitMs) break;
    await sleep(pauseMs);
  }
  return { bars, stale: symbols.filter(isStale) };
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
