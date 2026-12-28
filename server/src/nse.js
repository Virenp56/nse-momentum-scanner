// src/nse.js
import zlib from "zlib";
import { Readable, pipeline } from "stream";
import { chromium } from "playwright-extra";
import stealth from "puppeteer-extra-plugin-stealth";

chromium.use(stealth());

import { getDoc, setDoc } from "./db.js";

// Every network call gets a time limit: on 2026-12-15 NSE was blocking the
// server and the 09:30 scan waited forever on a call without one.
export function timedFetch(url, opts = {}, ms = 15000) {
  return fetch(url, { ...opts, signal: AbortSignal.timeout(ms) });
}
const withTimeout = (p, ms, label) => Promise.race([
  p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} timed out after ${ms / 1000}s`)), ms)),
]);

let browserInstance = null;
let sharedContext = null;
let isWarmedUp = false;

async function launchBrowserNow() {
  if (browserInstance && browserInstance.isConnected()) {
    return browserInstance;
  }

  browserInstance = await chromium.launch({
    headless: true,
    timeout: 30000,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-accelerated-2d-canvas",
      "--no-first-run",
      "--no-zygote",
      "--disable-gpu",
      "--disable-http2",
      "--window-size=1920,1080",
      // keep memory low (Render free plan has 512 MB)
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-default-apps",
      "--mute-audio",
      "--renderer-process-limit=1",
      "--js-flags=--max-old-space-size=128",
    ],
  });

  return browserInstance;
}

async function createContextNow() {
  if (sharedContext) return sharedContext;

  const browser = await getBrowser();
  sharedContext = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    viewport: { width: 1920, height: 1080 },
    locale: "en-US",
    timezoneId: "Asia/Kolkata",
    extraHTTPHeaders: {
      "Accept-Language": "en-US,en;q=0.9",
      Accept: "*/*",
      "Sec-Ch-Ua":
        '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
      "Sec-Ch-Ua-Mobile": "?0",
      "Sec-Ch-Ua-Platform": '"Windows"',
      "Sec-Fetch-Dest": "empty",
      "Sec-Fetch-Mode": "cors",
      "Sec-Fetch-Site": "same-origin",
    },
  });

  return sharedContext;
}

async function warmupSessionNow() {
  if (isWarmedUp) return;
  const context = await getSharedContext();
  const page = await withTimeout(context.newPage(), 15000, "browser page");
  // The visit only needs NSE's session cookies: skip images, fonts, media and
  // stylesheets, which are most of the page's memory.
  await page.route("**/*", (route) =>
    ["image", "media", "font", "stylesheet"].includes(route.request().resourceType())
      ? route.abort()
      : route.continue()
  );

  try {
    const res = await page.goto("https://www.nseindia.com", {
      waitUntil: "domcontentloaded",
      timeout: 30000,
    });
    if (!res || !res.ok()) {
      throw new Error(
        `Warmup page returned non-200 status: ${
          res ? res.status() : "No response"
        }`
      );
    }
    await page.waitForTimeout(2000);
    isWarmedUp = true;
  } catch (err) {
    isWarmedUp = false;
    throw new Error(`NSE Session Warmup Failed: ${err.message}`);
  } finally {
    await page.close().catch(() => {});
  }
}

// Callers that arrive while a launch / context / warm-up is already under way
// share that same promise. Without this, the parallel gainers + losers fetch
// of a scan launched TWO browsers and one was never closed (memory leak).
let browserPending = null;
let contextPending = null;
let warmupPending = null;

export async function getBrowser() {
  if (browserInstance && browserInstance.isConnected()) return browserInstance;
  browserPending ||= launchBrowserNow().finally(() => (browserPending = null));
  return browserPending;
}

export async function getSharedContext() {
  if (sharedContext) return sharedContext;
  contextPending ||= createContextNow().finally(() => (contextPending = null));
  return contextPending;
}

// NSE's bot protection sometimes answers the first visit with 403 (seen on
// 2026-12-08 at 09:30 from Render; a scan 5 minutes later worked). Retry with
// a fresh browser and cookies after a short pause before giving up.
async function warmupWithRetry() {
  const waits = [0, 5000, 15000];
  let last;
  for (let i = 0; i < waits.length; i++) {
    if (waits[i]) {
      await closeBrowser(); // new browser, new cookies, new fingerprint
      await new Promise((r) => setTimeout(r, waits[i]));
    }
    try {
      await warmupSessionNow();
      if (i) console.log(`[nse] warm-up succeeded on attempt ${i + 1}`);
      return;
    } catch (e) {
      last = e;
      console.warn(`[nse] warm-up attempt ${i + 1} failed: ${e.message}`);
    }
  }
  throw last;
}
// Warm the NSE session a few minutes before a scan (the 09:30 scan uses
// exact 09:30 prices, so the scan itself must not move; only this slow and
// sometimes-refused step does). Resolves once the session is ready; keeps the
// browser open for holdMs so the scan reuses it, then lets it close.
export function prewarmNse(holdMs) {
  let ready, failed;
  const p = new Promise((a, b) => { ready = a; failed = b; });
  withBrowserJob(async () => {
    try { await warmupSession(); ready(); } catch (e) { failed(e); return; }
    await new Promise((r) => setTimeout(r, holdMs));
  }).catch(() => {});
  return p;
}

async function warmupSession() {
  if (isWarmedUp) return;
  warmupPending ||= warmupWithRetry().finally(() => (warmupPending = null));
  return warmupPending;
}

function getTodayMarketOpenTimestamp() {
  const now = new Date();
  const istDateStr = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);

  const [month, day, year] = istDateStr.split("/");
  const marketOpenIST = new Date(`${year}-${month}-${day}T09:15:00+05:30`);
  return Math.floor(marketOpenIST.getTime() / 1000);
}

// Strictly fetch JSON data via browser session context; throws error on failure
async function fetchNseApiData(apiUrl) {
  await warmupSession();
  const context = await getSharedContext();

  const response = await context.request.get(apiUrl, {
    headers: {
      Referer: "https://www.nseindia.com/market-data/top-gainers-loosers",
      "X-Requested-With": "XMLHttpRequest",
    },
    timeout: 20000,
  });

  if (!response.ok()) {
    // refused or expired session: warm up again on the next request
    if ([401, 403].includes(response.status())) isWarmedUp = false;
    throw new Error(
      `NSE API request failed [Status ${response.status()}]: ${apiUrl}`
    );
  }

  const data = await response.json();
  if (!data || (typeof data === "object" && Object.keys(data).length === 0)) {
    throw new Error(`NSE API returned empty payload for: ${apiUrl}`);
  }

  return data;
}

export async function fetchGainers() {
  const data = await fetchNseApiData(
    "https://www.nseindia.com/api/live-analysis-variations?index=gainers"
  );
  if (!data.NIFTY && !data.FOSec && !data.data) {
    throw new Error("Invalid gainers payload structure received from NSE API.");
  }
  return data;
}

export async function fetchLosers() {
  try {
    return await fetchNseApiData(
      "https://www.nseindia.com/api/live-analysis-variations?index=loosers"
    );
  } catch {
    return await fetchNseApiData(
      "https://www.nseindia.com/api/live-analysis-variations?index=losers"
    );
  }
}

export async function fetchAllIndices() {
  const data = await fetchNseApiData("https://www.nseindia.com/api/allIndices");
  if (!Array.isArray(data?.data)) {
    throw new Error("Invalid market indices payload received from NSE API.");
  }
  return data.data;
}

export async function fetchGetQuoteData(symbol) {
  const url = `https://www.nseindia.com/api/NextApi/apiClient/GetQuoteApi?functionName=getSymbolData&marketType=N&series=EQ&symbol=${encodeURIComponent(
    symbol
  )}`;
  const data = await fetchNseApiData(url);
  const quote = data?.equityResponse?.[0];
  if (!quote) {
    throw new Error(`Quote data not available for symbol: ${symbol}`);
  }
  return quote;
}

export async function fetchChartData(symbol) {
  const toDate = Math.floor(Date.now() / 1000);
  const fromDate = getTodayMarketOpenTimestamp();
  const encodedSym = encodeURIComponent(symbol + "-EQ");
  const url = `https://charting.nseindia.com/v1/charts/symbolHistoricalData?token=2031&fromDate=${fromDate}&toDate=${toDate}&symbol=${encodedSym}&symbolType=Equity&chartType=I&timeInterval=1`;

  return await fetchNseApiData(url);
}

