// src/index.js
import "dotenv/config";
import express from "express";
import cors from "cors";
import cron from "node-cron";
import { fetchGainers, fetchLosers } from "./nse.js";
import { getToday, saveToday, clearToday } from "./storage.js";
import { buildRecommendations } from "./recommendations.js";

const app = express();
app.use(cors({ origin: process.env.CLIENT_ORIGIN?.split(",") || "*" }));
app.use(express.json());

// NSE scan times (IST)
const scanTimes = [
  // Morning
  "09:45",
  "10:00",
  "10:15",
  "10:30",
  "10:45",
  // Afternoon
  "12:45",
  "13:00",
  "13:15",
  "13:30",
  "13:45",
];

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

    // Ignore any leftover non-NSE scans stored from older versions
    const nseScans = day.scans.filter((s) => !s.market || s.market === "NSE");
    const recs = await buildRecommendations(nseScans);
    scanEntry.recommendations = recs;
    day.recommendations = recs;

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

const port = process.env.PORT || 8080;
app.listen(port, () => console.log(`Scanner API listening on port ${port}`));
