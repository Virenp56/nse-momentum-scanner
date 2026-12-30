# NSE Momentum Scanner: guide for AI assistants

Read this first. It says what the project does, how to set it up, what must not
be broken, and what has already been tested. When this file and the code
disagree, the code is right: correct this file.

## 1. What it is

A personal web app that suggests **one intraday SHORT trade a day** in an NSE
F&O stock, at about 09:28 IST. It never places orders: the owner trades by hand
in their broker's app. It is research, not investment advice.

### The daily routine (all times IST, trading days only)

| Time | What happens |
|---|---|
| 09:28 | The app shows the **likely pick** |
| 09:29 | Owner sells it at MARKET and places a stop-loss buy 1% above the fill |
| 09:30 | The app scans again. **Same stock:** hold |
| 09:31 | **Another stock, or none:** buy back, and do NOT take the new one |
| until 15:15 | Hold, unless the stop or the owner's own target is hit |

Optional: move the stop to the entry price once the trade is +0.75%.

### How the stock is chosen (`server/src/strategyConfig.js`, `STRATEGY`)

1. F&O stocks down between 3% and 9.5% (a stock locked at -10% cannot be shorted).
2. Skip stocks with an ex-date today.
3. Stocks with a results / board meeting today or in the last session go first;
   otherwise the biggest faller.
4. If the chosen stock has traded less than Rs 50 crore so far: **no trade that
   day**. It does not move on to the next stock.

There is also a separate **Monthly** screener (20 stocks, long only, momentum +
low volatility), see `MONTHLY` in the same file.

## 2. How the parts fit together

```
Laptop (task, 08:50 + 09:15 + 20:00) -- news ---> Render: Express API --> MongoDB Atlas
NSE website / Upstox public candles  -- prices ->  (server/)
                                                      ^
Netlify: React app (client/) ------- /api ------------+
cron-job.org: pings the API so the free server stays awake
```

- **API:** Render free plan, deploys automatically from `main`.
- **Website:** Netlify static build of `client/`, deploys from `main`.
- **Prices:** NSE first; if NSE refuses the server, Upstox public candles (no login).
- **News** (results dates, ex-dates, announcements, holidays): NSE and BSE often
  refuse the Render server's address, so a laptop collects it and posts it to
  `/api/news/import`. Without it picks still work, but results stocks are missed.

### Where things are

| Path | Purpose |
|---|---|
| `server/src/index.js` | API routes, schedules, scan flow |
| `server/src/strategyConfig.js` | All trading rules. A change here changes live picks |
| `server/src/recommendations.js` | Turns the losers list into a pick |
| `server/src/upstoxScan.js`, `candles.js` | Losers from Upstox; complete 1-minute candles |
| `server/src/nse.js` | NSE access (Playwright browser), candles, ISIN list |
| `server/src/brief.js`, `bseNews.js`, `pcNews.js` | Morning brief and news |
| `server/src/holidays.js` | Is the market open today |
| `server/src/outcomes.js` | Live record: replays each day after the close |
| `server/src/db.js`, `storage.js`, `jobs.js` | Key-value storage, day records, job log |
| `server/src/push.js`, `client/public/sw.js`, `client/src/Alerts.jsx` | Phone alerts (Web Push): 09:28 pick and 09:30 check, once each. Switched on per device on the More page. Keys and device addresses are in the database (`pushkeys`, `pushsubs`): never print them |
| `server/src/tradeAlerts.js` | More alerts: 09:12 ready / problem / market closed, then target, +0.75%, stop, 15:10 exit and result, from the market price (it cannot see the broker account). Needs the server awake until 15:30: cron-job.org `*/10 8-15 * * 1-5` |
| `server/scripts/` | News job for the laptop and its setup |
| `server/backtest/` | Research scripts. Never used by the live app |
| `client/src/Today.jsx` | 09:28 and 09:30 cards |
| `client/src/TradeCalc.jsx` | Quantity, stop, target, charges |
| `client/src/Outcome.jsx`, `App.jsx` | Live record, History, page layout |

### Schedules (in `index.js`, Asia/Kolkata, weekdays, skipped on NSE holidays where it matters)

08:30 monthly screener (first weekday of the month) · 08:45 holiday list ·
08:50 previous closes · 09:10 brief · 09:16 to 09:17:45 first pass over all F&O
stocks (Upstox) · 09:24 NSE check (again 09:27 if refused) ·
09:28 likely pick · 09:30 scan · 09:33 and 09:37 catch-up if the scan is missing ·
15:20 results.

### Useful API addresses (base: `/api`)

