// src/index.js
import "dotenv/config";
import express from "express";
import cors from "cors";
import cron from "node-cron";
import { fetchGainers, fetchLosers, withBrowserJob, prewarmNse, resetBrowser, fetch1mForDate, isinSource } from "./nse.js";
import { upstoxLosers, prefetchPrevCloses, oneMinuteLosers, fnoUniverse, firstPass, savePreviewMoves, watchList } from "./upstoxScan.js";
import { getToday, saveToday, clearToday, getDay, getHistory } from "./storage.js";
import { storageKind } from "./db.js";
import crypto from "crypto";
import { buildRecommendations } from "./recommendations.js";
import {
  runMonthly,
  getMonthly,
  getMonthlyStatus,
  isFirstWeekdayOfMonth,
} from "./monthly.js";
import { MONTHLY } from "./strategyConfig.js";
import { buildBrief, getBrief, scanNews, flagsFor, istToday } from "./brief.js";
import { logJob, getJobs, logServerStart, serverStartedAt, logNote } from "./jobs.js";
import { marketStatus, refreshHolidays } from "./holidays.js";
import { importNews } from "./pcNews.js";
import { morningAlert, watchTrade } from "./tradeAlerts.js";
import { publicKey, subscribe, unsubscribe, sendTest, likelyAlert, checkAlert, alertOnce } from "./push.js";

// Exchange holidays: every morning job asks this first. Returns the reason
// when the market is closed today (and notes it on the day once), else null.
let closedNoted = null;
async function closedToday() {
  const st = await marketStatus().catch(() => ({ open: true }));
  if (st.open) return null;
  const day = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
  if (closedNoted !== day) {
    closedNoted = day;
    logNote("market check", "schedule", `closed: ${st.reason} - no scans today`).catch(() => {});
    const d = await getToday().catch(() => null);
    if (d && !d.closed) { d.closed = { reason: st.reason, at: new Date().toISOString() }; await saveToday(d).catch(() => {}); }
  }
  return st.reason;
}

const withTimeout = (p, ms, label) => Promise.race([
  p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms)),
]);
// Set when NSE refuses the pre-scan warm-up or a scan's list request; for 15
// minutes after that, scans go straight to the Upstox backup.
let nseBlockedAt = 0;
let scanToken = 0; // a timed-out attempt must not save its (late) result
import { evaluateOutcomes, liveRecord } from "./outcomes.js";

const app = express();
app.use(cors({ origin: process.env.CLIENT_ORIGIN?.split(",") || "*" }));
app.use("/api/news/import", (req, res, next) => { // key first, so only the PC may send a large body
  if (!CRON_SECRET) return res.status(503).json({ error: "CRON_SECRET is not set on the server" });
  if (!sameSecret(req.get("x-cron-key") || "", CRON_SECRET)) return res.status(401).json({ error: "unauthorized" });
  next();
}, express.json({ limit: "4mb" }));
app.use(express.json());

import {
  SCAN_TIMES,
  PICK_TIMES,
  EXCLUDE_EARLIER_PICKS,
  SLOT_STRATEGIES,
  STRATEGY,
} from "./strategyConfig.js";

const scanTimes = SCAN_TIMES;

// Picks issued at the official slots (11:00, 13:00), in time order
const slotPicks = (scans, beforeTime = "99:99") =>
  scans
    .filter((s) => PICK_TIMES.includes(s.time) && s.time < beforeTime)
    .sort((a, b) => a.time.localeCompare(b.time))
    .flatMap((s) => s.recommendations?.topPicks || []);

let scanning = false;

const indiaTime = () =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date());

// Each scan uses the NSE browser; it is closed again afterwards (memory).
async function runScan(forcedTime) {
  return withBrowserJob(() => runScanNow(forcedTime));
}

// Live scan status for the app (GET /api/status): which scan is running,
// which attempt, and when the next retry starts, so nobody restarts the
// server mid-scan (that is what wiped the 09:30 scan on 2026-12-09).
const scanState = { running: false, slot: null, trigger: null, startedAt: null, attempt: 0, maxAttempts: 0, waitingUntil: null, lastError: null, last: null };

