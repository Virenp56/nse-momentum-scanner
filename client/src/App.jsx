// src/App.jsx
import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { Empty, Recommendation } from './components';
import { Monthly } from './Monthly';
import { Brief } from './Brief';
import { Today } from './Today';
import { Alerts, renewAlerts } from './Alerts';
import { LiveRecord, OutcomeLine, RoutineResult } from './Outcome';

// Keep in sync with server/src/strategyConfig.js
// One scan a day: the 09:30 F&O pick (the 13:00 slot was dropped 2026-12-17)
export const NSE_SCAN_TIMES = ["09:30"];
export const PICK_TIMES = NSE_SCAN_TIMES;

const clock = () =>
  new Date().toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

// Five tabs: a top bar on wide screens, a bottom bar on phones
const TABS = [
  { id: 'home', label: 'Today', icon: 'M3 12l9-8 9 8M5 10v10h5v-6h4v6h5V10' },
  { id: 'brief', label: 'Brief', icon: 'M12 3v2M12 19v2M5 12H3M21 12h-2M6.3 6.3l1.4 1.4M16.3 16.3l1.4 1.4M6.3 17.7l1.4-1.4M16.3 7.7l1.4-1.4M12 8a4 4 0 100 8 4 4 0 000-8z' },
  { id: 'monthly', label: 'Monthly', icon: 'M4 5h16v15H4zM4 9h16M8 3v4M16 3v4' },
  { id: 'history', label: 'History', icon: 'M3 12a9 9 0 109-9 9 9 0 00-7 3.3M3 4v4h4M12 7v5l3 2' },
  { id: 'more', label: 'More', icon: 'M5 12h.01M12 12h.01M19 12h.01' },
];

