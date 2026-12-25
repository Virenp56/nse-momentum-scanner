# Running the scanner on Render (free plan)

Render's free plan has two limits that affect this app:

1. **The disk is wiped** when the service restarts or sleeps, so local files are lost.
   The app therefore saves its data (daily scans and picks, monthly runs, the
   morning brief) in **MongoDB Atlas** when `MONGODB_URI` is set.
2. **The service sleeps after ~15 minutes without visitors**, so its built-in
   timers can miss 08:30 / 09:10 / 09:28 / 09:30. An outside scheduler
   (**cron-job.org**) calls the app at those times instead.

Without `MONGODB_URI` the app falls back to local files in `server/data/`
(fine on your own computer).

---

## 1. MongoDB Atlas (free)

1. Sign up at <https://www.mongodb.com/cloud/atlas> and create a **free M0 cluster**
   (region: Mumbai `ap-south-1` is closest).
2. **Database Access** → add a database user with a strong password
   (role: *Read and write to any database*).
3. **Network Access** → add IP address `0.0.0.0/0` (Render's free plan has no
   fixed IP addresses).
4. **Connect → Drivers** → copy the connection string and put a database name
   before the `?`, for example:

   ```
   mongodb+srv://<user>:<password>@<cluster>.mongodb.net/nse_scanner?retryWrites=true&w=majority
   ```

Space used: each trading day is a few tens of KB, so the free 512 MB lasts for
many years.

## 2. Render environment variables

In the Render dashboard → your **API (server) service** → *Environment*, add:

| Key | Value |
|---|---|
| `MONGODB_URI` | the Atlas connection string from step 1 |
| `CRON_SECRET` | a long random string (see below) |
| `TZ` | `Asia/Kolkata` |

Generate a secret on your computer (keep it private, never commit it):

```
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
```

Save, then redeploy. Check `https://<your-api>.onrender.com/api/health`; it should
show `"storage":"mongodb"`.

## 3. cron-job.org (free scheduler)

Sign up at <https://cron-job.org>. In your account settings set the time zone to
**Asia/Kolkata**. Create these jobs (method GET; days **Monday–Friday**):

| Job | URL path | Time (IST) |
|---|---|---|
| Keep awake | `/api/cron/wake` | every 10 minutes, 08:20 → 15:30 |
| Monthly screener | `/api/cron/monthly` | 08:30 |
| Morning brief | `/api/cron/brief` | 09:10 |
| 9:30 pick | `/api/cron/scan-0930` | 09:30 |
| Results | `/api/cron/results` | 15:20 |

Full URL format: `https://<your-api>.onrender.com/api/cron/scan-0930`

Authentication: under *Advanced → Headers* add header `x-cron-key` with your
`CRON_SECRET` value. (Alternatively append `?key=<CRON_SECRET>` to the URL, but
URLs are more likely to end up in logs, so the header is preferred.)

How it behaves:

- Each call is answered immediately (HTTP 202) and the job runs in the background,
  so Render waking up cannot cause a timeout.
- The keep-awake job keeps the service running through market hours (about
  150 hours a month, well inside Render's 750 free hours), so the app's own
  timers also fire on time.
- Jobs that already ran today are skipped, so the app's timer and cron-job.org
  never run the same scan twice. `monthly` only runs on the first weekday of
  a month (add `?force=1` to run it on another day).
- Keep-awake matters most: the 09:28 likely pick runs only on the app's own timer.
- Weekend and NSE holiday scans are skipped.

## 4. Check it works

- `GET /api/health` → `{"ok":true,"storage":"mongodb"}`
- After 09:30 on a trading day, the **Today** tab shows the pick; the
  **History** tab lists it again after any restart.
- cron-job.org shows each run's status code (202 = accepted). Server logs on
  Render show lines like `[cron] scan-0930: 09:30 scan done`.