// ---------------------------------------------------------------------------
// Upstox public intraday candles (no login). Used for the live 5-minute
// candles because NSE's charting endpoint has been returning empty data.
// ---------------------------------------------------------------------------
let isinCache = { day: "", map: new Map() };
let isinPending = null;
let fnoFromUpstox = []; // F&O stocks, from the same file
export async function upstoxFno() {
  await getIsinMap();
  return fnoFromUpstox;
}

// Upstox's own share list (public file, new every morning about 05:30 IST).
// 90,000 entries: read piece by piece, as parsing it whole takes over 600 MB
// and the Render server has 512 MB.
async function upstoxIsins() {
  const res = await timedFetch("https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz", {}, 15000);
  if (!res.ok) throw new Error(`Upstox share list HTTP ${res.status}`);
  const map = new Map(), fno = new Set(), text = new TextDecoder();
  let tail = "";
  for await (const chunk of pipeline(Readable.fromWeb(res.body), zlib.createGunzip(), () => {})) { // pipeline: a broken download ends the loop with an error
    const parts = (tail + text.decode(chunk, { stream: true })).split("}");
    tail = parts.pop();
    for (const p of parts) {
      if (p.includes('"NSE_FO"') && p.includes('"instrument_type":"FUT"') && p.includes('"asset_type":"EQUITY"')) {
        const o = JSON.parse(p.slice(p.indexOf("{")) + "}");
        if (o.underlying_symbol || o.asset_symbol) fno.add(o.underlying_symbol || o.asset_symbol);
      }
      if (!p.includes('"NSE_EQ"') || !p.includes('"instrument_type":"EQ"')) continue;
      const o = JSON.parse(p.slice(p.indexOf("{")) + "}");
      if (o.trading_symbol && o.isin) map.set(o.trading_symbol, o.isin);
    }
  }
  if (map.size < 500) throw new Error(`Upstox share list has only ${map.size} shares`);
  fnoFromUpstox = [...fno].sort();
  return map;
}
async function nseIsins() {
  const res = await timedFetch("https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv", { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!res.ok) throw new Error(`EQUITY_L.csv HTTP ${res.status}`);
  const map = new Map();
  for (const line of (await res.text()).split(/\r?\n/).slice(1)) {
    const c = line.split(",");
    if (c[0] && c[6]) map.set(c[0].trim(), c[6].trim());
  }
  if (map.size < 500) throw new Error(`EQUITY_L.csv has only ${map.size} rows`);
  return map;
}

// Symbol -> ISIN, refreshed daily and kept in the database. The ISIN changes
// after a split: BOSCHLTD (ex-date 2026-12-23) had no price in the live scans
// of 23 and 24 Dec and was the stock to pick on the 24th. Prices come from
// Upstox, so Upstox's list wins; NSE's list and the last saved copy fill gaps.
export async function getIsinMap() {
  const day = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
  if (isinCache.day === day && isinCache.map.size) return isinCache.map;
  isinPending ||= (async () => {
    const [up, nse] = await Promise.allSettled([upstoxIsins(), nseIsins()]);
    for (const r of [up, nse]) if (r.status === "rejected") console.error("[isin]", r.reason.message);
    const saved = up.value && nse.value ? null : await getDoc("isinmap").catch(() => null);
    const map = new Map([...(saved?.pairs || []), ...(nse.value || []), ...(up.value || [])]);
    if (!map.size) throw up.reason || nse.reason;
    isinCache = { day, map, from: [up.value && "Upstox", nse.value && "NSE", saved && "saved copy"].filter(Boolean).join(" + ") };
    if (up.value || nse.value) setDoc("isinmap", { day, pairs: [...map] }).catch(() => {});
    return map;
  })().finally(() => (isinPending = null));
  return isinPending;
}
export const isinSource = () => isinCache.from || "none";

// Returns today's CLOSED 5-minute candles [{open,high,low,close,volume}],
// oldest first. The still-forming candle is dropped.
export async function fetchIntraday5m(symbol) {
  const isin = (await getIsinMap()).get(symbol);
  if (!isin) throw new Error(`No ISIN for ${symbol}`);
  const key = encodeURIComponent(`NSE_EQ|${isin}`);
  const res = await timedFetch(
    `https://api.upstox.com/v3/historical-candle/intraday/${key}/minutes/5`,
    { headers: { Accept: "application/json" } },
    10000
  );
  if (!res.ok) throw new Error(`Upstox intraday HTTP ${res.status} for ${symbol}`);
  const json = await res.json();
  const now = Date.now();
  return (json?.data?.candles || [])
    .filter(([ts]) => new Date(ts).getTime() + 5 * 60 * 1000 <= now)
    .map(([, o, h, l, c, v]) => ({ open: o, high: h, low: l, close: c, volume: v || 0 }))
    .reverse();
}

// 5-minute candles for one day, with times, for checking how a pick played
// out: today's from the intraday API, earlier days from the historical API.
// Returns [{ t (minutes since midnight IST), o, h, l, c }], oldest first.
export async function fetch5mForDate(symbol, date) {
  const isin = (await getIsinMap()).get(symbol);
  if (!isin) throw new Error(`No ISIN for ${symbol}`);
  const key = encodeURIComponent(`NSE_EQ|${isin}`);
  const today = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
  const url = date === today
    ? `https://api.upstox.com/v3/historical-candle/intraday/${key}/minutes/5`
    : `https://api.upstox.com/v3/historical-candle/${key}/minutes/5/${date}/${date}`;
  const res = await timedFetch(url, { headers: { Accept: "application/json" } }, 10000);
  if (!res.ok) throw new Error(`Upstox HTTP ${res.status} for ${symbol} ${date}`);
  const json = await res.json();
  const now = Date.now();
  return (json?.data?.candles || [])
    .filter(([ts]) => String(ts).slice(0, 10) === date && new Date(ts).getTime() + 5 * 60 * 1000 <= now)
    .map(([ts, o, h, l, c, v]) => ({ t: Number(String(ts).slice(11, 13)) * 60 + Number(String(ts).slice(14, 16)), o, h, l, c, v: v || 0 }))
    .sort((a, b) => a.t - b.t);
}

// 1-minute candles for one day (live record replays the real entry rule)
export async function fetch1mForDate(symbol, date) {
  const isin = (await getIsinMap()).get(symbol);
  if (!isin) throw new Error(`No ISIN for ${symbol}`);
  const key = encodeURIComponent(`NSE_EQ|${isin}`);
  const today = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
  const url = date === today
    ? `https://api.upstox.com/v3/historical-candle/intraday/${key}/minutes/1`
    : `https://api.upstox.com/v3/historical-candle/${key}/minutes/1/${date}/${date}`;
  const res = await timedFetch(url, { headers: { Accept: "application/json" } }, 10000);
  if (!res.ok) throw Object.assign(new Error(`Upstox 1m HTTP ${res.status} for ${symbol} ${date}`), { retryAfterMs: Number(res.headers.get("retry-after")) * 1000 || 0 });
  const json = await res.json();
  const now = Date.now();
  return (json?.data?.candles || [])
    .filter(([ts]) => String(ts).slice(0, 10) === date && new Date(ts).getTime() + 60 * 1000 <= now)
    .map(([ts, o, h, l, c, v]) => ({ t: Number(String(ts).slice(11, 13)) * 60 + Number(String(ts).slice(14, 16)), o, h, l, c, v: v || 0 }))
    .sort((a, b) => a.t - b.t);
}

// Generic NSE JSON fetch through the shared browser session (used by the
// morning brief). Unlike fetchNseApiData, an empty list is a valid answer.
export async function fetchNseJson(apiUrl) {
  try {
    return await fetchNseApiData(apiUrl);
  } catch (err) {
    if (/empty payload/.test(err.message)) return [];
    throw err;
  }
}


// Close the browser between jobs so its memory is given back (it is started
// again on the next NSE request). Safe to call when nothing is open.
let closing = null;
export async function closeBrowser() {
  if (closing) return closing;
  closing = (async () => {
    const ctx = sharedContext, br = browserInstance;
    sharedContext = null;
    browserInstance = null;
    isWarmedUp = false;
    // a stuck browser must not hold up the next job: give up after 8 s each
    await withTimeout(ctx?.close() ?? Promise.resolve(), 8000, "context close").catch(() => {});
    await withTimeout(br?.close() ?? Promise.resolve(), 8000, "browser close").catch(() => {});
  })().finally(() => (closing = null));
  return closing;
}

// Run a job that uses NSE (browser) and close the browser when the LAST
// running job finishes, so overlapping jobs never lose it mid-way.
let activeJobs = 0;
// After an abandoned (timed-out) job: forget its claim on the browser and
// close it, so the next job starts clean.
export async function resetBrowser() {
  activeJobs = 0;
  await closeBrowser();
}
export async function withBrowserJob(fn) {
  activeJobs++;
  try {
    return await fn();
  } finally {
    activeJobs--;
    if (activeJobs === 0) await closeBrowser();
  }
}