function TabIcon({ d }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

function savedPage() {
  try {
    const p = localStorage.getItem('page');
    return TABS.some((t) => t.id === p) ? p : 'home';
  } catch {
    return 'home';
  }
}

export default function App() {
  const [day, setDay] = useState(null);
  const [recommendations, setRecommendations] = useState({});
  const [page, setPageState] = useState(savedPage);
  const setPage = (p) => {
    setPageState(p);
    try { localStorage.setItem('page', p); } catch { /* ignore */ }
    window.scrollTo(0, 0);
  };
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [scanStatus, setScanStatus] = useState('');
  const [error, setError] = useState('');
  const [time, setTime] = useState(clock());
  const [serverScan, setServerScan] = useState(null); // live scan status from the server

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [scans, recs] = await Promise.all([
        api.get('/scans'),
        api.get('/recommendations'),
      ]);
      setDay(scans.data);
      setRecommendations(recs.data);
    } catch (e) {
      setError(e.response?.data?.error || 'Could not connect to the scanner API.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const interval = setInterval(() => {
      setTime(clock());
    }, 1000);
    return () => clearInterval(interval);
  }, [refresh]);

  // Poll the server's scan status: show progress while a scan runs and
  // reload the day as soon as it finishes.
  useEffect(() => {
    let wasRunning = false, stop = false, timer, lastLikely;
    const poll = async () => {
      try {
        const r = await api.get('/status');
        const s = r.data?.scan || null;
        setServerScan(s);
        if (wasRunning && !s?.running) refresh();
        wasRunning = !!s?.running;
        // a new 09:28 likely pick was saved: reload the day to show it
        if (r.data?.likelyAt && r.data.likelyAt !== lastLikely) { if (lastLikely !== undefined) refresh(); lastLikely = r.data.likelyAt; }
        else if (lastLikely === undefined) lastLikely = r.data?.likelyAt || null;
      } catch { /* server asleep or restarting: try again */ }
      if (!stop) timer = setTimeout(poll, document.hidden ? 30000 : wasRunning ? 3000 : 15000);
    };
    poll();
    return () => { stop = true; clearTimeout(timer); };
  }, [refresh]);

  const manualScan = async () => {
    setBusy(true);
    setScanStatus('Fetching live NSE market data…');
    setError('');
    try {
      await api.post('/scan', {});
      setScanStatus('Running technical evaluation & RSI/EMA…');
      await refresh();
    } catch (e) {
      const msg = e.response?.data?.error || 'Scan failed.';
      setError(/already in progress/.test(msg) ? 'A scan is already running on the server. Wait for it to finish (it retries by itself); do not restart the server.' : msg);
    } finally {
      setBusy(false);
      setScanStatus('');
    }
  };

  const analyse = async () => {
    setBusy(true);
    setScanStatus('Running technical evaluation…');
    try {
      const result = await api.get('/recommendations');
      setRecommendations(result.data);
    } catch (e) {
      setError(e.response?.data?.error || 'Analysis failed.');
    } finally {
      setBusy(false);
      setScanStatus('');
    }
  };

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(day, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `market-scans-${day?.date || 'today'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const clear = async () => {
    if (!window.confirm("Clear today's scan data?")) return;
    setBusy(true);
    try {
      setDay((await api.delete('/today')).data);
      setRecommendations({});
    } catch {
      setError('Could not clear today’s data.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="app-shell">
      <header>
        <div>
          <p className="eyebrow">PERSONAL MARKET RESEARCH</p>
          <h1>NSE Momentum <em>Scanner</em></h1>
        </div>
        <button className="icon-button" onClick={refresh} aria-label="Refresh">
          ↻
        </button>
      </header>

      <nav className="top-nav">
        {TABS.map((t) => (
          <button key={t.id} className={page === t.id ? 'active' : ''} onClick={() => setPage(t.id)}>
            {t.label}
          </button>
        ))}
      </nav>

      <nav className="bottom-nav" aria-label="Main">
        {TABS.map((t) => (
          <button key={t.id} className={page === t.id ? 'active' : ''} onClick={() => setPage(t.id)} aria-current={page === t.id ? 'page' : undefined}>
            <TabIcon d={t.icon} />
            <span>{t.label}</span>
          </button>
        ))}
      </nav>

      {busy && (
        <div className="progress-banner">
          <div className="progress-text">
            <span>{scanStatus || 'Processing market scan...'}</span>
            <span className="spinner">◌</span>
          </div>
          <div className="progress-bar-container">
            <div className="progress-bar-fill" />
          </div>
        </div>
      )}

      {error && (
        <div className="alert">
          {error}
          <button onClick={() => setError('')}>×</button>
        </div>
      )}

      {page === 'brief' ? (
        <Brief />
      ) : page === 'monthly' ? (
        <Monthly />
      ) : loading ? (
        <div className="loading">Loading market workspace…</div>
      ) : page === 'home' ? (
        <Today
          day={day}
          recommendations={recommendations}
          time={time}
          scanTimes={NSE_SCAN_TIMES}
          onOpenBrief={() => setPage('brief')}
          guide={<StrategyGuide />}
          serverScan={serverScan}
        />
      ) : page === 'history' ? (
        <History />
      ) : (
        <>
          <Alerts />
          <Settings
            busy={busy || !!serverScan?.running}
            manualScan={manualScan}
            analyse={analyse}
            exportJson={exportJson}
            clear={clear}
          />
          <JobLog />
        </>
      )}

      <footer>
        For personal research and paper trading. Backtest results are not a guarantee and this is not investment advice.
      </footer>
    </main>
  );
}

function StrategyGuide() {
  const [open, setOpen] = useState(false);
  return (
    <section className="card strategy-card">
      <div className="section-heading strategy-toggle" onClick={() => setOpen(!open)}>
        <div>
          <span className="eyebrow strategy-badge">EXECUTION PLAYBOOK</span>
          <h2>NSE Intraday Strategy & Rules</h2>
        </div>
        <button className="collapse-btn">{open ? '▲ Hide' : '▼ View Strategy'}</button>
      </div>

      {open && (
        <div className="strategy-body">
          <div className="strategy-grid">
            <div className="strategy-step highlight">
              <span className="step-badge green">9:10 → 9:28 AM</span>
              <h4>1. News, then the opening loser</h4>
              <p>The morning brief gathers results dates and ex-dates. At 9:28 the app picks one stock to <b>SHORT</b>: the biggest F&amp;O loser down 3–9.5% (no trade that day if it has under ₹50 Cr traded by 9:28), <b>preferring stocks whose results came out today or yesterday</b> and skipping stocks with an ex-date today. It appears a few seconds after 9:28.</p>
            </div>
            <div className="strategy-step highlight">
              <span className="step-badge green">9:29 → 9:31 AM</span>
              <h4>2. Sell at 9:29, check at 9:30</h4>
              <p>Sell the 9:28 pick at <b>market</b> at about 9:29 and place the stop. At 9:30 the app scans again. <b>Same stock</b>: hold. <b>Another stock or none</b>: buy back at about 9:31 and do not take the new one. Tested on 1-minute prices over 4 years: +121.5% over 460 trades with a 1% stop, held to 3:15 PM.</p>
            </div>
            <div className="strategy-step highlight">
              <span className="step-badge green">During the day</span>
              <h4>3. Stop only, no target</h4>
              <p>Stop-loss 1% above your fill. Once the price is 0.75% in your favour, move the stop to your entry price: over 4 years this cut full losses from 49% to 30% of trades for almost the same profit. The tested rule has no profit target: winners are held, not cut early (a 0.5% target lost money in every test).</p>
            </div>
            <div className="strategy-step danger">
              <span className="step-badge red">3:15 PM</span>
              <h4>4. Exit</h4>
              <p>Buy back by 3:15 PM if the stop was not hit. Days with no stock down 3–9.5% have no pick. Paper-trade first and compare your fills with the History tab.</p>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

// Previous days' picks, kept by the server (MongoDB in production)
// Recent scheduled / manual job runs from the server (scans, brief, monthly)
renewAlerts();

function JobLog() {
  const [jobs, setJobs] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    setError('');
    api.get('/jobs?limit=30').then((r) => setJobs(r.data?.jobs || [])).catch((e) => setError(e.message));
  }, []);
  useEffect(load, [load]);
  const when = (iso) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  const by = { schedule: 'auto', external: 'cron-job.org', manual: 'manual', 'catch-up': 'auto catch-up', system: 'server' };
  return (
    <section className="card job-log">
      <div className="section-title">
        <h2>Job log</h2>
        <button className="link-button" onClick={load}>Refresh</button>
      </div>
      {error && <p className="neg">Could not load: {error}</p>}
      {jobs && !jobs.length && <p className="muted">No runs recorded yet.</p>}
      {jobs?.length > 0 && (
        <ul className="job-list">
          {jobs.map((j, i) => (
            <li key={i} className={j.ok ? '' : 'failed'}>
              <div><b>{j.job}</b> <span className="muted">· {by[j.trigger] || j.trigger} · {when(j.start)} IST · {Math.round(j.ms / 1000)}s</span></div>
              <small className={j.ok ? '' : 'neg'}>{j.ok ? j.result : `Failed: ${j.error}`}{j.rssMB ? ` · ${j.rssMB} MB` : ''}</small>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function History() {
  const [days, setDays] = useState(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null);

  useEffect(() => {
    api.get('/history?limit=60')
      .then((r) => { setDays(r.data); setOpen(r.data?.[0]?.date || null); })
      .catch((e) => setError(e.response?.data?.error || 'Could not load history.'));
  }, []);

  const fmt = (v) => (v == null ? '—' : `₹${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);

  return (
    <section className="card history-card">
      <div className="section-heading">
        <div>
          <h2>Pick history</h2>
          <span>Every saved scan day, newest first</span>
        </div>
        {days && <span className="history-badge">{days.length} days</span>}
      </div>
      {error && <div className="alert">{error}</div>}
      {!days && !error && <div className="loading">Loading history…</div>}
      {days && !days.length && <Empty text="No days saved yet. Picks are saved from the first scan onwards." />}
      {days && days.length > 0 && <LiveRecord />}
      <div className="history-days">
        {(days || []).map((d) => (
          <div key={d.date} className={`history-day ${open === d.date ? 'open' : ''}`}>
            <button className="history-day-head" onClick={() => setOpen(open === d.date ? null : d.date)}>
              <b>{new Date(d.date + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' })}</b>
              <span className="muted">
                {d.scans.length
                  ? d.scans.map((s) => `${s.time} ${s.picks.map((p) => p.symbol).join(' + ') || '—'}`).join(' · ')
                  : 'no scans'}
              </span>
              <i>{open === d.date ? '▲' : '▼'}</i>
            </button>
            {open === d.date && (
              <div className="history-day-body">
                {d.routine && <div className="history-slot"><span className="label">Result</span><RoutineResult r={d.routine} /></div>}
                {d.scans.length ? d.scans.map((s) => (
                  <div key={s.time} className="history-slot">
                    <span className="label">{s.time} {NSE_SCAN_TIMES.includes(s.time) ? '' : '(manual)'}</span>
                    {s.picks.length ? s.picks.map((p) => (
                      <div key={p.symbol} className="mini-row">
                        <b>{p.symbol}</b>
                        <span className={p.side === 'sell' ? 'neg' : 'pos'}>{p.side === 'sell' ? 'SHORT' : 'BUY'}</span>
                        <span>entry {fmt(p.entry)}</span>
                        <span>SL {fmt(p.stopLoss)}</span>
                        {p.newsBasis === 'results' && <span className="pill gain">results</span>}
                        {!d.routine && NSE_SCAN_TIMES.includes(s.time) && <OutcomeLine outcome={p.outcome} />}
                      </div>
                    )) : <small className="muted">{s.note || 'No pick.'}</small>}
                  </div>
                )) : <small className="muted">No scans saved for this day.</small>}
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

function Settings({ busy, manualScan, analyse, exportJson, clear }) {
  return (
    <section className="settings">
      <div className="section-title">
        <h2>Settings & tools</h2>
        <span>Manage this device’s market data</span>
      </div>
      <button className="action primary" disabled={busy} onClick={manualScan}>
        <span>◉</span>
        <div>
          <b>{busy ? 'Scanning…' : 'Manual scan'}</b>
          <small>Fetch gainers and losers now</small>
        </div>
        <i>›</i>
      </button>
      <button className="action" disabled={busy} onClick={analyse}>
        <span>✦</span>
        <div>
          <b>Run analysis</b>
          <small>Recalculate momentum scores across candidates</small>
        </div>
        <i>›</i>
      </button>
      <button className="action" onClick={exportJson}>
        <span>↓</span>
        <div>
          <b>Export JSON</b>
          <small>Download today’s raw scan data</small>
        </div>
        <i>›</i>
      </button>
      <button className="action danger" disabled={busy} onClick={clear}>
        <span>⌫</span>
        <div>
          <b>Clear today’s data</b>
          <small>Remove current scans from this device</small>
        </div>
        <i>›</i>
      </button>
    </section>
  );
}
