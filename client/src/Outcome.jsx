import { useEffect, useState } from 'react';
import { api } from './api';

const pctTxt = (v) => (v == null ? '—' : `${v > 0 ? '+' : ''}${Number(v).toFixed(2)}%`);
const inr = (v) => `₹${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

// One pick's result, replayed on the day's 5-minute candles after the close
export function OutcomeLine({ outcome, compact = false }) {
  if (!outcome) return compact ? null : <small className="muted">Result after 15:20</small>;
  const o = outcome;
  if (o.status === 'not filled') return <span className="outcome muted">Not filled: no trade</span>;
  if (o.status === 'skipped') return <span className="outcome muted">Skipped: price had bounced above the pick price</span>;
  if (o.status === 'error' || o.status === 'no data') return <span className="outcome muted">Result unavailable</span>;
  const cls = o.netPct > 0 ? 'pos' : 'neg';
  const how = o.status === 'stopped' ? `stopped ${o.exitTime}` : `closed ${o.exitTime}`;
  return (
    <span className={`outcome ${cls}`}>
      <b>{pctTxt(o.netPct)}</b>
      {!compact && <> · filled {o.fillTime} at {inr(o.fillPrice)}, {how} at {inr(o.exitPrice)}</>}
      {compact && <> · {how}</>}
    </span>
  );
}

// Live record per slot vs the backtest (History tab)
export function LiveRecord() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api.get('/results').then((r) => setData(r.data)).catch((e) => setError(e.message));
  }, []);
  if (error) return <div className="alert soft">Live record unavailable: {error}</div>;
  if (!data) return null;
  const slots = Object.entries(data.slots || {});
  return (
    <div className="live-record">
      <h3>Live record vs backtest</h3>
      <p className="muted">
        Each pick replayed on that day’s 5-minute candles exactly as the card says (limit at the pick price for 10 min,
        stop, exit 15:15), after ~{data.costPct}% costs. A few weeks are needed before this means much.
      </p>
      <div className="live-grid">
        {slots.map(([slot, s]) => (
          <div key={slot} className="live-slot">
            <span className="label">{{ '09:30': '9:30 AM pick' }[slot] || slot}</span>
            {s.picks ? (
              <>
                <b className={s.totalNetPct > 0 ? 'pos' : s.totalNetPct < 0 ? 'neg' : ''}>{pctTxt(s.totalNetPct)}</b>
                <small>{s.filled} traded · {s.wins} won · {s.stopped} stopped{s.notFilled ? ` · ${s.notFilled} skipped / not filled` : ''}</small>
                <small>Avg {pctTxt(s.avgNetPct)} per trade{s.pf != null ? ` · PF ${s.pf}` : ''}</small>
                {s.backtest && <small className="muted">Backtest: avg {pctTxt(s.backtest.avgNetPct)} · PF {s.backtest.pf}</small>}
              </>
            ) : (
              <small className="muted">No results yet</small>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
