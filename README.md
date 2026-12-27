# NSE Momentum Scanner

A personal-use app that suggests one intraday short trade a day in an NSE F&O stock, at about 09:28 IST, and keeps a live record of the results. It does not place trades. Research only, not investment advice.

**AI assistants and new developers: start with [AGENTS.md](AGENTS.md)** (routine, rules, setup, what was already tested).

## Project layout

- `client/` — React + Vite dashboard, ready for Netlify
- `server/` — Express API, price and news sources, schedules, storage; runs on Render
- `server/backtest/` — research scripts, not used by the live app
- `server/data/` — local data files when no database is set (created automatically)

## Local setup

1. Install Node.js 20+.
2. From the repository root, run `npm install` and then `npm run install:all`.
3. Copy `server/.env.example` to `server/.env` and `client/.env.example` to `client/.env` if you need different URLs.
4. Run `npm run dev`.
5. Open `http://localhost:5173`.

The API runs on port `4000`. NSE calls are made only by the server, which establishes the required NSE cookies and browser-like headers.

## Scheduled jobs

Weekdays, `Asia/Kolkata` time:

| Time | Job |
|---|---|
| 08:30 | Monthly momentum + low-volatility screener (first weekday of the month only) |
| 08:45, 08:50 | NSE holiday list, previous closes |
| 09:10 | Morning brief: market data, results dates, ex-dates, announcements |
| 09:24 | NSE check (again at 09:27 if refused); decides between NSE and the Upstox backup |
| 09:28 | Likely pick |
| 09:30 | Confirming scan (catch-up at 09:33 and 09:37) |
| 15:20 | Results of the day |

Trading rules live in `server/src/strategyConfig.js`. Nothing is scanned on NSE holidays.

## News job on a new laptop

NSE and BSE refuse the Render server, so a Windows task on a laptop sends the
results dates and other news on weekdays at 08:50 and 09:15, and every
evening at 20:00 for the next morning.

1. Install Node.js (LTS) and Git, and clone this repository.
2. Copy `server/.env` from the old laptop (or create it with `CRON_SECRET=` and
   the value from the Render settings). Never commit it.
3. Double-click `setup-news-job.cmd` and wait for the green READY line.

Run it again after moving the project folder. Two laptops may send at the same time.

## Deployment

See **[DEPLOY.md](DEPLOY.md)** for running the API on Render's free plan: MongoDB Atlas for persistent data (`MONGODB_URI`) and cron-job.org to trigger the jobs on time (`CRON_SECRET`). Without `MONGODB_URI` the server stores data in local files under `server/data/`.

The client is a static Vite build: base directory `client`, build command `npm run build`, publish directory `client/dist`, and `VITE_API_URL=https://<your-api>/api`.
