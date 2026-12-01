// src/index.js
import "dotenv/config";
import express from "express";
import cors from "cors";
import cron from "node-cron";
import { fetchGainers, fetchLosers } from "./nse.js";
import { getToday, saveToday, clearToday } from "./storage.js";
import { buildRecommendations } from "./recommendations.js";
import {
  runMonthly,
  getMonthly,
  getMonthlyStatus,
  isFirstWeekdayOfMonth,
} from "./monthly.js";
import { MONTHLY } from "./strategyConfig.js";
import { buildBrief, getBrief, getTodaysBrief, flagsFor, istToday } from "./brief.js";

const app = express();
app.use(cors({ origin: process.env.CLIENT_ORIGIN?.split(",") || "*" }));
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

async function runScan(forcedTime) {
  if (scanning) throw new Error("A scan is already in progress.");
  scanning = true;
  try {
    const time = forcedTime || indiaTime();
    const day = await getToday();

    // Replace previous scan for the same minute to allow manual re-scanning
    day.scans = day.scans.filter((scan) => scan.time !== time);

    const [gainers, losers] = await Promise.all([
      fetchGainers(),
      fetchLosers(),
    ]);

    const scanEntry = {
      time,
      market: "NSE",
      timestamp: new Date().toISOString(),
      gainers,
      losers,
    };

    day.scans.push(scanEntry);
    day.scans.sort((a, b) => a.time.localeCompare(b.time));

    // Each scan is independent: decide on its own snapshot only.
    const exclude = EXCLUDE_EARLIER_PICKS
      ? slotPicks(day.scans, time).map((p) => p.symbol)
      : [];
    const recs = await buildRecommendations(scanEntry, { exclude, cfg: SLOT_STRATEGIES[time] || STRATEGY });
    if (PICK_TIMES.includes(time)) {
      recs.topPicks.forEach((p) => (p.pickTime = time));
    }
    // Risk flags from the morning brief (events today). Flags only warn:
    // the tested rules are not changed.
    const brief = await getTodaysBrief().catch(() => null);
    recs.topPicks.forEach((p) => (p.flags = flagsFor(p.symbol, brief, { horizonDays: 0 })));
    // Manual scans (other times) show in History but not on the dashboard
    scanEntry.recommendations = recs;
    // Dashboard shows today's slot picks (max 2)
    day.recommendations = { topPicks: slotPicks(day.scans) };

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
    () => runScan(time).catch(console.error),
    { timezone: "Asia/Kolkata" }
  );
}

app.get("/api/health", (_, res) => res.json({ ok: true }));

app.post("/api/scan", async (req, res, next) => {
  try {
    const forcedTime = req.body?.time;
    res.json(await runScan(forcedTime));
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
      if (isFirstWeekdayOfMonth()) runMonthly().catch(console.error);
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
cron.schedule("10 9 * * 1-5", () => buildBrief().catch((e) => console.error("Brief failed:", e.message)), {
  timezone: "Asia/Kolkata",
});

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
    briefBuilding ||= buildBrief().finally(() => (briefBuilding = null));
    const brief = await briefBuilding;
    res.json({ brief, stale: false, building: false });
  } catch (e) {
    next(e);
  }
});

app.post("/api/monthly/run", (_, res) => {
  if (!getMonthlyStatus().running) runMonthly().catch(console.error); // runs in background (~2-3 min)
  res.json(getMonthlyStatus());
});

const port = process.env.PORT || 8080;
app.listen(port, () => console.log(`Scanner API listening on port ${port}`));
