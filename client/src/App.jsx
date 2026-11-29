// src/App.jsx
import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { Empty, Recommendation } from './components';
import { Calculator } from './Calculator';

export const NSE_SCAN_TIMES = [
  "09:45", "10:00", "10:15", "10:30", "10:45",
  "12:45", "13:00", "13:15", "13:30", "13:45"
];

const clock = () =>
  new Date().toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

function nextScan(scans) {
  return NSE_SCAN_TIMES.find((time) => !scans.some((scan) => scan.time === time)) || 'Complete';
}

export default function App() {
  const [day, setDay] = useState(null);
  const [recommendations, setRecommendations] = useState({});
  const [page, setPage] = useState('home');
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

  const next = nextScan(day?.scans || []);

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
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <button className="icon-button" onClick={refresh} aria-label="Refresh">
            ↻
          </button>
        </div>
      </header>

      <nav>
        <button className={page === 'home' ? 'active' : ''} onClick={() => setPage('home')}>
          Dashboard
        </button>
        <button className={page === 'history' ? 'active' : ''} onClick={() => setPage('history')}>
          History
        </button>
        <button className={page === 'calc' ? 'active' : ''} onClick={() => setPage('calc')}>
          Calculator
        </button>
        <button className={page === 'settings' ? 'active' : ''} onClick={() => setPage('settings')}>
          Settings
        </button>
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

      {loading ? (
        <div className="loading">Loading market workspace…</div>
      ) : page === 'home' ? (
        <Dashboard
          day={day}
          recommendations={recommendations}
          time={time}
          next={next}
        />
      ) : page === 'history' ? (
        <History scans={day?.scans || []} />
      ) : page === 'calc' ? (
        <Calculator />
      ) : (
        <Settings
          busy={busy}
          manualScan={manualScan}
          analyse={analyse}
          exportJson={exportJson}
          clear={clear}
        />
      )}

      <footer>
        Confidence reflects observed momentum from collected scans — it is not a prediction or trading advice.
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
            <div className="strategy-step">
              <span className="step-badge">09:45 AM</span>
              <h4>1. Observation</h4>
              <p>Do <b>not</b> buy immediately. Let the opening noise settle and record baseline VWAP.</p>
            </div>
            <div className="strategy-step highlight">
              <span className="step-badge green">10:30 AM</span>
              <h4>2. Primary Entry</h4>
              <p>Execute entry on top picks with <b>Streak ≥ 2</b> that hold above VWAP. Use the Target and SL shown on each card (volatility-adjusted, 1:2 risk-reward).</p>
            </div>
            <div className="strategy-step danger">
              <span className="step-badge red">13:00 / 1:00 PM</span>
              <h4>3. Trailing & Exit</h4>
              <p><b>No fresh entries.</b> Trail stop-loss to entry price. Close MIS positions before 3:15 PM.</p>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function Dashboard({ day, recommendations, time, next }) {
  const scanCount = NSE_SCAN_TIMES.filter((scheduledTime) =>
    day?.scans?.some((scan) => scan.time === scheduledTime)
  ).length;

  const picks = Array.isArray(recommendations?.topPicks)
    ? recommendations.topPicks.slice(0, 3)
    : Array.isArray(recommendations?.foTop3)
    ? recommendations.foTop3.slice(0, 3)
    : [];

  return (
    <>
      <div className="dashboard-top-row">
        <section className="status-grid">
          <div className="card market">
            <span className="label">MARKET STATUS</span>
            <strong>{scanCount ? 'Tracking live (NSE)' : 'Waiting for session scan'}</strong>
            <span className="market-time">IST · {time}</span>
          </div>
          <div className="card market">
            <span className="label">NEXT SCAN</span>
            <strong>{next}</strong>
            <span className="market-time">
              {next === 'Complete' ? 'Session run complete' : 'Scheduled automatically'}
            </span>
          </div>
        </section>

        <section className="card progress">
          <div className="section-heading">
            <div>
              <h2>NSE Scan Progress</h2>
              <span>{day?.date || 'Today'}</span>
            </div>
            <b>
              {scanCount}/{NSE_SCAN_TIMES.length}
            </b>
          </div>
          <div className="scan-steps">
            {NSE_SCAN_TIMES.map((t) => {
              const scan = day?.scans?.find((item) => item.time === t);
              return (
                <div key={t} className={scan ? 'done' : ''}>
                  <i>{scan ? '✓' : '·'}</i>
                  <span>{t}</span>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      <StrategyGuide />

      <section className="card recommendations">
        <div className="section-heading">
          <div>
            <h2>F&amp;O Top 3</h2>
            <span>Filtered by Quantitative Rules</span>
          </div>
          <span className="tag fo-tag">Zero Circuit Risk</span>
        </div>

        <div className="recommend-grid" style={{ marginTop: '14px' }}>
          {picks.length > 0 ? (
            picks.map((item) => <Recommendation key={`rec-${item.symbol}`} item={item} />)
          ) : (
            <Empty text="No NSE recommendations analyzed yet." />
          )}
        </div>
      </section>
    </>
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
  const isScheduled = NSE_SCAN_TIMES.includes(activeScan?.time);
  const recs = activeScan?.recommendations || {};
  const picks = Array.isArray(recs.topPicks)
    ? recs.topPicks.slice(0, 3)
    : Array.isArray(recs.foTop3)
    ? recs.foTop3.slice(0, 3)
    : [];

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
                <b>{activeScan.time} IST</b> {isScheduled ? '(F&O Top 3)' : '(Manual Scan)'}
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
              <Empty text={`No picks analyzed for ${activeScan.time}.`} />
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
