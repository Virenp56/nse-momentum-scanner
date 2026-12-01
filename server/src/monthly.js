// src/monthly.js
// Monthly "Momentum + Low-Volatility" screener (see MONTHLY in strategyConfig).
//
// The pure rule functions at the top are shared with backtest/stocks.js, so
// the screener ranks stocks exactly the way the backtest did.

import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { unzipFirst } from "./zip.js";
import { MONTHLY } from "./strategyConfig.js";

// ============================================================================
// PURE RULES (shared with the backtest)
// ============================================================================

// c: closes aligned to NIFTY trading days (NaN when the stock did not trade)
export function momentumAt(c, t, months = MONTHLY.momentumMonths, skip = MONTHLY.skipDays) {
  const a = c[t - skip], b = c[t - skip - months * 21];
  return a > 0 && b > 0 ? a / b - 1 : NaN;
}

// Population std-dev of daily log returns over the last `days` days.
export function volatilityAt(c, t, days = MONTHLY.volDays, minObs = MONTHLY.minVolObs) {
  let n = 0, m = 0, m2 = 0;
  for (let k = t - days + 1; k <= t; k++) {
    const a = c[k], b = c[k - 1];
    if (a > 0 && b > 0) { const x = Math.log(a / b); n++; m += x; m2 += x * x; }
  }
  return n < minObs ? NaN : Math.sqrt(Math.max(0, m2 / n - (m / n) ** 2));
}

// items: [{ mom, vol, ... }]. Ranks momentum (high = good) and volatility
// (low = good) as fractions 0..1, sorts by their sum, returns the best topN.
export function comboRank(items, topN = MONTHLY.topN) {
  const valid = items.filter((x) => !Number.isNaN(x.mom) && !Number.isNaN(x.vol));
  const byMom = [...valid].sort((a, b) => b.mom - a.mom);
  byMom.forEach((x, k) => (x.momRank = k / byMom.length));
  const byVol = [...valid].sort((a, b) => a.vol - b.vol);
  byVol.forEach((x, k) => (x.volRank = k / byVol.length));
  return [...valid]
    .sort((a, b) => a.momRank + a.volRank - (b.momRank + b.volRank))
    .slice(0, topN)
    .map((x, k) => ({ ...x, rank: k + 1, score: x.momRank + x.volRank }));
}

// NIFTY trend switch: close above its n-day simple average
export function smaAt(c, t, n = MONTHLY.trendSma) {
  if (t < n - 1) return NaN;
  let s = 0;
  for (let k = t - n + 1; k <= t; k++) s += c[k];
  return s / n;
}

// ============================================================================
// DATA
// ============================================================================

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
const ymd = (d) => d.toISOString().slice(0, 10);
const istToday = () => ymd(new Date(Date.now() + 19800000));

let nextSlot = 0;
async function throttle(gapMs = 250) {
  const now = Date.now();
  const wait = Math.max(0, nextSlot - now);
  nextSlot = Math.max(now, nextSlot) + gapMs;
  if (wait) await new Promise((r) => setTimeout(r, wait));
}

