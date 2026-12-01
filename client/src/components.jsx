const value = (row, keys) => keys.map((key) => row?.[key]).find((item) => item !== undefined && item !== null);
export const number = (item) => Number(String(item ?? 0).replace(/,/g, '')) || 0;

export function stocks(payload) {
  // Extract potential target
  const candidate = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.data)
    ? payload.data
    : Array.isArray(payload?.NIFTY?.data)
    ? payload.NIFTY.data
    : Array.isArray(payload?.NIFTY)
    ? payload.NIFTY
    : [];

  // Guarantee candidate is an array
  const rows = Array.isArray(candidate) ? candidate : [];

  return rows.slice(0, 10).map((row, index) => ({
    name: value(row, ['symbol', 'companyName', 'identifier']) || '—',
    rank: number(value(row, ['rank'])) || index + 1,
    change: number(value(row, ['pChange', 'perChange', 'percentChange', 'change'])),
    volume: number(value(row, ['totalTradedVolume', 'volume'])),
  }));
}

export function StockList({ title, data, kind }) {
  const rows = stocks(data);
  return (
    <section className="card stock-card">
      <div className="section-heading">
        <div>
          <h2>{title}</h2>
          <span>Top 10</span>
        </div>
        <span className={`dot ${kind}`} />
      </div>
      {rows.length ? (
        <div className="stock-list">
          {rows.map((row) => (
            <div className="stock-row" key={`${row.name}-${row.rank}`}>
              <span className="rank">{row.rank}</span>
              <b>{row.name}</b>
              <span className={kind === 'gain' ? 'positive' : 'negative'}>
                {row.change >= 0 ? '+' : ''}
                {row.change.toFixed(2)}%
              </span>
            </div>
          ))}
        </div>
      ) : (
        <Empty text="No scan data yet" />
      )}
    </section>
  );
}

export function Empty({ text }) {
  return <div className="empty">{text}</div>;
}

export function Recommendation({ item }) {
  if (!item) return <Empty text="No recommendations available." />;

  const tone = item.side === 'buy' || !item.side ? 'gain' : 'loss';

  const entryPrice = Number(item.raw?.ltp || 0);
  // No target (trade.targetPrice null) means hold until the square-off time
  const hasTarget = item.trade ? item.trade.targetPrice != null : true;
  const targetPrice = hasTarget
    ? Number(item.trade?.targetPrice ?? entryPrice * 1.01).toFixed(2)
    : null;
  const stopLossPrice = Number(
    item.trade?.stopLossPrice ?? entryPrice * 0.995
  ).toFixed(2);
  const displayEntry = entryPrice.toFixed(2);

  return (
    <article className="recommendation">
      <div className="recommendation-top">
        <div>
          <span className={`pill ${tone}`}>{item.signal}</span>
          {item.pickTime && <span className="pill">{item.pickTime} pick</span>}
          <h3>{item.symbol}</h3>
          <small>
            {item.currentChange >= 0 ? '+' : ''}{item.currentChange?.toFixed(2)}%
          </small>
        </div>
        <div className={`score ${tone}`}>
          <b>{tone === 'gain' ? 'LONG' : 'SHORT'}</b>
          <small>{item.trade?.squareOff ? `exit by ${item.trade.squareOff}` : 'intraday'}</small>
        </div>
      </div>

      {entryPrice > 0 && (
        <div className="target-levels">
          <div>
            <small>Entry</small>
            <b>₹{displayEntry}</b>
          </div>
          <div>
            <small>Target</small>
            <b className="pos">
              {hasTarget ? `₹${targetPrice}` : `Hold to ${item.trade?.squareOff || '15:15'}`}
            </b>
          </div>
          <div>
            <small>SL</small>
            <b className="neg">₹{stopLossPrice}</b>
          </div>
        </div>
      )}

      {item.trade?.breakevenTrigger > 0 && (
        <small className="breakeven-note">
          Move SL to entry (₹{displayEntry}) once price hits ₹
          {Number(item.trade.breakevenTrigger).toFixed(2)}
        </small>
      )}

      {tone === 'loss' && (
        <small className="breakeven-note">
          Short sell (MIS): sell at entry, buy back at {hasTarget ? 'target, ' : ''}SL or by {item.trade?.squareOff || '15:15'}.
        </small>
      )}

      <Flags flags={item.flags} />

      <ul>
        {item.reasons?.slice(0, 4).map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
    </article>
  );
}

// Event-risk flags from the morning brief (results today, ex-dates, F&O ban,
// fresh announcements, bulk/block deals). They warn; they don't change picks.
export function Flags({ flags, compact = false }) {
  if (!Array.isArray(flags) || flags.length === 0) return null;
  return (
    <div className={`flags ${compact ? 'compact' : ''}`}>
      {flags.map((f, i) => {
        const chip = (
          <span className={`flag ${f.level}`} title={f.text}>
            {f.level === 'high' ? '⚠ ' : f.level === 'medium' ? '● ' : 'ℹ '}
            {f.text}
          </span>
        );
        return f.link ? (
          <a key={i} href={f.link} target="_blank" rel="noreferrer" className="flag-link">{chip}</a>
        ) : (
          <span key={i}>{chip}</span>
        );
      })}
    </div>
  );
}
