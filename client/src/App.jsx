// src/App.jsx
import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { Empty, Recommendation } from './components';
import { Calculator } from './Calculator';
import { Monthly } from './Monthly';
import { Brief } from './Brief';
import { Today } from './Today';

// Keep in sync with server/src/strategyConfig.js
// Two scans a day, one F&O pick each (09:30 and 13:00)
export const NSE_SCAN_TIMES = ["09:30", "13:00"];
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

  const manualScan = async () => {
    setBusy(true);
    setScanStatus('Fetching live NSE market data…');
    setError('');
    try {
      await api.post('/scan', {});
      setScanStatus('Running technical evaluation & RSI/EMA…');
      await refresh();
    } catch (e) {
      setError(e.response?.data?.error || 'Scan failed.');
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
        />
      ) : page === 'history' ? (
        <History scans={day?.scans || []} />
      ) : (
        <>
          <Settings
            busy={busy}
            manualScan={manualScan}
            analyse={analyse}
            exportJson={exportJson}
            clear={clear}
          />
          <Calculator />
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
              <span className="step-badge green">9:10 → 9:30 AM</span>
              <h4>1. News, then the opening loser</h4>
              <p>9:10: the morning brief gathers results dates, ex-dates and announcements. 9:30: <b>SHORT</b> the biggest F&amp;O loser down 3–9.5% (≥ ₹5 Cr traded), <b>preferring stocks whose results came out today or yesterday</b> and skipping stocks with an ex-date today. Enter right away: the edge is gone by 9:45.</p>
            </div>
            <div className="strategy-step highlight">
              <span className="step-badge green">1:00 PM</span>
              <h4>2. Results-driven afternoon short</h4>
              <p>Second, independent pick: <b>SHORT</b> the biggest F&amp;O loser down 3–9.5% <b>whose results came out today or yesterday</b> and that trades below VWAP. Stop 1.5%, hold to 3:15 PM. No such stock means no 1 PM pick.</p>
            </div>
            <div className="strategy-step highlight">
              <span className="step-badge green">During the day</span>
              <h4>3. Stop only, no target</h4>
              <p>Stop-loss above entry (0.75% at 9:30, 1.5% at 1 PM). No profit target: winners are held, not cut early.</p>
            </div>
            <div className="strategy-step danger">
              <span className="step-badge red">3:15 PM</span>
              <h4>4. Exit</h4>
              <p>Buy back by 3:15 PM if the stop was not hit. Days with no stock down 3–9.5% have no pick. Paper-trade first and check your 9:30 fill prices.</p>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function History({ scans }) {
  const visibleScans = scans.filter((s) => !s.market || s.market === 'NSE');
  const [selectedTime, setSelectedTime] = useState(visibleScans[0]?.time || null);

  useEffect(() => {
    if (visibleScans.length > 0 && !visibleScans.some((s) => s.time === selectedTime)) {
      setSelectedTime(visibleScans[visibleScans.length - 1].time);
    }
  }, [visibleScans, selectedTime]);

  if (!visibleScans || visibleScans.length === 0) {
    return (
      <section className="card history-card">
        <div className="section-heading">
          <div>
            <h2>NSE Scan History</h2>
            <span>Historical time-slot snapshots</span>
          </div>
        </div>
        <Empty text="No NSE scans recorded yet today." />
      </section>
    );
  }

  const activeScan = visibleScans.find((s) => s.time === selectedTime) || visibleScans[visibleScans.length - 1];
  const isPickSlot = PICK_TIMES.includes(activeScan?.time);
  const recs = activeScan?.recommendations || {};
  const picks = Array.isArray(recs.topPicks) ? recs.topPicks.slice(0, 3) : [];
  const slotLabel = isPickSlot ? '(Pick slot)' : '(Manual preview)';

  return (
    <section className="card history-card">
      <div className="section-heading">
        <div>
          <h2>NSE Scan History</h2>
          <span>View recommendations generated at each time slot</span>
        </div>
        <span className="history-badge">{visibleScans.length} Scans Saved</span>
      </div>

      <div className="time-chips-container">
        <label className="time-chips-label">SELECT NSE TIME SLOT:</label>
        <div className="time-chips">
          {visibleScans.map((scan) => {
            const isCron = NSE_SCAN_TIMES.includes(scan.time);
            return (
              <button
                key={scan.time}
                className={`chip ${scan.time === activeScan?.time ? 'active' : ''}`}
                onClick={() => setSelectedTime(scan.time)}
              >
                <span>{scan.time}</span>
                {!isCron && <span className="manual-chip-tag">Manual</span>}
                {scan.time === activeScan?.time && <i className="chip-dot" />}
              </button>
            );
          })}
        </div>
      </div>

      {activeScan && (
        <div className="history-details">
          <div className="history-timestamp-bar">
            <div>
              <span className="label">EVALUATED TIME SLOT</span>
              <h3>
                <b>{activeScan.time} IST</b> {slotLabel}
              </h3>
            </div>
            <span className="history-time-meta">
              Captured: {new Date(activeScan.timestamp).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
            </span>
          </div>

          <div className="recommend-grid">
            {picks.length > 0 ? (
              picks.map((item) => (
                <Recommendation key={`hist-${item.symbol}-${activeScan.time}`} item={item} />
              ))
            ) : (
              <Empty text={recs.note || `No stock passed the rules at ${activeScan.time}.`} />
            )}
          </div>
        </div>
      )}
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
