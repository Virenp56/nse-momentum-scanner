# NSE Momentum Scanner

A personal-use dashboard that records NSE top gainers and losers in the first market hour, then ranks observed momentum from multiple scans. It does not place trades or predict future market movement.

## Project layout

- `client/` — React + Vite dashboard, ready for Netlify
- `server/` — Express API, NSE session handling, cron scheduler, and JSON storage, ready for Railway
- `server/data/` — runtime `today.json` and `history.json` files (created automatically)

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
| 09:10 | Morning brief: market data, results dates, ex-dates, announcements |
| 09:30 | Intraday pick 1: F&O loser short, results-driven stocks first |
| 13:00 | Intraday pick 2: results-driven F&O loser short only (often none) |

Rules per slot live in `server/src/strategyConfig.js`. A slot already scanned today is not repeated by the schedulers. Use **Manual scan** for ad-hoc captures.

## News job on a new laptop

NSE and BSE refuse the Render server, so a Windows task on a laptop sends the
results dates and other news on weekdays at 08:50 and 09:15.

1. Install Node.js (LTS) and Git, and clone this repository.
2. Copy `server/.env` from the old laptop (or create it with `CRON_SECRET=` and
   the value from the Render settings). Never commit it.
3. Double-click `setup-news-job.cmd` and wait for the green READY line.

Run it again after moving the project folder. Two laptops may send at the same time.

## Deployment

See **[DEPLOY.md](DEPLOY.md)** for running the API on Render's free plan: MongoDB Atlas for persistent data (`MONGODB_URI`) and cron-job.org to trigger the jobs on time (`CRON_SECRET`). Without `MONGODB_URI` the server stores data in local files under `server/data/`.

The client is a static Vite build: base directory `client`, build command `npm run build`, publish directory `client/dist`, and `VITE_API_URL=https://<your-api>/api`.

## Recommendation scoring

Each candidate is calculated from the scans available that day: appearance consistency (35%), average rank (20%), percentage-change momentum (20%), volume growth (15%), and rank-trend improvement (10%). Gainers create Buy signals; losers use identical evidence and create Sell signals. Missing scans reduce no score artificially—the calculations use the scans that are available.