async function upstoxDaily(instrumentKey, from, to) {
  const url = `https://api.upstox.com/v3/historical-candle/${encodeURIComponent(instrumentKey)}/days/1/${to}/${from}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    await throttle();
    const res = await fetch(url, { headers: { Accept: "application/json", "User-Agent": UA } }).catch(() => null);
    if (res?.ok) {
      const json = await res.json();
      return (json?.data?.candles || []).map(([ts, o, h, l, c]) => ({ d: ts.slice(0, 10), c }));
    }
    if (res && (res.status === 400 || res.status === 404)) return [];
    await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
  }
  throw new Error(`Upstox daily data failed for ${instrumentKey}`);
}

// Top EQ stocks by traded value on `date` from the NSE cash bhavcopy.
async function liquidUniverse(date) {
  const [y, m, d] = date.split("-");
  const url = `https://nsearchives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_${y}${m}${d}_F_0000.csv.zip`;
  const res = await fetch(url, { headers: { "User-Agent": UA } }).catch(() => null);
  if (!res?.ok) return null;
  const lines = unzipFirst(Buffer.from(await res.arrayBuffer())).split(/\r?\n/).filter(Boolean);
  const head = lines[0].split(",").map((s) => s.trim());
  const col = (n) => head.indexOf(n);
  const [iS, iSer, iI, iV] = [col("TckrSymb"), col("SctySrs"), col("ISIN"), col("TtlTrfVal")];
  return lines.slice(1)
    .map((l) => l.split(",").map((s) => s.trim()))
    // company shares only: ETFs / fund units have "INF..." ISINs
    .filter((r) => r[iSer] === "EQ" && r[iI]?.startsWith("INE"))
    .map((r) => ({ symbol: r[iS], isin: r[iI], valueCr: Number(r[iV]) / 1e7 }))
    .sort((a, b) => b.valueCr - a.valueCr);
}

// ============================================================================
// STORAGE + JOB STATUS
// ============================================================================

const DATA_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "monthly.json");

async function readStore() {
  try { return JSON.parse(await fs.readFile(DATA_FILE, "utf-8")); }
  catch { return { latest: null, runs: [] }; }
}
async function writeStore(store) {
  await fs.mkdir(path.dirname(DATA_FILE), { recursive: true });
  await fs.writeFile(DATA_FILE, JSON.stringify(store, null, 2), "utf-8");
}

const status = { running: false, step: "", done: 0, total: 0, error: null, startedAt: null, finishedAt: null };
export const getMonthlyStatus = () => ({ ...status });

// Is `dateStr` the last weekday of its month? (Exchange holidays are not
// known here, so a holiday on that weekday is flagged, not hidden.)
export function isMonthEndWeekday(dateStr) {
  const d = new Date(dateStr + "T00:00:00Z");
  if (d.getUTCDay() === 0 || d.getUTCDay() === 6) return false;
  const next = new Date(d);
  do next.setUTCDate(next.getUTCDate() + 1); while (next.getUTCDay() === 0 || next.getUTCDay() === 6);
  return next.getUTCMonth() !== d.getUTCMonth();
}

// The scheduled run happens on the first weekday of a new month (before the
// open), ranking on the previous month's final close, like the backtest.
export function isFirstWeekdayOfMonth(dateStr = istToday()) {
  const d = new Date(dateStr + "T00:00:00Z");
  if (d.getUTCDay() === 0 || d.getUTCDay() === 6) return false;
  const prev = new Date(d);
  do prev.setUTCDate(prev.getUTCDate() - 1); while (prev.getUTCDay() === 0 || prev.getUTCDay() === 6);
  return prev.getUTCMonth() !== d.getUTCMonth();
}

// Compare with the last OFFICIAL (month-end) run of an earlier month.
function withChanges(run, runs) {
  const prev = [...runs].reverse().find((r) => r.month < run.month);
  const prevHeld = new Set(prev && prev.trendOn ? prev.picks.map((p) => p.symbol) : []);
  const nowHeld = new Set(run.trendOn ? run.picks.map((p) => p.symbol) : []);
  return {
    ...run,
    previousMonth: prev?.month || null,
    picks: run.picks.map((p) => ({ ...p, action: !run.trendOn ? "WATCH" : prevHeld.has(p.symbol) ? "KEEP" : "BUY" })),
    sells: [...prevHeld].filter((s) => !nowHeld.has(s)),
  };
}

export async function getMonthly() {
  const store = await readStore();
  return { ...store, status: getMonthlyStatus(), config: MONTHLY };
}

// ============================================================================
// THE JOB
// ============================================================================

