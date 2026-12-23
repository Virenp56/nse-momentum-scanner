import { useEffect, useState } from 'react';
import { api } from './api';

const pctTxt = (v) => (v == null ? '—' : `${v > 0 ? '+' : ''}${Number(v).toFixed(2)}%`);
const cls = (v) => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');
const inr = (v) => `₹${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

// One pick's result under the entry rule used before 18 Dec 2026
export function OutcomeLine({ outcome }) {
  const o = outcome;
  if (!o) return null;
  if (o.status === 'not filled') return <span className="outcome muted">Old entry rule: not filled</span>;
  if (o.status === 'skipped') return <span className="outcome muted">Old entry rule: skipped</span>;
  if (o.netPct == null) return null;
  return <span className={`outcome ${cls(o.netPct)}`}><b>{pctTxt(o.netPct)}</b> · old entry rule</span>;
}

const HOW = { stopped: 'stop hit', closed: 'closed', target: 'target hit', 'bought back': 'bought back' };

// The day's trade as the app instructed it (server: outcomes.js, day.routine)
export function RoutineResult({ r }) {
  if (!r) return null;
  if (r.status === 'no trade') return <div className="mini-row"><b>No trade</b><span className="muted">{r.note}</span></div>;
  if (r.netPct == null) return <div className="mini-row"><b>{r.symbol}</b><span className="muted">Result unavailable, it will be tried again</span></div>;
  return (
    <div className="mini-row routine-row">
      <b>{r.symbol}</b>
      <span>sold {r.fillTime} at {inr(r.fillPrice)}</span>
      {r.status === 'bought back' ? (
        <span className={cls(r.netPct)}><b>{pctTxt(r.netPct)}</b> · bought back {r.exitTime} at {inr(r.exitPrice)}{r.changedTo ? `, the 9:30 pick was ${r.changedTo}` : ', no 9:30 pick'}</span>
      ) : (
        <>
          <span className={cls(r.netPct)}>Held: <b>{pctTxt(r.netPct)}</b> · {HOW[r.status]} {r.exitTime} at {inr(r.exitPrice)}</span>
          <span className={cls(r.quickNetPct)}>0.5% target: <b>{pctTxt(r.quickNetPct)}</b> · {HOW[r.quickStatus]} {r.quickExitTime}</span>
        </>
      )}
    </div>
  );
}

// Live record vs the backtest (History tab)
export function LiveRecord() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api.get('/results').then((r) => setData(r.data)).catch((e) => setError(e.message));
  }, []);
  if (error) return <div className="alert soft">Live record unavailable: {error}</div>;
  if (!data?.hold) return null;
  const n = data.tradeCount, b = data.backtest;
  const box = (title, s, avg, win, extra) => (
    <div className="live-slot">
      <span className="label">{title}</span>
      <b className={cls(s.totalNetPct)}>{pctTxt(s.totalNetPct)}</b>
      <small>{s.wins} of {n} won{extra}</small>
      <small>Avg {pctTxt(s.avgNetPct)} per trade</small>
      <small className="muted">4-year test: avg {pctTxt(avg)}, {win}% won</small>
    </div>
  );
  return (
    <div className="live-record">
      <h3>Live record vs 4-year test</h3>
      <p className="muted">
        Each day replayed on 1-minute prices exactly as the app says: sell the 9:28 pick at 9:29, buy back at 9:31 if the
        9:30 pick differs, 1% stop, out by 15:15. After ~{data.costPct}% costs. Your own fills can differ.
      </p>
      {n ? (
        <>
          <div className="live-grid">
            {box('Held to 15:15', data.hold, b.avgNetPct, b.winPct, data.hold.stopped ? ` · ${data.hold.stopped} stopped` : '')}
            {box(`${data.quick.targetPct}% target`, data.quick, b.quickAvgNetPct, b.quickWinPct, '')}
          </div>
          <small className="muted">
            {n} trade{n === 1 ? '' : 's'} since {data.since}
            {data.boughtBack ? ` (${data.boughtBack} bought back at 9:31)` : ''}, {data.noTradeDays} day{data.noTradeDays === 1 ? '' : 's'} without a trade. Too few to judge until there are about 100 trades.
          </small>
        </>
      ) : <small className="muted">No results yet. They appear after 15:20 on trading days.</small>}
    </div>
  );
}