`GET /health` · `/status` · `/jobs?limit=20` (**look here first when something
failed**) · `/recommendations` · `/brief` · `/history` · `/day/YYYY-MM-DD` ·
`/results` · `/monthly`. `POST /news/import` and `/cron/<job>` need the header
`x-cron-key`.

### Stored data

One key-value collection (`kv`). Main keys: `day:YYYY-MM-DD` (`scans`, `likely` =
the 09:28 pick, `routine` = the replayed result), plus the brief, monthly runs,
holidays and the job log. Without `MONGODB_URI` the same data goes to
`server/data/*.json`.

## 3. Set up on a computer

Needs Node.js 20+ (LTS) and Git.

```
git clone https://github.com/Virenp56/nse-momentum-scanner.git
cd nse-momentum-scanner
npm install
npm run install:all
```

Copy `server/.env.example` to `server/.env` and `client/.env.example` to
`client/.env`, then `npm run dev` and open http://localhost:5173 (API on 4000).
Leave `MONGODB_URI` empty for local work, so tests cannot touch live data.

| Setting | Where | Meaning |
|---|---|---|
| `PORT`, `CLIENT_ORIGIN`, `TZ` | server | 4000, website address, `Asia/Kolkata` |
| `MONGODB_URI` | server (Render) | Database. Empty = local files |
| `CRON_SECRET` | server (Render **and** the laptop) | Key for news and cron calls. Must be the same in both |
| `NEWS_SERVER` | laptop, optional | API address for the news job, if it changes |
| `VITE_API_URL` | client (Netlify) | `https://<api>/api` |

### The news job (one Windows laptop)

1. Put the real `CRON_SECRET` in `server/.env`. **The owner does this**, from the
   old laptop or the Render settings.
2. Double-click `setup-news-job.cmd` and wait for the green READY line. It
   installs, creates the task "NSE Scanner News" (Mon-Fri 08:50 and 09:15, every evening 20:00) and
   sends the news once.
3. The laptop must be on, signed in and connected at 20:00 the evening before or
   by 09:10 on trading days (best: both). A missed run starts when it is on again.
   Saved lists are used for up to 4 days.

Log: `server/data/send-news.log`. Run the setup again if the folder is moved.
Hosting from zero (Render, Atlas, cron-job.org): see `DEPLOY.md`.

## 4. Rules for changes

- **Never** print, commit or ask the owner to paste secrets in chat. `.env` is
  git-ignored and must stay so. **This repository is public**: no keys, personal
  details or account data in code, docs or commit messages.
- **Never place trades** or sign in to a broker for the owner.
- **Do not change `STRATEGY` without the owner's yes and a 4-year test.** Live
  code and test must use the same rule.
- **Do not deploy (push to `main`) or restart Render between 08:45 and 09:40 IST**
  on trading days: it can lose the day's pick.
- Render has 512 MB of memory. Run browser work inside `withBrowserJob`, one job
  at a time, and give every network call a timeout (`timedFetch`).
- Scans must finish within seconds. Do not add slow steps between 09:24 and 09:33.
- If an exchange refuses the server, do not disguise it. Use the backup source.
- Upstox limits requests: about 4 per second, 1 month of 5-minute candles per call.
  It also refuses (HTTP 429, "retry after" up to 7 minutes) after a few hundred
  in a short time. So only the 09:16 pass asks for all ~219 stocks; 09:28 and
  09:30 ask only for those already falling (`watchList` in `upstoxScan.js`).
  Give every group of Upstox calls a `deadline`.
  **After a large group of requests the server is blocked for about 10 minutes**
  (24, 28 and 29 Dec 2026). The first pass must therefore end by 09:17:45 and
  nothing else may ask Upstox before 09:28.
  On Render most requests right after a refusal still work: slow down and keep
  trying until the deadline (`pool` in `candles.js`), do not give up at the first
  one (that left 28 Dec 2026 without a 09:28 answer). A laptop behaves differently.
- The app is used on a phone: check at 375 px width.
- The owner prefers short, plain-language answers with the honest result,
  including when an idea does not work.
- Commit messages start with the date and say what was done.

Checks before pushing (there is no automated test suite):

```
node --check server/src/<changed file>.js
npm run build --prefix client
```

Then run the app and look at the changed screen. After a push, `/api/health` shows
a new `startedAt` once Render has restarted (1-3 minutes).

## 5. What has been tested (4 years, Dec 2022 - Dec 2026)

Per-trade percentages added up, 1-minute prices, about 0.1% cost per trade. Past
results only.

| Live routine, 460 trades | Total | Trades won | Worst losing stretch |
|---|---|---|---|
| Hold to 15:15, 1% stop | +121.5% | 40% | -17% |
| Same, stop to entry after +0.75% | +118.1% | 27% | -15% |
| 0.5% target, 1% stop (the calculator's default, owner's choice) | -3.5% | 68% | -18% |