export async function runMonthly() {
  if (status.running) return getMonthlyStatus();
  Object.assign(status, { running: true, step: "Loading NIFTY", done: 0, total: 0, error: null, startedAt: new Date().toISOString(), finishedAt: null });
  try {
    const cfg = MONTHLY;
    const to = istToday();
    const from = ymd(new Date(Date.now() + 19800000 - 440 * 86400000));

    // 1. Trading calendar + NIFTY trend switch
    const nifty = (await upstoxDaily("NSE_INDEX|Nifty 50", from, to)).sort((a, b) => a.d.localeCompare(b.d));
    if (nifty.length < cfg.skipDays + cfg.momentumMonths * 21 + 1) throw new Error("Not enough NIFTY history");
    const dates = nifty.map((r) => r.d);
    const di = new Map(dates.map((d, i) => [d, i]));
    const nc = nifty.map((r) => r.c);
    const t = dates.length - 1;
    const asOf = dates[t];
    const month = asOf.slice(0, 7);
    const sma = smaAt(nc, t, cfg.trendSma);
    const trendOn = nc[t] > sma;

    // 2. Universe: top stocks by traded value on the month's first trading day
    status.step = "Loading NSE universe";
    const monthDays = dates.filter((d) => d.slice(0, 7) === month);
    let universe = null, universeDate = null;
    for (const d of monthDays) { universe = await liquidUniverse(d); if (universe?.length) { universeDate = d; break; } }
    if (!universe?.length) throw new Error(`NSE bhavcopy not available for ${month}`);
    const members = universe.slice(0, cfg.universe).filter((u) => u.valueCr >= cfg.minValueCr);

    // 3. Price history, aligned to NIFTY trading days
    status.step = "Downloading price history";
    status.total = members.length;
    const items = [];
    let next = 0;
    await Promise.all(Array.from({ length: 3 }, async () => {
      while (next < members.length) {
        const u = members[next++];
        try {
          const rows = await upstoxDaily(`NSE_EQ|${u.isin}`, from, to);
          const c = new Array(dates.length).fill(NaN);
          for (const r of rows) { const k = di.get(r.d); if (k !== undefined) c[k] = r.c; }
          const history = c.filter((x) => x > 0).length;
          if (history >= cfg.minHistoryDays && c[t] >= cfg.minPrice) {
            items.push({ symbol: u.symbol, isin: u.isin, close: c[t], mom: momentumAt(c, t), vol: volatilityAt(c, t), valueCr: u.valueCr });
          }
        } catch { /* skip this stock */ }
        status.done++;
      }
    }));

    // 4. Rank
    status.step = "Ranking";
    const ranked = comboRank(items, cfg.topN);
    const run = {
      month, asOf, universeDate,
      generatedAt: new Date().toISOString(),
      // Official = the month's data is complete (we are already in a later
      // month), so asOf is that month's last close. Mid-month runs are previews.
      official: month < to.slice(0, 7),
      lastCloseCheck: isMonthEndWeekday(asOf) ? "ok" : "asOf is not the month's last weekday (holiday, or data not yet published)",
      trendOn,
      nifty: { close: nc[t], sma: Math.round(sma * 100) / 100 },
      universeSize: members.length,
      scored: items.filter((x) => !Number.isNaN(x.mom) && !Number.isNaN(x.vol)).length,
      picks: ranked.map((x) => ({
        rank: x.rank, symbol: x.symbol, isin: x.isin, close: x.close,
        momentumPct: Math.round(x.mom * 1000) / 10,
        volatilityPct: Math.round(x.vol * Math.sqrt(248) * 1000) / 10, // annualised
        score: Math.round(x.score * 1000) / 1000,
      })),
    };

    const store = await readStore();
    const runs = store.runs.filter((r) => r.month !== month || !run.official);
    const latest = withChanges(run, runs.filter((r) => r.month !== month));
    if (run.official) runs.push(latest);
    runs.sort((a, b) => a.month.localeCompare(b.month));
    await writeStore({ latest, runs: runs.slice(-24) });
    status.step = "Done";
  } catch (err) {
    status.error = err.message;
    status.step = "Failed";
    console.error("Monthly screener failed:", err.message);
  } finally {
    status.running = false;
    status.finishedAt = new Date().toISOString();
  }
  return getMonthlyStatus();
}
