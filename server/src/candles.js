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

// Run fn over items, `limit` at a time, in the given order; a failed item gives
// null. Never runs past `deadline` (ms since 1970).
// Upstox refuses with HTTP 429 and "retry after 10 minutes", but on Render
// (address shared with others) most requests right after a refusal still get
// through: on 2026-12-28 giving up at the first one left the 09:28 preview
// without any price, while 09:30 loaded all 218 stocks despite 11 refusals. So
// a refused item goes to the back of the queue, everything pauses briefly
// (0.25 s, up to 5 s while refusals continue) and at most 3 run at a time.
// gapMs: at least this long between two requests (a slower, steadier pace).
export async function pool(items, limit, fn, { deadline = Infinity, stats = {}, maxTries = 6, gapMs = 0 } = {}) {
  const out = new Array(items.length).fill(null);
  const queue = items.map((_, i) => ({ i, tries: 0 }));
  let running = 0, nextAt = 0, pausedUntil = 0, inRow = 0, slow = false;
  const worker = async (nr) => {
    while (queue.length || running) {
      const now = Date.now();
      if (now >= deadline || (slow && nr >= 3)) return;
      if (!queue.length || now < pausedUntil) { await sleep(Math.max(20, Math.min(pausedUntil - now, deadline - now, 100))); continue; }
      if (now < nextAt) { await sleep(Math.min(nextAt - now, 100)); continue; }
      nextAt = now + gapMs;
      const job = queue.shift();
      running++;
      try {
        out[job.i] = await fn(items[job.i]);
        inRow = 0;
      } catch (e) {
        const refused = /429/.test(e.message);
        if (refused) {
          slow = true;
          stats.refused = (stats.refused || 0) + 1;
          stats.retryAfterMs = Math.max(stats.retryAfterMs || 0, e.retryAfterMs || 0);
          stats.firstAt ||= Date.now();
          stats.blockedUntil = Math.max(stats.blockedUntil || 0, Date.now() + (e.retryAfterMs || 0));
          if (Date.now() >= pausedUntil) pausedUntil = Date.now() + Math.min(250 * 2 ** inRow++, 5000);
        }
        if (++job.tries < maxTries && (refused || /timed out|timeout|aborted|fetch failed/i.test(e.message))) queue.push(job);
      } finally {
        running--;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, (_, nr) => worker(nr)));
  return out;
}

// 1-minute candles up to `uptoMin` (minutes since midnight IST) per symbol.
// All symbols are asked once; those whose last minute is still missing are
// asked again every few seconds until it is there or maxWaitMs has passed
// (a little over Upstox's 30 s cache). `matters(symbol, bars)` limits that to
// stocks that could still affect the pick. Symbols without data are retried
// once. Never runs past `deadline` (60 s unless told otherwise). Returns
// { bars: Map, stale: [symbols still missing the last minute], stats }.
export async function freshBars(symbols, date, uptoMin, { matters = () => true, limit = 8, maxWaitMs = 33000, pauseMs = 6000, fetchBars = fetch1mForDate, deadline = Date.now() + 60000, gapMs = 100 } = {}) {
  const now = istNow();
  const nowMin = now.getUTCHours() * 60 + now.getUTCMinutes();
  const live = date === now.toISOString().slice(0, 10) && uptoMin <= 15 * 60 + 30 && nowMin - uptoMin < 10;
  const bars = new Map();
  const isStale = (s) => bars.has(s) && bars.get(s).at(-1).t < uptoMin - 1 && matters(s, bars.get(s));
  const t0 = Date.now(), stats = { refused: 0, retryAfterMs: 0 };
  let todo = symbols;
  for (let round = 0; ; round++) {
    const rows = await pool(todo, limit, async (s) => (await fetchBars(s, date)).filter((b) => b.t + 1 <= uptoMin), { deadline, stats, gapMs });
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

// For the job log: ", refused 32x from 09:28:01, Upstox says wait until 09:30:09"
export function refusedText(stats) {
  if (!stats?.refused) return "";
  const hms = (t) => new Date(t + 19800000).toISOString().slice(11, 19);
  return `, refused ${stats.refused}x from ${hms(stats.firstAt)}${stats.retryAfterMs ? `, Upstox says wait until ${hms(stats.blockedUntil)}` : ""}`;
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
