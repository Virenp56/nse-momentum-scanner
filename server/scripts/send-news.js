// scripts/send-news.js
// Runs on the user's PC (Windows task "NSE Scanner News": weekday
// mornings and every evening at 20:00, which covers the next morning).
// NSE and BSE refuse the Render server but not this PC, so the PC collects
// results dates, ex-dates, announcements, the F&O ban list and NSE's holiday
// list and sends them to the server. Needs CRON_SECRET in server/.env (the
// same value as on Render). One line per run goes to data/send-news.log.
//   node scripts/send-news.js          collect and send
//   node scripts/send-news.js --dry    collect only

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
dotenv.config({ path: path.join(ROOT, ".env"), quiet: true });
const { collectNews } = await import("../src/pcNews.js");

const SERVER = process.env.NEWS_SERVER || "https://nse-momentum-scanner.onrender.com";
const LOG = path.join(ROOT, "data", "send-news.log");
const say = (text) => {
  const line = `${new Date(Date.now() + 19800000).toISOString().slice(0, 19).replace("T", " ")} ${text}`;
  console.log(line);
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    const old = fs.existsSync(LOG) ? fs.readFileSync(LOG, "utf8").split("\n").filter(Boolean).slice(-199) : [];
    fs.writeFileSync(LOG, [...old, line].join("\n") + "\n");
  } catch { /* the log is only for information */ }
};
// never hang in the background
setTimeout(() => { say("FAILED: took over 5 minutes"); process.exit(1); }, 300000).unref();

try {
  const key = process.env.CRON_SECRET;
  if (!key) throw new Error("CRON_SECRET is missing in server/.env");
  // right after the PC starts the network may not be ready: three tries
  let news;
  for (let i = 1; ; i++) {
    news = await collectNews();
    if ((news.meetings && news.actions) || i === 3) break;
    await new Promise((r) => setTimeout(r, 20000));
  }
  const n = (x) => (x ? x.length : "failed");
  const summary = `${news.source || "no source"}: results/meetings ${n(news.meetings)}, ex-dates ${n(news.actions)}, announcements ${n(news.announcements)}, holidays ${n(news.holidays)}, ban list ${news.ban ? news.ban.symbols.length : "failed"}`;
  if (process.argv.includes("--dry")) say(`dry run, not sent. ${summary}`);
  else {
    let last;
    for (let i = 1; i <= 3; i++) {
      try {
        const res = await fetch(`${SERVER}/api/news/import`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-cron-key": key },
          body: JSON.stringify(news),
          signal: AbortSignal.timeout(60000), // a sleeping server needs ~50 s
        });
        const text = (await res.text()).slice(0, 200);
        if (!res.ok) throw new Error(`server answered HTTP ${res.status} ${text}`);
        last = null;
        say(`sent. ${summary}`);
        break;
      } catch (e) {
        last = e;
        if (i < 3) await new Promise((r) => setTimeout(r, 10000));
      }
    }
    if (last) throw last;
  }
  if (news.errors.length) say(`  source errors: ${news.errors.join(" | ")}`);
  process.exitCode = news.meetings && news.actions ? 0 : 1;
} catch (e) {
  say(`FAILED: ${e.message}`);
  process.exitCode = 1;
}
setTimeout(() => process.exit(), 500);