// Scheduled slot scans retry if NSE refuses (keeps the slot label, so a
// retried 09:30 scan still counts as the 09:30 pick). Attempts at about
// +0, +40 s and +100 s, well inside the 10-minute entry window. If all fail,
// the failure is saved on the day so the Today screen can say so.
async function runScanWithRetry(time, attempts = 3, trigger = "external") {
  // owns the status unless a caller (loggedScan) already set it
  const owner = !scanState.running;
  if (owner) Object.assign(scanState, { running: true, slot: time, trigger, startedAt: new Date().toISOString(), attempt: 1, maxAttempts: attempts, waitingUntil: null, lastError: null });
  try {
    return await runScanWithRetryNow(time, attempts);
  } finally {
    if (owner) Object.assign(scanState, { running: false, waitingUntil: null });
  }
}
async function runScanWithRetryNow(time, attempts) {
  const waits = [40000, 60000];
  let last;
  for (let i = 0; i < attempts; i++) {
    scanState.attempt = i + 1;
    scanState.waitingUntil = null;
    try {
      const day = await withTimeout(runScan(time), 180000, "scan attempt");
      if (i) day.attempts = i + 1;
      return day;
    } catch (e) {
      last = e;
      console.warn(`[scan ${time}] attempt ${i + 1} failed: ${e.message}`);
      if (/scan attempt timed out/.test(e.message)) {
        // abandon the stuck attempt: free the scan lock and the browser
        scanToken++;
        scanning = false;
        await resetBrowser().catch(() => {});
      }
      logNote(`scan ${time}`, scanState.trigger || "schedule", `attempt ${i + 1} failed: ${e.message.slice(0, 140)}`, false).catch(() => {});
      (runScanWithRetry.errors ||= []).push(`attempt ${i + 1}: ${e.message.slice(0, 80)}`);
      if (/already in progress/.test(e.message)) break;
      scanState.lastError = e.message.slice(0, 160);
      if (i < attempts - 1) {
        if (PICK_TIMES.includes(time)) alertNow("retry", "9:30 check failed, trying again", "The next try starts within a minute. Do not sell a new stock until the answer comes.");
        const wait = waits[i] || 60000;
        scanState.waitingUntil = new Date(Date.now() + wait).toISOString();
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  }
  try {
    const day = await getToday();
    day.failed = { ...(day.failed || {}), [time]: { at: new Date().toISOString(), error: last.message.slice(0, 200), attempts } };
    await saveToday(day);
  } catch {}
  throw new Error(`${last.message} (after ${attempts} attempts)`);
}

// Same, recorded in the job log (More page)
function loggedScan(forcedTime, trigger) {
  const time = forcedTime || indiaTime();
  const retry = trigger !== "manual" && PICK_TIMES.includes(time);
  if (retry) slotInFlight.add(time);
  Object.assign(scanState, { running: true, slot: time, trigger, startedAt: new Date().toISOString(), attempt: 1, maxAttempts: retry ? 3 : 1, waitingUntil: null, lastError: null });
  logNote(`scan ${time}`, trigger, "started").catch(() => {});
  return logJob(`scan ${time}`, trigger, async () => {
    const day = retry ? await runScanWithRetry(time) : await runScan(time);
    const s = day.scans.find((x) => x.time === time);
    const ps = s?.recommendations?.topPicks || [];
    const news = (s?.source === "upstox" ? ` [Upstox backup: ${s.sourceNote}]` : "") + (s?.newsCheck ? ` (news: ${s.newsCheck.source})` : "");
    const tries = day.attempts ? ` [attempt ${day.attempts}; ${(runScanWithRetry.errors || []).join("; ")}]` : "";
    runScanWithRetry.errors = [];
    return { day, logText: tries + (ps.length ? `pick ${ps.map((p) => `${p.symbol} @ ${p.entry}`).join(", ")}` : `no pick: ${s?.recommendations?.note || "-"}`) + news };
  }).then((r) => {
    scanState.last = { slot: time, ok: true, at: new Date().toISOString() };
    return r.day;
  }, (e) => {
    scanState.last = { slot: time, ok: false, at: new Date().toISOString(), error: e.message.slice(0, 160) };
    throw e;
  }).finally(() => {
    if (retry) slotInFlight.delete(time);
    Object.assign(scanState, { running: false, waitingUntil: null });
    if (retry) alertCheck(time);
  });
}
const alertNow = (kind, title, body) => { alertOnce(kind, istToday(), { title, body }).catch(() => {}); };
// Phone alert after the 09:30 scan (also when it failed); not waited for.
const alertCheck = (time) => getToday().then((day) => alertOnce(time, istToday(), checkAlert(day, time))).catch(() => {});
const slotInFlight = new Set(); // slot scans running or waiting between retries

async function runScanNow(forcedTime) {
  if (scanning) throw new Error("A scan is already in progress.");
  scanning = true;
  const token = ++scanToken;
  try {
    const time = forcedTime || indiaTime();
    const day = await getToday();

    // Replace previous scan for the same minute to allow manual re-scanning
    day.scans = day.scans.filter((scan) => scan.time !== time);

    // Losers list: NSE first; if NSE is blocking the server (it refused the
    // warm-up, or the list does not come within 60 s), build it from Upstox
    // 5-minute candles for every F&O stock (same data as the backtests).
    let gainers = null, losers = null, features = null, missing = [], source = "nse", sourceNote = null, nseError = null;
    if (Date.now() - nseBlockedAt < 15 * 60000) nseError = "NSE refused the session shortly before";
    else {
      try {
        [gainers, losers] = await withTimeout(Promise.all([fetchGainers(), fetchLosers()]), 60000, "NSE losers list");
      } catch (e) {
        nseError = e.message;
        nseBlockedAt = Date.now();
      }
    }
    if (!losers) {
      const date = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
      const only = PICK_TIMES.includes(time) ? await watchList(date) : null;
      const u = await upstoxLosers(date, time, { only });
      const refused = u.refused ? `, refused ${u.refused}x${u.retryAfterMs ? `, wait ${Math.round(u.retryAfterMs / 1000)}s` : ""}` : "";
      if (only ? u.asked - u.loaded > Math.max(2, u.asked * 0.1) : u.loaded < 100) throw new Error(`NSE blocked; Upstox loaded only ${u.loaded}/${u.asked} stocks${refused}`);
      losers = u.losers;
      gainers = { FOSec: { data: [] } };
      features = u.features;
      missing = u.missing;
      source = "upstox";
      sourceNote = `${u.loaded}/${u.asked} ${only ? "falling" : "F&O"} stocks in ${Math.round(u.ms / 1000)}s${refused}${u.stale.length ? `; last minute missing for ${u.stale.join(", ")}` : ""}${noPrice(missing)}; NSE: ${String(nseError).slice(0, 80)}`;
    }

    // Only the F&O lists are used; storing just those keeps each day small
    // (MongoDB free tier is 512 MB).
    const scanEntry = {
      time,
      market: source === "upstox" ? "Upstox backup" : "NSE",
      source,
      sourceNote,
      missing: missing.slice(0, 20), // F&O stocks without a price: shown in the app
      timestamp: new Date().toISOString(),
      gainers: { FOSec: gainers?.FOSec },
      losers: { FOSec: source === "upstox" ? { data: losers.FOSec.data.slice(0, 25) } : losers?.FOSec },
    };

    day.scans.push(scanEntry);
    day.scans.sort((a, b) => a.time.localeCompare(b.time));

    // Each scan is independent: decide on its own snapshot only.
    const exclude = EXCLUDE_EARLIER_PICKS
      ? slotPicks(day.scans, time).map((p) => p.symbol)
      : [];
    // Quick news check now (results / ex-dates / announcements / ban list),
    // falling back to the saved morning brief per list. The pick reads the
    // same fields as before; only the warning flags get fresher.
    const news = await scanNews({ live: source === "nse" }).catch((e) => { console.error("News check failed:", e.message); return null; });
    scanEntry.newsCheck = news?.check || { at: new Date().toISOString(), source: "none", errors: ["news check failed"] };
    // the 09:28 preview decides about the traded-value minimum (as tested),
    // unless it ran on incomplete prices or at another time
    const lk = day.likely;
    const noTrade = lk?.for === time && lk.at >= "09:27" && lk.at < time && lk.coverage?.loaded >= lk.coverage?.total * 0.8 ? lk.lowTraded || null : null;
    const recs = await buildRecommendations(source === "upstox" ? { ...scanEntry, losers } : scanEntry, { exclude, cfg: SLOT_STRATEGIES[time] || STRATEGY, news, features, scanTime: time, noTrade });
    if (PICK_TIMES.includes(time)) {
      // A slot scan can run late (retries, catch-up after a restart): the
      // 10-minute entry window starts when the pick is actually made.
      const [h, m] = indiaTime().split(":").map(Number);
      const [sh, sm] = time.split(":").map(Number);
      const lateMins = Math.max(0, h * 60 + m - (sh * 60 + sm));
      recs.topPicks.forEach((p) => {
        p.pickTime = time;
        p.scannedAt = indiaTime();
        p.lateMins = lateMins;
        const hm = (t) => `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
        if (p.trade) {
          p.trade.checkFrom = hm(h * 60 + m + (p.trade.checkFromMins ?? 2));
          p.trade.checkBy = hm(h * 60 + m + (p.trade.checkByMins ?? 3));
        }
      });
    }
    // Risk flags (events today). Flags only warn: the tested rules are not changed.
    recs.topPicks.forEach((p) => {
      p.flags = flagsFor(p.symbol, news, { horizonDays: 0 });
      p.source = source;
      p.newsCheck = scanEntry.newsCheck;
    });
    // Manual scans (other times) show in History but not on the dashboard
    scanEntry.recommendations = recs;
    // Dashboard shows today's slot picks (max 2)
    day.recommendations = { topPicks: slotPicks(day.scans) };
    if (day.failed?.[time]) delete day.failed[time];

    if (token !== scanToken) throw new Error("abandoned scan attempt (timed out)");
    await saveToday(day);
    return day;
  } finally {
    scanning = false;
  }
}

// Cron schedules: weekdays only (NSE is closed on weekends)
for (const time of scanTimes) {
  const [hour, minute] = time.split(":");
  cron.schedule(
    `${minute} ${hour} * * 1-5`,
    async () => { if (await closedToday()) return; loggedScan(time, "schedule").catch(console.error); },
    { timezone: "Asia/Kolkata" }
  );
}

// NSE trading holidays, refreshed 08:45 on weekdays (and at start-up)
cron.schedule("45 8 * * 1-5", () => logJob("holidays", "schedule", () => refreshHolidays().then((l) => `${l.length} NSE holidays saved`))
  .catch((e) => console.error("[holidays]", e.message)), { timezone: "Asia/Kolkata" });
setTimeout(() => refreshHolidays().catch(() => {}), 45000);
// 09:20: say in the job log whether today is a trading day
cron.schedule("20 9 * * 1-5", async () => {
  const st = await marketStatus().catch((e) => ({ open: true, reason: `check failed: ${e.message}` }));
  if (st.open) logNote("market check", "schedule", `open (${st.reason})`).catch(() => {});
  else await closedToday();
}, { timezone: "Asia/Kolkata" });

const noPrice = (list) => (list?.length ? `; NO PRICE for ${list.slice(0, 8).join(", ")}${list.length > 8 ? ` and ${list.length - 8} more` : ""}` : "");

// Previous closes for the Upstox backup scan (Upstox only, ~30 s), 08:50 IST.
cron.schedule("50 8 * * 1-5", () => logJob("prev closes", "schedule", async () => {
  const c = await prefetchPrevCloses(undefined, { all: true }), none = (await fnoUniverse()).filter((s) => !c[s]);
  return `${Object.keys(c).length} F&O previous closes saved (share IDs: ${isinSource()})${noPrice(none)}`;
}).catch((e) => console.error("[prev closes]", e.message)), { timezone: "Asia/Kolkata" });

// First pass over all F&O stocks (Upstox), 09:20, so that 09:28 and 09:30 need
// only the falling ones. May wait until 09:27 if Upstox refuses.
cron.schedule("5 20 9 * * 1-5", async () => {
  if (await closedToday()) return;
  logJob("first pass", "schedule", async () => {
    const date = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
    const r = await firstPass(date, 9 * 60 + 20, Date.parse(`${date}T09:27:00+05:30`));
    if (r.loaded < r.total * 0.8) alertNow("prices", "Prices are loading slowly", `Only ${r.loaded} of ${r.total} stocks at 9:20. The app tries again at 9:28.`);
    return `${r.loaded}/${r.total} F&O stocks, ${r.near} falling${r.refused ? `, refused ${r.refused}x` : ""}${noPrice(r.missing)}`;
  }).catch((e) => console.error("[first pass]", e.message));
}, { timezone: "Asia/Kolkata" });

// ---- Likely pick (09:28) -------------------------------------------------------
// Two minutes before the 09:30 scan, run the same rules on the prices so far
// and save the top 3 candidates, so the user can open the order screen early.
// Only a preview: the 09:30 scan decides (price, stop, entry rule). No alerts.
let likelyAt = null;
async function runLikely(time = "09:30") {
  const date = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
  const now = indiaTime();
  const nowMin = Number(now.slice(0, 2)) * 60 + Number(now.slice(3, 5));
  // Candidates: NSE's live F&O losers list (top 20), or every F&O stock if
  // NSE is blocked. Ranked on 1-MINUTE prices up to now (at 09:28: the
  // candles to 09:28). backtest/likely_1m_test.js, 4 years: the preview
  // then matches the 09:30 pick on 89% of days (81% with the 09:25 5-minute
  // candle), routine result about the same (+90% vs +89%).
  let symbols = null, source = "nse";
  if (Date.now() - nseBlockedAt > 15 * 60000) {
    const l = await withTimeout(withBrowserJob(() => fetchLosers()), 45000, "NSE losers list").catch(() => null);
    const list = (l?.FOSec?.data || []).map((x) => x.symbol).filter(Boolean);
    if (list.length) symbols = list;
  }
  let skipped = 0; // stocks left out because they were not falling at 09:20
  if (!symbols) {
    const all = await fnoUniverse(), only = await watchList(date);
    symbols = only || all;
    skipped = all.length - symbols.length;
    source = "upstox";
  }
  const u = await oneMinuteLosers(symbols, date, nowMin);
  const news = await (source === "nse" ? withBrowserJob(() => scanNews()) : scanNews({ live: false })).catch(() => null);
  const cfg = { ...(SLOT_STRATEGIES[time] || STRATEGY), picks: 3 };
  const recs = await buildRecommendations({ losers: u.losers }, { cfg, news, features: u.features });
  const sl = cfg.slPct ?? 1;
  const candidates = (recs.topPicks || []).map((p) => {
    const f = u.features.get(p.symbol) || {};
    const price = f.ltp ?? p.entry;
    return {
      symbol: p.symbol, changePct: Number(p.currentChange.toFixed(2)), newsBasis: p.newsBasis ?? null,
      price, priceAt: f.priceAt || now,
      stopPct: sl, stopPrice: Math.round(price * (1 + sl / 100) * 20) / 20,
      recent10mCr: f.recent10mCr ?? null, turnoverCr: f.turnoverCr != null ? Number(f.turnoverCr.toFixed(1)) : null,
    };
  });
  const day = await getToday();
  // if many stocks failed to load (Upstox throttling), say so on the card
  const coverage = { loaded: u.loaded + skipped, total: symbols.length + skipped };
  if (source === "upstox" && u.loaded) await savePreviewMoves(date, u.features).catch((e) => console.error("[watch]", e.message));
  day.likely = { for: time, at: now, source, note: recs.note || null, candidates, coverage, lowTraded: recs.lowTraded || null, missing: u.missing.slice(0, 20) };
  await saveToday(day);
  likelyAt = new Date().toISOString();
  const c = day.likely.candidates;
  const behind = (source === "upstox" ? ` [Upstox: ${u.loaded}/${symbols.length} stocks${u.refused ? `, refused ${u.refused}x` : ""}]` : "") + (u.stale.length ? ` (last minute missing for ${u.stale.join(", ")})` : "") + noPrice(u.missing);
  if (coverage.loaded < coverage.total * 0.8) return Promise.reject(new Error(`PRICES NOT LOADED: ${u.loaded} of ${symbols.length} asked${behind}`));
  return c.length ? `likely ${c.map((x) => `${x.symbol} ${x.changePct}%`).join(", ")}${behind}` : `no likely pick: ${recs.note || "-"}`;
}
cron.schedule("28 9 * * 1-5", async () => {
  if (scanning || (await closedToday())) return;
  logJob("likely 09:30", "schedule", () => withTimeout(runLikely("09:30"), 75000, "likely pick")).catch((e) => console.error("[likely]", e.message))
    .then(async () => alertOnce("09:28", istToday(), likelyAlert(await getToday(), indiaTime()))).catch(() => {});
}, { timezone: "Asia/Kolkata" });
app.post("/api/likely", async (_, res, next) => {
  try { res.json({ result: await logJob("likely 09:30", "manual", () => runLikely("09:30")) }); } catch (e) { next(e); }
});

// NSE check before each slot (2026-12-17): at slot-6 min (09:24) open the NSE
// session (where the 403 refusals happen) and keep it open until slot+3, so
// both the 09:28 likely-pick scan and the 09:30 scan reuse it. The result
// picks the data source for both: NSE if it answered, the Upstox backup if it
// was blocked. Only if 09:24 was blocked, check again at slot-3 (09:27): if
// NSE has recovered, both scans go back to NSE. The scans themselves stay at
// their tested times (backtest/scan_time_test.js, early_entry_test.js).
const warmUp = (time, label, holdMs) =>
  logJob(`warm-up ${time}`, "schedule", () => prewarmNse(holdMs).then(() => {
    nseBlockedAt = 0;
    return `${label}: NSE ready - scans use NSE`;
  })).catch((e) => {
    nseBlockedAt = Date.now();
    console.error(`[warm-up ${time}]`, e.message);
    alertNow("nse", "NSE has blocked the app", "This happens often. Prices now come from the Upstox backup and the scan goes on. Nothing to do.");
    logNote(`warm-up ${time}`, "schedule", `${label}: NSE blocked - scans use the Upstox backup`, false).catch(() => {});
  });
for (const time of scanTimes) {
  const [hour, minute] = time.split(":").map(Number);
  const slot = hour * 60 + minute, early = slot - 6, recheck = slot - 3;
  cron.schedule(`${early % 60} ${Math.floor(early / 60)} * * 1-5`, async () => {
    if (await closedToday()) return;
    prefetchPrevCloses().catch((e) => console.error("[prev closes]", e.message));
    warmUp(time, "first check", (slot + 3 - early) * 60000);
  }, { timezone: "Asia/Kolkata" });
  cron.schedule(`${recheck % 60} ${Math.floor(recheck / 60)} * * 1-5`, async () => {
    if (await closedToday()) return;
    if (!nseBlockedAt || Date.now() - nseBlockedAt > 10 * 60000) return; // first check was fine
    warmUp(time, "re-check", (slot + 3 - recheck) * 60000);
  }, { timezone: "Asia/Kolkata" });
}

// Catch-up: if a slot scan is missing a few minutes after its time (the
// process was restarted mid-scan, or every retry failed), run it again,
// still as that slot. Seen on 2026-12-09: the 09:30 scan vanished from the
// log and only a manual scan at 09:33 produced a pick.
for (const time of scanTimes) {
  const [hour, minute] = time.split(":").map(Number);
  for (const after of [3, 7]) {
    const t = hour * 60 + minute + after;
    cron.schedule(
      `${t % 60} ${Math.floor(t / 60)} * * 1-5`,
      async () => {
        if (scanning || slotInFlight.has(time) || (await closedToday())) return;
        const day = await getToday().catch(() => null);
        if (!day || day.scans?.some((s) => s.time === time)) return;
        loggedScan(time, "catch-up").catch((e) => console.error(`[catch-up ${time}]`, e.message));
      },
      { timezone: "Asia/Kolkata" }
    );
  }
}

// 09:12: ready, or what is missing (also "market closed")
cron.schedule("0 12 9 * * 1-5", async () => morningAlert(await closedToday()).catch((e) => console.error("[morning alert]", e.message)), { timezone: "Asia/Kolkata" });
// 09:29:20: the preview did not run at all (restart, or a scan was busy)
cron.schedule("20 29 9 * * 1-5", async () => {
  const day = await getToday().catch(() => null);
  if (day && !day.closed && !day.likely) alertOnce("09:28", istToday(), likelyAlert(day, indiaTime()));
}, { timezone: "Asia/Kolkata" });
// follow the picked stock every minute, 09:33 to 15:20
cron.schedule("10 * 9-15 * * 1-5", () => { const t = indiaTime(); if (t >= "09:33" && t <= "15:25") watchTrade(); }, { timezone: "Asia/Kolkata" });
// 09:32: tell the phone when a stock was sold at 09:29 and the check is still not there
cron.schedule("0 32 9 * * 1-5", async () => {
  const day = await getToday().catch(() => null);
  if (day && !day.closed && !day.scans?.some((s) => s.time === "09:30")) alertCheck("09:30");
}, { timezone: "Asia/Kolkata" });

const pushRoute = (fn) => async (req, res) => {
  try { res.json({ ok: true, ...(await fn(req)) }); } catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : "alerts are not available now" }); }
};
app.get("/api/push/key", pushRoute(async () => ({ key: await publicKey() })));
app.post("/api/push/subscribe", pushRoute((req) => subscribe(req.body)));
app.post("/api/push/unsubscribe", pushRoute((req) => unsubscribe(req.body?.endpoint)));
app.post("/api/push/test", pushRoute((req) => sendTest(req.body?.endpoint)));

app.get("/api/health", (_, res) => res.json({ ok: true, storage: storageKind(), startedAt: serverStartedAt }));
logServerStart().catch(() => {});

// ---- Live track record ---------------------------------------------------------
// 15:20 IST: replay today's picks on the day's candles (fill / stop / 15:15
// exit). Also catches up on recent days at start-up and before each scan,
// because the free host can be asleep at 15:20. Upstox only, no browser.
const runOutcomes = (trigger) =>
  logJob("results", trigger, async () => {
    const done = await evaluateOutcomes();
    return done.length ? done.join("; ") : "nothing to evaluate";
  });
cron.schedule("20 15 * * 1-5", () => runOutcomes("schedule").catch((e) => console.error("Results failed:", e.message)), {
  timezone: "Asia/Kolkata",
});
setTimeout(() => evaluateOutcomes().then((d) => d.length && console.log("[results] caught up:", d.join("; "))).catch(() => {}), 30000);

app.get("/api/results", async (_, res, next) => {
  try {
    res.json(await liveRecord());
  } catch (e) {
    next(e);
  }
});

app.get("/api/status", (_, res) => res.json({ scan: scanState, likelyAt: likelyAt, serverStartedAt: serverStartedAt, now: new Date().toISOString() }));

// Recent job runs (scans, brief, monthly) with trigger, duration and result
app.get("/api/jobs", async (req, res, next) => {
  try {
    res.json({ jobs: await getJobs(Math.min(Number(req.query.limit) || 40, 80)) });
  } catch (e) {
    next(e);
  }
});

// Previous days (scans + picks), newest first
app.get("/api/history", async (req, res, next) => {
  try {
    res.json(await getHistory(Math.min(Number(req.query.limit) || 30, 120)));
  } catch (e) {
    next(e);
  }
});

app.get("/api/day/:date", async (req, res, next) => {
  try {
    const day = await getDay(req.params.date);
    if (!day) return res.status(404).json({ error: "No data for that day" });
    res.json(day);
  } catch (e) {
    next(e);
  }
});

app.post("/api/scan", async (req, res, next) => {
  try {
    const forcedTime = req.body?.time;
    res.json(await loggedScan(forcedTime, "manual"));
  } catch (e) {
    next(e);
  }
});

app.get("/api/scans", async (_, res, next) => {
  try {
    res.json(await getToday());
  } catch (e) {
    next(e);
  }
});

app.get("/api/recommendations", async (_, res, next) => {
  try {
    const day = await getToday();
    res.json(day.recommendations || {});
  } catch (e) {
    next(e);
  }
});

app.delete("/api/today", async (_, res, next) => {
  try {
    res.json(await clearToday());
  } catch (e) {
    next(e);
  }
});

// ---- Monthly "Momentum + Low-Volatility" screener --------------------------
// Runs at 08:30 IST on the first weekday of each month (on the previous
// month's final close); can also be started on demand from the UI.
{
  const [hour, minute] = MONTHLY.runAt.split(":");
  cron.schedule(
    `${minute} ${hour} * * 1-5`,
    () => {
      if (isFirstWeekdayOfMonth()) logJob("monthly", "schedule", () => runMonthly().then(() => "monthly run done"))
        .then(() => alertNow("monthly", "Monthly list is ready", "Open the Monthly tab to see this month's stocks."), (e) => { console.error(e); alertNow("monthly", "Monthly list failed", "Open the More page and look at the job log."); });
    },
    { timezone: "Asia/Kolkata" }
  );
}

app.get("/api/monthly", async (_, res, next) => {
  try {
    const data = await getMonthly();
    // Event flags for the coming week from the latest brief (results,
    // ex-dates, ban list, fresh announcements). Picks themselves unchanged.
    const brief = await getBrief();
    if (data.latest?.picks) {
      data.latest.picks = data.latest.picks.map((p) => ({ ...p, flags: flagsFor(p.symbol, brief, { horizonDays: 7 }) }));
      data.flagsFrom = brief ? { date: brief.date, builtAt: brief.builtAt } : null;
    }
    res.json(data);
  } catch (e) {
    next(e);
  }
});

// ---- Morning brief ------------------------------------------------------------
// Built at 09:10 IST on weekdays (after the 09:00-09:08 pre-open), before the
// 09:30 scan; can be refreshed from the UI.
cron.schedule("10 9 * * 1-5", () => logJob("brief", "schedule", () => buildBrief().then(briefResult)).catch((e) => console.error("Brief failed:", e.message)), {
  timezone: "Asia/Kolkata",
});

const briefResult = (b) => `brief built${b?.newsSource === "BSE" ? ", results and ex-dates from BSE" : ""}${b?.errors?.length ? ` (${b.errors.length} source errors: ${b.errors.map((e) => e.split(":")[0]).join(", ")})` : ""}`;
let briefBuilding = null;
app.get("/api/brief", async (_, res, next) => {
  try {
    const brief = await getBrief();
    res.json({ brief, stale: !brief || brief.date !== istToday(), building: !!briefBuilding });
  } catch (e) {
    next(e);
  }
});

app.post("/api/brief/refresh", async (_, res, next) => {
  try {
    briefBuilding ||= logJob("brief", "manual", () => buildBrief().then((b) => ({ b, logText: briefResult(b) })))
      .then((r) => r.b)
      .finally(() => (briefBuilding = null));
    const brief = await briefBuilding;
    res.json({ brief, stale: false, building: false });
  } catch (e) {
    next(e);
  }
});

app.post("/api/monthly/run", (_, res) => {
  if (!getMonthlyStatus().running) logJob("monthly", "manual", () => runMonthly().then(() => "monthly run done")).catch(console.error); // background (~2-3 min)
  res.json(getMonthlyStatus());
});

// ---- External scheduler triggers (cron-job.org etc.) -------------------------
// Free hosts (e.g. Render) sleep when idle, so the in-process cron above can
// miss its times. An outside scheduler calls these URLs instead:
//   GET /api/cron/<job>?key=<CRON_SECRET>
// jobs: wake, brief, scan-0930, scan-1300, monthly
// The request is answered at once (202) and the job runs in the background,
// so a cold start cannot time the caller out. Jobs already done today are
// skipped, so the in-process cron and the outside scheduler never clash.
const CRON_SECRET = process.env.CRON_SECRET || "";
const istNowParts = () => {
  const d = new Date(Date.now() + 19800000);
  return { date: d.toISOString().slice(0, 10), weekday: d.getUTCDay() };
};
const isWeekday = () => ![0, 6].includes(istNowParts().weekday);

const scanJob = (time) => async () => {
  if (!isWeekday()) return "skipped: weekend";
  const closed = await closedToday();
  if (closed) return `skipped: ${closed}`;
  const day = await getToday();
  if (day.scans?.some((s) => s.time === time)) return `skipped: ${time} scan already done today`;
  const after = await runScanWithRetry(time).finally(() => alertCheck(time));
  const ps = after.scans.find((x) => x.time === time)?.recommendations?.topPicks || [];
  return `${time} scan done: ${ps.length ? `pick ${ps.map((p) => `${p.symbol} @ ${p.entry}`).join(", ")}` : "no pick"}`;
};

const cronJobs = {
  wake: async () => "awake",
  brief: async () => {
    if (!isWeekday()) return "skipped: weekend";
    const b = await getBrief();
    const builtIst = b?.builtAt ? new Date(new Date(b.builtAt).getTime() + 19800000).toISOString() : "";
    if (b?.date === istToday() && builtIst.slice(11, 16) >= "09:05") return "skipped: today's brief already built";
    return briefResult(await buildBrief());
  },
  "scan-0930": scanJob("09:30"),
  results: async () => {
    const done = await evaluateOutcomes();
    return done.length ? done.join("; ") : "nothing to evaluate";
  },
  monthly: async (q) => {
    if (q.force !== "1" && !isFirstWeekdayOfMonth()) return "skipped: not the first weekday of the month";
    const m = await getMonthly();
    const prevMonth = new Date(Date.now() + 19800000);
    prevMonth.setUTCDate(0); // last day of previous month
    if (q.force !== "1" && m.latest?.official && m.latest.month === prevMonth.toISOString().slice(0, 7)) return "skipped: this month's run already done";
    await runMonthly();
    return "monthly run done";
  },
};

const sameSecret = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// News collected on the user's PC (scripts/send-news.js); key checked above.
app.post("/api/news/import", async (req, res) => {
  try {
    res.json({ ok: true, saved: await logJob("news", "PC", () => importNews(req.body)) });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

app.all("/api/cron/:job", (req, res) => {
  if (!CRON_SECRET) return res.status(503).json({ error: "CRON_SECRET is not set on the server" });
  if (!sameSecret(req.query.key || req.get("x-cron-key") || "", CRON_SECRET)) return res.status(401).json({ error: "unauthorized" });
  const job = cronJobs[req.params.job];
  if (!job) return res.status(404).json({ error: `unknown job; use one of: ${Object.keys(cronJobs).join(", ")}` });
  res.status(202).json({ ok: true, job: req.params.job, accepted: new Date().toISOString() });
  const label = { "scan-0930": "scan 09:30", "scan-1300": "scan 13:00" }[req.params.job] || req.params.job;
  Promise.resolve()
    .then(() => (req.params.job === "wake" ? job(req.query) : logJob(label, "external", () => job(req.query))))
    .then((r) => console.log(`[cron] ${req.params.job}: ${r}`))
    .catch((e) => console.error(`[cron] ${req.params.job} failed:`, e.message));
});

const port = process.env.PORT || 8080;
app.listen(port, () => console.log(`Scanner API listening on port ${port}`));
