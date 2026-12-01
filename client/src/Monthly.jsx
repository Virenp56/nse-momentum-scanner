// src/Monthly.jsx
// Monthly "Momentum + Low-Volatility" screener page (paper trading / research).
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { Empty, Flags } from './components';

const inr = (v, digits = 0) =>
  `₹${Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: digits, minimumFractionDigits: digits })}`;

function readCapital() {
  try {
    const v = Number(localStorage.getItem('monthlyCapital'));
    return v > 0 ? v : 20000;
  } catch {
    return 20000;
  }
}

export function Monthly() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [capital, setCapital] = useState(readCapital);
  const [showRules, setShowRules] = useState(false);
  const poll = useRef(null);

  const load = useCallback(async () => {
    try {
      const res = await api.get('/monthly');
      setData(res.data);
      setError('');
      return res.data;
    } catch (e) {
      setError(e.response?.data?.error || 'Could not load the monthly screener.');
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  const startPolling = useCallback(() => {
    clearInterval(poll.current);
    poll.current = setInterval(async () => {
      const d = await load();
      if (d && !d.status?.running) clearInterval(poll.current);
    }, 3000);
  }, [load]);

  useEffect(() => {
    load().then((d) => d?.status?.running && startPolling());
    return () => clearInterval(poll.current);
  }, [load, startPolling]);

  const run = async () => {
    try {
      await api.post('/monthly/run');
      await load();
      startPolling();
    } catch (e) {
      setError(e.response?.data?.error || 'Could not start the screener.');
    }
  };

  const updateCapital = (v) => {
    const n = Math.max(0, Number(String(v).replace(/[^0-9]/g, '')) || 0);
    setCapital(n);
    try { localStorage.setItem('monthlyCapital', String(n)); } catch { /* ignore */ }
  };

  if (loading) return <div className="loading">Loading monthly screener…</div>;

  const latest = data?.latest;
  const status = data?.status || {};
  const cfg = data?.config || {};
  const picks = latest?.picks || [];
  const slot = picks.length ? capital / picks.length : 0;
  const rows = picks.map((p) => {
    const qty = Math.floor(slot / p.close);
    return { ...p, qty, cost: qty * p.close };
  });
  const invested = rows.reduce((a, r) => a + r.cost, 0);
  const unaffordable = rows.filter((r) => r.qty === 0).length;
  const counts = {
    buy: picks.filter((p) => p.action === 'BUY').length,
    keep: picks.filter((p) => p.action === 'KEEP').length,
  };

  return (
    <div className="monthly">
      {error && <div className="alert">{error}<button onClick={() => setError('')}>×</button></div>}

      <section className="card monthly-head">
        <div className="section-heading">
          <div>
            <span className="eyebrow strategy-badge">MONTHLY · SWING</span>
            <h2>Momentum + Low-Volatility</h2>
            <span>
              {latest
                ? `Ranked on the ${latest.asOf} close · ${latest.scored} of ${latest.universeSize} stocks scored`
                : 'No screener run yet'}
            </span>
          </div>
          <button className="run-button" disabled={status.running} onClick={run}>
            {status.running ? 'Running…' : 'Run now'}
          </button>
        </div>

        {status.running && (
          <div className="progress-banner monthly-progress">
            <div className="progress-text">
              <span>{status.step}{status.total ? ` · ${status.done}/${status.total}` : ''}</span>
              <span className="spinner">◌</span>
            </div>
            <div className="progress-bar-container">
              <div
                className="progress-bar-fill determinate"
                style={{ width: status.total ? `${Math.round((status.done / status.total) * 100)}%` : '15%' }}
              />
            </div>
          </div>
        )}
        {status.error && !status.running && (
          <div className="alert">Last run failed: {status.error}</div>
        )}

        {latest && (
          <div className="monthly-status-grid">
            <div className={`switch-card ${latest.trendOn ? 'on' : 'off'}`}>
              <span className="label">MARKET SWITCH</span>
              <strong>{latest.trendOn ? 'ON · invest in the picks' : 'OFF · hold cash / liquid fund'}</strong>
              <small>
                NIFTY {Number(latest.nifty.close).toLocaleString('en-IN')} is {latest.trendOn ? 'above' : 'below'} its{' '}
                {cfg.trendSma || 200}-day average {Number(latest.nifty.sma).toLocaleString('en-IN')}
              </small>
            </div>
            <div className="switch-card">
              <span className="label">THIS MONTH</span>
              <strong>
                {latest.trendOn
                  ? `${counts.buy} buy · ${counts.keep} keep · ${latest.sells?.length || 0} sell`
                  : `Sell all ${latest.sells?.length || 0} holdings`}
              </strong>
              <small>
                {latest.official
                  ? `Official ${latest.month} rebalance · place orders at the next open`
                  : 'Mid-month preview · the official list is made on the first weekday of next month'}
              </small>
            </div>
          </div>
        )}
        {latest && latest.lastCloseCheck && latest.lastCloseCheck !== 'ok' && (
          <small className="breakeven-note">Note: {latest.lastCloseCheck}.</small>
        )}
      </section>

      {latest?.sells?.length > 0 && (
        <section className="card monthly-sells">
          <div className="section-heading">
            <div>
              <h2>Sell</h2>
              <span>Held last month ({latest.previousMonth}), not in this month's list</span>
            </div>
          </div>
          <div className="sell-chips">
            {latest.sells.map((s) => <span key={s} className="pill loss">{s}</span>)}
          </div>
        </section>
      )}

      <section className="card monthly-picks">
        <div className="section-heading">
          <div>
            <h2>Top {picks.length || cfg.topN || 20} picks</h2>
            <span>Equal amounts in each · {latest?.trendOn === false ? 'watch only while the switch is OFF' : 'buy at the next open'}</span>
          </div>
          <label className="capital-input">
            <span>Capital</span>
            <input
              inputMode="numeric"
              value={capital ? capital.toLocaleString('en-IN') : ''}
              onChange={(e) => updateCapital(e.target.value)}
              aria-label="Capital in rupees"
            />
          </label>
        </div>

        {picks.length ? (
          <>
            <div className="table-wrap">
              <table className="monthly-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Stock</th>
                    <th className="num">Close</th>
                    <th className="num">12m</th>
                    <th className="num">Volatility</th>
                    <th>Action</th>
                    <th className="num">Qty</th>
                    <th className="num">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.symbol}>
                      <td className="muted">{r.rank}</td>
                      <td>
                        <b>{r.symbol}</b>
                        <Flags flags={r.flags} compact />
                      </td>
                      <td className="num">{inr(r.close, 2)}</td>
                      <td className={`num ${r.momentumPct >= 0 ? 'pos' : 'neg'}`}>
                        {r.momentumPct >= 0 ? '+' : ''}{r.momentumPct}%
                      </td>
                      <td className="num">{r.volatilityPct}%</td>
                      <td><span className={`pill ${r.action === 'BUY' ? 'gain' : r.action === 'KEEP' ? 'keep' : ''}`}>{r.action}</span></td>
                      <td className="num">{r.qty || '—'}</td>
                      <td className="num">{r.qty ? inr(r.cost) : <span className="muted">price &gt; slot</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {/* Phones: one card per stock instead of a wide table */}
            <div className="pick-cards">
              {rows.map((r) => (
                <div className="pick-card" key={r.symbol}>
                  <div className="pick-card-top">
                    <span className="muted">#{r.rank}</span>
                    <b>{r.symbol}</b>
                    <span className={`pill ${r.action === 'BUY' ? 'gain' : r.action === 'KEEP' ? 'keep' : ''}`}>{r.action}</span>
                  </div>
                  <div className="pick-card-stats">
                    <span>Close<b>{inr(r.close, 2)}</b></span>
                    <span>12 months<b className={r.momentumPct >= 0 ? 'pos' : 'neg'}>{r.momentumPct >= 0 ? '+' : ''}{r.momentumPct}%</b></span>
                    <span>Volatility<b>{r.volatilityPct}%</b></span>
                    <span>Qty<b>{r.qty || '—'}</b></span>
                    <span>Amount<b>{r.qty ? inr(r.cost) : 'price > slot'}</b></span>
                  </div>
                  <Flags flags={r.flags} />
                </div>
              ))}
            </div>
            {data?.flagsFrom && (
              <small className="breakeven-note">
                Event flags for the next 7 days from the {data.flagsFrom.date} morning brief. They warn only; picks follow the tested rules.
              </small>
            )}
            <div className="monthly-totals">
              <span>Per stock: <b>{inr(slot)}</b></span>
              <span>Invested: <b>{inr(invested)}</b></span>
              <span>Left in cash: <b>{inr(capital - invested)}</b></span>
              {unaffordable > 0 && (
                <span className="warn">
                  {unaffordable} stock{unaffordable > 1 ? 's cost' : ' costs'} more than one slot. With small capital, fewer stocks or more capital works better.
                </span>
              )}
            </div>
          </>
        ) : (
          <Empty text={status.running ? 'Ranking stocks…' : 'No picks yet. Press Run now to rank stocks on the latest close.'} />
        )}
      </section>

      <section className="card strategy-card">
        <div className="section-heading strategy-toggle" onClick={() => setShowRules(!showRules)}>
          <div>
            <span className="eyebrow strategy-badge">HOW IT WORKS</span>
            <h2>Rules, backtest and risks</h2>
          </div>
          <button className="collapse-btn">{showRules ? '▲ Hide' : '▼ View'}</button>
        </div>
        {showRules && (
          <div className="strategy-body monthly-rules">
            <ol>
              <li>Universe: the {cfg.universe || 500} most-traded NSE company shares (no ETFs), priced at least ₹{cfg.minPrice || 20}.</li>
              <li>Score = average rank of 12-month return (skipping the latest month) and calmness (lowest 1-year daily volatility).</li>
              <li>Hold the top {cfg.topN || 20} in equal amounts. Rebalance once a month: sell what left the list, buy what joined, keep the rest.</li>
              <li>Switch: when NIFTY closes below its 200-day average, hold cash or a liquid fund instead of stocks.</li>
            </ol>
            <p>
              <b>Backtest (company shares only, ~0.3% costs per round trip):</b> 2010–2018: 18.6% a year, 16.8% worst drop.
              Unseen 2019–2026: 18.2% a year, 14.1% worst drop. NIFTY 50 over 2019–2026: 11.4% a year, 38.4% worst drop.
            </p>
            <p>
              <b>Risks:</b> past results do not guarantee future ones; losing years happen (−10.8% in 2018); picks can
              crowd into one sector; the switch can miss rebounds; monthly turnover means mostly short-term capital gains tax.
            </p>
            <p className="muted">For research and paper trading only. This is not investment advice.</p>
          </div>
        )}
      </section>
    </div>
  );
}