**Helped, and live:** results stocks first · Rs 50 crore minimum · selling at
09:29 instead of after 09:30 · moving the stop to entry after +0.75% (optional).

**Did not help. Do not suggest again without new data:**

- About 180 skip rules: gap, volume, NIFTY, weekday, India VIX, sector, breadth,
  futures/options positions, FII, delivery, moving averages, 1-year low, expiry.
- One model combining 65 facts; AI or profit figures judging results news.
- Chart patterns, support / resistance and indicators (30 Dec 2026,
  `chart_patterns_test.js`: 503 signs, 320 common enough to judge, on 1,741
  falling stocks and the live picks). No more worked than luck gives. The only one
  that beat luck, a broken inverse head and shoulders (avoid), got much weaker when
  the shape was drawn slightly differently, came about 5 times a year among the
  picks and did not beat luck there.
- Five factors from an institutional list (30 Dec 2026, `five_factors_data.js`):
  similar stocks (pairs), RBI / Budget / US Fed days, index changes, max pain and
  option dealers' gamma. 50 signs; none beat luck on the live picks. RBI and Fed days
  were too rare to judge. The best sign, falling much more than similar stocks, gave
  +119% against +111% for the plain biggest faller, but a worst stretch of -33%
  against -25% (F&O list of the time, `five_factors_check.js`): not added.
- Buying one stock a day chosen from its last 7 days of chart (30 Dec 2026,
  `long_7day_test.js`): no rule beat luck in both halves, and one model of 50 facts
  lost 105% (hold) and 127% (0.5% target).
- A 7-day-chart SHORT on days without a live pick (`short_7day_test.js`, learning
  only from earlier days): +85% in 322 trades with today's F&O list, but only +19%
  with the stocks in F&O at the time (-12% in 2026; -16% with the 0.5% target).
- Only stocks down 3-5% (`fall_range_test.js`): held +70% with a -29% worst stretch,
  against +121% and -17% now; with the 0.5% target about 0. Upper limits from 3.5%
  to 7% are no better held; 3-4% with the 0.5% target (+26%) is not supported by
  its neighbours (3-3.75% +7%, 3-4.25% +8%).
- Other minimum falls (2.5% to 6%). Results stocks from 2% looked better, but
  only because the trades they replaced happened to lose.
- Long trades, a second pick, a 13:00 pick (dropped by the owner), other entry
  times, wider or tighter stops, fixed targets, trailing stops.
- Pausing or halving size after losses. Only "half size while 5% or more below
  the best total" helped a little (not built).

**F&O list check (30 Dec 2026, `fo_then_check.js`):** the tests use today's F&O
list, which includes stocks that joined later. The live routine passes: counting
only stocks in F&O at the time, 366 trades made +97% held (+0.265% each, the same
as all 460) and -2.9% with the 0.5% target.

Lower risk comes from **smaller size**: in 1 of 20 reshuffled histories the worst
stretch was -26% of the traded value, which is more than the whole capital at 5x.

### Running a backtest

Main script: `server/backtest/avoid_losers_test.js` (one file per year), then an
`*_eval.js` or `*_test.js` script; each file's header gives its usage. Price data
is saved in `server/backtest/cache` (over 1 GB, not in git). A new computer
downloads it again, which can take hours. Check good results with only the
stocks in F&O at the time (`FO=1` in `short_7day_test.js`). Judge every idea on **both halves**
(before / after Dec 2024) and against luck, never on recent weeks.

## 6. When something goes wrong

| Problem | Look at |
|---|---|
| No pick this morning | `/api/jobs`: "likely 09:30" and "scan 09:30". Often there is simply no stock that fits: expect 9-10 trades a month |
| "No price today for ..." | The stock could not be checked. After a split the share ID (ISIN) changes; IDs come from Upstox's daily list, then NSE's, then the last saved copy (`getIsinMap`). See "share IDs" in the 08:50 "prev closes" log |
| 09:30 answer is late | `/api/jobs`: "first pass", and "refused" in the scan lines (Upstox limit, see section 4) |
| "NSE blocked" in the log | Normal. The Upstox backup takes over. Restarting does not help |
| News is old | `server/data/send-news.log`, then the "news" job in `/api/jobs` |
| News job says HTTP 401 | `CRON_SECRET` differs between the laptop and Render |
| Server slow to answer | The free server was asleep: wait about a minute, check cron-job.org |
| No phone alert | "alert" lines in `/api/jobs`; send a test from the More page; phone battery saving or blocked notifications |
| Market closed message | Weekend or NSE holiday |
