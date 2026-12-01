// src/Brief.jsx
// Morning brief: market context + company events gathered before the picks.
// Structured exchange / market data and raw headlines only (no AI).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from './api';
import { Empty } from './components';

const pct = (v) => (v == null || Number.isNaN(v) ? '—' : `${v >= 0 ? '+' : ''}${Number(v).toFixed(2)}%`);
const tone = (v) => (v == null ? '' : v >= 0 ? 'pos' : 'neg');
const num = (v, d = 2) => (v == null ? '—' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: d }));
const timeIST = (iso) =>
  iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', day: '2-digit', month: 'short' }) : '—';

export function Brief() {
  const [state, setState] = useState({ brief: null, stale: true });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [watch, setWatch] = useState([]);
  const [onlyWatch, setOnlyWatch] = useState(true);
  const [query, setQuery] = useState('');

  const load = useCallback(async () => {
    try {
      const [b, m, r] = await Promise.all([
        api.get('/brief'),
        api.get('/monthly').catch(() => ({ data: null })),
        api.get('/recommendations').catch(() => ({ data: null })),
      ]);
      setState(b.data);
      const syms = new Set([
        ...(m.data?.latest?.picks || []).map((p) => p.symbol),
        ...(r.data?.topPicks || []).map((p) => p.symbol),
      ]);
      setWatch([...syms]);
      setError('');
    } catch (e) {
      setError(e.response?.data?.error || 'Could not load the morning brief.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const refresh = async () => {
    setRefreshing(true);
    try {
      const res = await api.post('/brief/refresh');
      setState(res.data);
      setError('');
    } catch (e) {
      setError(e.response?.data?.error || 'Refreshing the brief failed.');
    } finally {
      setRefreshing(false);
    }
  };

  const b = state.brief;
  const watchSet = useMemo(() => new Set(watch), [watch]);
  const news = useMemo(() => {
    const q = query.trim().toUpperCase();
    return (b?.announcements || [])
      .filter((a) => (onlyWatch && watch.length ? watchSet.has(a.symbol) : true))
      .filter((a) => (q ? a.symbol.includes(q) || (a.subject || '').toUpperCase().includes(q) : true))
      .sort((x, y) => `${y.date} ${y.time}`.localeCompare(`${x.date} ${x.time}`));
  }, [b, onlyWatch, watch, watchSet, query]);

  if (loading) return <div className="loading">Loading morning brief…</div>;

  const meetings = [...(b?.meetings || [])].sort((x, y) => (y.results - x.results) || x.date.localeCompare(y.date));
  const deals = [...(b?.deals || [])].sort((x, y) => y.valueCr - x.valueCr).slice(0, 10);
  const fii = (b?.fiiDii || []).find((r) => /FII|FPI/i.test(r.category));
  const dii = (b?.fiiDii || []).find((r) => /DII/i.test(r.category));

  return (
    <div className="monthly brief">
      {error && <div className="alert">{error}<button onClick={() => setError('')}>×</button></div>}

      <section className="card">
        <div className="section-heading">
          <div>
            <span className="eyebrow strategy-badge">BEFORE THE OPEN</span>
            <h2>Morning Brief</h2>
            <span>
              {b ? `For ${b.date} · built ${timeIST(b.builtAt)} IST · auto-built 09:10 on weekdays` : 'Not built yet'}
            </span>
          </div>
          <button className="run-button" disabled={refreshing} onClick={refresh}>
            {refreshing ? 'Gathering…' : 'Refresh'}
          </button>
        </div>
        {state.stale && b && <div className="alert soft">This brief is from {b.date}. Press Refresh for today.</div>}
        {b?.errors?.length > 0 && <small className="breakeven-note">Some sources failed: {b.errors.join(' · ')}</small>}
        <small className="breakeven-note">
          Context and event warnings only. Picks are not changed by news: a news-based rule could not be tested on past data.
        </small>
      </section>

      {!b ? (
        <section className="card"><Empty text="No brief yet. Press Refresh to gather today's market data and news." /></section>
      ) : (
        <>
          <section className="card">
            <div className="section-heading"><div><h2>Markets</h2><span>Overnight global cues and India</span></div></div>
            <div className="tile-grid">
              {[...(b.india || []), ...(b.global || [])].map((m) => (
                <div className="tile" key={m.name}>
                  <span className="label">{m.name}</span>
                  <b>{num(m.last)}</b>
                  <small className={tone(m.changePct)}>{pct(m.changePct)}</small>
                </div>
              ))}
              {fii && (
                <div className="tile">
                  <span className="label">FII / FPI net ({fii.date})</span>
                  <b className={tone(fii.netCr)}>₹{num(fii.netCr, 0)} Cr</b>
                  <small>DII: <span className={tone(dii?.netCr)}>₹{num(dii?.netCr, 0)} Cr</span></small>
                </div>
              )}
            </div>
          </section>

          <section className="card">
            <div className="section-heading">
              <div>
                <h2>Pre-open movers (F&amp;O)</h2>
                <span>{b.preopen?.isToday ? '09:00–09:08 session today' : `From ${b.preopen?.date || '—'} (today's pre-open not in this brief)`}</span>
              </div>
            </div>
            <div className="two-col">
              {[['Up', b.preopen?.topGainers], ['Down', b.preopen?.topLosers]].map(([label, rows]) => (
                <div key={label}>
                  <span className="label">{label}</span>
                  {(rows || []).map((r) => (
                    <div className="mini-row" key={r.symbol}>
                      <b>{r.symbol}</b><span className={tone(r.changePct)}>{pct(r.changePct)}</span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </section>

          <section className="card">
            <div className="section-heading"><div><h2>Events</h2><span>Results / board meetings (next 10 days), ex-dates, F&amp;O ban</span></div></div>
            <div className="sell-chips">
              <span className="label">F&amp;O ban{b.ban?.forDate ? ` (${b.ban.forDate})` : ''}:</span>
              {(b.ban?.symbols || []).length ? b.ban.symbols.map((s) => <span key={s} className="pill loss">{s}</span>) : <span className="muted">none</span>}
            </div>
            <div className="table-wrap">
              <table className="monthly-table">
                <thead><tr><th>Date</th><th>Stock</th><th>Event</th></tr></thead>
                <tbody>
                  {[...meetings.map((m) => ({ d: m.date, s: m.symbol, e: m.purpose, r: m.results, w: watchSet.has(m.symbol) })),
                    ...(b.actions || []).map((a) => ({ d: a.exDate, s: a.symbol, e: `Ex-date: ${a.subject}`, r: false, w: watchSet.has(a.symbol) }))]
                    .sort((x, y) => (y.w - x.w) || (y.r - x.r) || x.d.localeCompare(y.d))
                    .slice(0, 40)
                    .map((row, i) => (
                      <tr key={i} className={row.w ? 'watched' : ''}>
                        <td className="num">{row.d}</td>
                        <td><b>{row.s}</b>{row.w && <span className="pill keep">your pick</span>}</td>
                        <td>{row.r ? <span className="pill loss">results</span> : null} {row.e}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="card">
            <div className="section-heading"><div><h2>Bulk &amp; block deals</h2><span>Largest by value, last session</span></div></div>
            {deals.length ? (
              <div className="table-wrap">
                <table className="monthly-table">
                  <thead><tr><th>Stock</th><th>Type</th><th>Side</th><th>Client</th><th className="num">Value</th></tr></thead>
                  <tbody>
                    {deals.map((d, i) => (
                      <tr key={i} className={watchSet.has(d.symbol) ? 'watched' : ''}>
                        <td><b>{d.symbol}</b></td><td>{d.type}</td>
                        <td className={d.side === 'BUY' ? 'pos' : 'neg'}>{d.side}</td>
                        <td className="muted">{d.client}</td>
                        <td className="num">₹{num(d.valueCr)} Cr</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <Empty text="No bulk or block deals." />}
          </section>

          <section className="card">
            <div className="section-heading">
              <div>
                <h2>Announcements since the last close</h2>
                <span>{b.announcements?.length || 0} filings from NSE · raw exchange text, no AI</span>
              </div>
              <div className="news-controls">
                <button className={`chip ${onlyWatch ? 'active' : ''}`} onClick={() => setOnlyWatch(!onlyWatch)} disabled={!watch.length}>
                  {onlyWatch && watch.length ? 'Your picks' : 'All stocks'}
                </button>
                <input placeholder="Search symbol or topic" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search announcements" />
              </div>
            </div>
            {news.length ? (
              <div className="news-list">
                {news.slice(0, 60).map((a, i) => (
                  <article key={i} className="news-item">
                    <div className="news-meta">
                      <b>{a.symbol}</b><span className="muted">{a.date} {a.time}</span><span className="pill">{a.subject}</span>
                      {a.link && <a href={a.link} target="_blank" rel="noreferrer">Filing ↗</a>}
                    </div>
                    {a.text && <p>{a.text}</p>}
                  </article>
                ))}
                {news.length > 60 && <small className="muted">Showing 60 of {news.length}. Search to narrow down.</small>}
              </div>
            ) : (
              <Empty text={onlyWatch && watch.length ? 'No new filings for your picks.' : 'No matching announcements.'} />
            )}
          </section>
        </>
      )}
    </div>
  );
}
