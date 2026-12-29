// src/Today.jsx
// Mobile-first "Today" screen: the 09:30 trade as an action plan, with
// position size for your capital, news / event flags and a market snapshot.
import { useEffect, useState } from 'react';
import { RoutineResult } from './Outcome';
import { TradeCalc, CopyBtn, MoveStopStep } from './TradeCalc';
import { api } from './api';
import { Empty, Flags } from './components';

const inr = (v, d = 2) =>
  `₹${Number(v || 0).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const pct = (v) => (v == null || Number.isNaN(v) ? '—' : `${v >= 0 ? '+' : ''}${Number(v).toFixed(2)}%`);


// IST market phase for the status strip
function marketPhase() {
  const now = new Date(Date.now() + 19800000);
  const wd = now.getUTCDay();
  const m = now.getUTCHours() * 60 + now.getUTCMinutes();
  if (wd === 0 || wd === 6) return { label: 'Market closed (weekend)', open: false };
  if (m < 9 * 60) return { label: 'Pre-market', open: false };
  if (m < 9 * 60 + 15) return { label: 'Pre-open session', open: false };
  if (m < 15 * 60 + 30) return { label: 'Market open', open: true };
  return { label: 'Market closed', open: false };
}

const istClock = (iso) => new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });

// Can this position fill? Compares it with the Rs traded in the stock's last
// 10 minutes before the pick. backtest/liquidity_test.js: up to ~10% of the
// entry window's traded value usually fills; above ~20% expect partial fills
// at the limit and a worse exit when the stop is hit.
function SizeCheck({ position, recentCr, dayCr }) {
  if (!(position > 0)) return null;
  if (!(recentCr > 0)) {
    if (!(dayCr > 0)) return null;
    return <div className="size-check"><small className="muted">Traded so far today: ₹{dayCr} Cr (10-minute figure not available for this pick).</small></div>;
  }
  const share = (position / (recentCr * 1e7)) * 100;
  const maxOk = recentCr * 1e7 * 0.1;
  const level = share <= 10 ? 'ok' : share <= 20 ? 'warn' : 'bad';
  const lakh = (v) => `₹${(v / 1e5).toLocaleString('en-IN', { maximumFractionDigits: 1 })}L`;
  return (
    <div className={`size-check ${level}`}>
      <b>{level === 'ok' ? '✓ Size OK' : level === 'warn' ? '⚠ Large for this stock' : '⚠ Too large for this stock'}</b>
      <small>
        Your {lakh(position)} is {share.toFixed(share < 1 ? 1 : 0)}% of the ₹{recentCr} Cr traded in the last 10 minutes.
        {level === 'ok'
          ? ' Should fill at the limit price.'
          : ` Expect a partial fill and a worse stop exit. Comfortable size: up to about ${lakh(maxOk)}.`}
      </small>
    </div>
  );
}

// Your default stop-loss % for the calculator (the tested stops are 0.75% at
// 09:30; the card shows it next to the field)
const DEFAULT_SL_PCT = 1;
// Your default profit target % (the tested rule has no target and holds to
// 15:15; backtest/stop_size_test.js: 1% stop + 0.5% target = -58.6% at 09:30)
const DEFAULT_TARGET_PCT = 0.5;

// Why there is no trade: the chosen stock has too little money traded
function LowTraded({ low }) {
  return (
    <p className="muted likely-text">
      The biggest loser, <b>{low.symbol}</b> ({pct(low.changePct)}), had only <b>₹{low.crore} Cr</b> traded; the minimum is ₹{low.min} Cr.
      Picks below it lost money in both halves of the 4-year test, so <b>skip today</b>.
    </p>
  );
}

// The 09:30 scan did not confirm the 09:28 pick: the tested routine buys it
// back at about 09:31 and does not take another stock.
function NotConfirmed({ sold, now, late }) {
  return (
    <section className="card trade-card">
      <span className="pill loss">NOT CONFIRMED</span>
      <h2 className="trade-symbol">Buy back {sold}</h2>
      <ol className="steps">
        <li><b>If you sold {sold}: buy it back at MARKET now</b>{late ? '' : ', by about 9:31'}, and cancel its stop-loss order.</li>
        <li>If you did not sell it, there is nothing to do.</li>
        <li>{now ? <>The 9:30 scan now shows <b>{now}</b>. <b>Do not take it</b>: over 4 years, switching to the new stock lost money.</> : <>The 9:30 scan found no stock. No other trade today.</>}</li>
      </ol>
    </section>
  );
}

// 09:28 found nothing (or too little traded) but 09:30 has a pick: not traded
function NoTrade({ symbol }) {
  return (
    <section className="card slot-card">
      <div className="section-heading"><div><h2>No trade today</h2><span>There was no pick at 9:28</span></div></div>
      <p className="muted likely-text">The 9:30 scan found <b>{symbol}</b>, but too late for the tested routine. This happened only 13 times in 4 years, too few to trust, so <b>skip today</b>.</p>
    </section>
  );
}

// 09:28 preview of the 09:30 pick: the same rules on the prices so far.
// Lets the user open the order screen early; the 09:30 card decides.
function LikelyPick({ likely, slot }) {
  const [mine, setMine] = useState(null); // numbers from the calculator
  const [first, ...rest] = likely.candidates || [];
  const cov = likely.coverage;
  const partial = cov && cov.total && cov.loaded < cov.total * 0.8;
  return (
    <section className="card likely-card">
      {partial && <div className="alert soft"><span><b>Prices failed to load</b> ({cov.loaded} of {cov.total} stocks), so this is not a real answer. Do not sell at 9:29. Wait for the {fmtSlot(slot)} card.</span></div>}
      <div className="trade-head">
        <div>
          <span className="pill">LIKELY PICK · {likely.at}</span>
          {first ? (
            <>
              <h2 className="trade-symbol">{first.symbol}</h2>
              <span className="neg">{pct(first.changePct)} today</span>
              {first.newsBasis === 'results' && <span className="pill gain">Results-driven</span>}
            </>
          ) : (
            <h2 className="trade-symbol">{partial ? 'Prices not loaded' : likely.lowTraded ? 'No trade today' : 'No stock yet'}</h2>
          )}
        </div>
        <div className="trade-time">
          <span className="label">CONFIRMED AT</span>
          <b>{slot}</b>
        </div>
      </div>
      {first ? (
        <>
          <div className="level-grid">
            <div><small>Price at {first.priceAt || likely.at}</small><b>{inr(first.price)}</b><CopyBtn value={first.price} label="Copy entry price" /><small className="sub">sell at market ~9:29</small></div>
            <div><small>Stop-loss ({first.stopPct || 1}%)</small><b className="neg">{inr(first.stopPrice)}</b><CopyBtn value={first.stopPrice} label="Copy stop-loss price" /><small className="sub">1% above your fill</small></div>
            <div><small>Exit by</small><b>15:15</b></div>
          </div>
          <h3 className="calc-title">Your trade</h3>
          <TradeCalc key={first.symbol} symbol={first.symbol} onChange={setMine} side="sell" entry={first.price} slPct={first.stopPct || DEFAULT_SL_PCT} testedSlPct={first.stopPct || 1} targetPct={DEFAULT_TARGET_PCT}>
            {(c) => <SizeCheck position={c.position} recentCr={first.recent10mCr} dayCr={first.turnoverCr} />}
          </TradeCalc>
          <ol className="steps">
            <li>Open <b>{first.symbol}</b> in Groww (intraday / MIS).</li>
            <li>At about <b>9:29</b>, <b>SELL at MARKET</b>. Type your fill into <b>Actual entry</b> above, then place the <b>stop-loss buy (SL-M)</b> it shows.</li>
            <li>At {fmtSlot(slot)} the app checks again. <b>Same stock:</b> hold until 15:15 unless stopped. <b>Different stock:</b> buy {first.symbol} back at about 9:31 and do not take the new one.</li>
            <MoveStopStep t={mine} />
          </ol>
          {rest.length > 0 && (
            <p className="muted likely-text">Next in line if the pick changes: {rest.map((c) => `${c.symbol} (${pct(c.changePct)}, ${inr(c.price)})`).join(', ')}.</p>
          )}
          <p className="muted likely-text">Tested over 4 years on 1-minute prices: +121.5% over 460 trades (1% stop, held to 15:15). Selling at 9:31 instead made about half as much per trade.</p>
        </>
      ) : (
        likely.lowTraded ? <LowTraded low={likely.lowTraded} /> : <p className="muted likely-text">{partial ? '' : likely.note || 'No F&O loser in the 3–9.5% band yet.'} {partial ? `Wait for the ${fmtSlot(slot)} card.` : `If the ${fmtSlot(slot)} scan finds one, it is too late for the tested routine: no trade today.`}</p>
      )}
    </section>
  );
}

// F&O stocks the app got no price for today (e.g. a new share ID after a
// split), so they could not be checked.
function MissingPrices({ list }) {
  if (!list?.length) return null;
  const names = list.slice(0, 5).join(', ') + (list.length > 5 ? ' and more' : '');
  return (
    <div className="alert soft">
      <span>No price today for <b>{names}</b>, so the app could not check {list.length > 1 ? 'them' : 'it'}. Look in Groww: if {list.length > 1 ? 'one' : 'it'} is down 3% or more, today&apos;s pick may not be the right one.</span>
    </div>
  );
}

// The latest check decides: once 09:30 has its prices, gaps at 09:28 no longer
// matter. A 09:28 check that failed as a whole has its own warning on the card.
const missingNow = (day, scanTimes) => {
  const scan = day?.scans?.find((s) => scanTimes.includes(s.time)), c = day?.likely?.coverage;
  if (scan) return scan.missing;
  return c && c.loaded < c.total * 0.8 ? null : day?.likely?.missing;
};

// The 09:30 card. `sold` = the 09:28 pick was this stock (hold it); without a
// usable 09:28 pick (server asleep, prices missing) it is sold at about 09:31.
// Tested: backtest/avoid_losers_test.js (09:29) and its LATE=1 mode (09:31).
function TradePlan({ pick, sold, routine }) {
  const [showWhy, setShowWhy] = useState(false);
  const [mine, setMine] = useState(null); // numbers from the calculator
  const isShort = pick.side === 'sell';
  const price = Number(pick.trade?.entryLimit || pick.entry || pick.raw?.ltp || 0);
  const entry = sold?.price || price;
  const slPct = pick.trade?.stopLossPct || 1;
  const exitBy = pick.trade?.squareOff || '15:15';
  // A results meeting is the REASON for a results-driven pick, not a warning
  const isResultsFlag = (f) => /^Results/.test(f.text);
  const high = (pick.flags || []).some((f) => f.level === 'high' && !(pick.newsBasis === 'results' && isResultsFlag(f)));
  const tooLate = pick.lateMins >= 2; // made after 09:32: no tested entry any more
  const nc = pick.newsCheck;

  return (
    <section className={`card trade-card ${isShort ? 'short' : 'long'}`}>
      <div className="trade-head">
        <div>
          <span className={`pill ${isShort ? 'loss' : 'gain'}`}>{isShort ? 'SHORT · INTRADAY' : 'BUY · INTRADAY'}</span>
          {sold && <span className="pill gain">CONFIRMED · HOLD</span>}
          {pick.source === 'upstox' && <span className="pill">Data: Upstox backup (NSE blocked)</span>}
          {pick.lateMins >= 2 && <span className="pill">Made {pick.scannedAt} ({pick.lateMins} min late)</span>}
          {pick.newsBasis === 'results' && <span className="pill gain">Results-driven</span>}
          {pick.newsBasis === 'normal' && <span className="pill">No results stock today</span>}
          <h2 className="trade-symbol">{pick.symbol}</h2>
          <span className={pick.currentChange >= 0 ? 'pos' : 'neg'}>{pct(pick.currentChange)} today</span>
        </div>
        <div className="trade-time">
          <span className="label">PICK</span>
          <b>{pick.pickTime || '09:30'}</b>
        </div>
      </div>

      {routine && <div className="outcome-banner"><span className="label">Result</span><RoutineResult r={routine} /></div>}
      {high && (
        <div className="alert soft">⚠ Event today on this stock. Read the warnings below before trading.</div>
      )}
      <Flags flags={pick.flags} />

      <div className="level-grid">
        <div><small>{sold ? `Price at ${sold.priceAt || '9:28'}` : 'Price at 9:30'}</small><b>{inr(entry)}</b><CopyBtn value={entry} label="Copy entry price" /><small className="sub">{sold ? 'sold ~9:29' : tooLate ? 'too late to sell' : 'sell at market ~9:31'}</small></div>
        <div><small>Stop-loss</small><b className="neg">{slPct}%</b><small className="sub">above your fill</small></div>
        <div><small>Exit by</small><b>{exitBy}</b></div>
      </div>

      <h3 className="calc-title">Your trade</h3>
      <TradeCalc symbol={pick.symbol} side={pick.side} entry={entry} slPct={DEFAULT_SL_PCT} testedSlPct={slPct} targetPct={DEFAULT_TARGET_PCT} onChange={setMine}>
        {(c) => <SizeCheck position={c.position} recentCr={pick.raw?.recent10mCr} dayCr={pick.raw?.turnoverCr} />}
      </TradeCalc>

      <ol className="steps">
        {sold ? (
          <>
            <li><b>Sold {pick.symbol} at 9:29? Keep it.</b> The 9:30 scan has the same stock.</li>
            <li>Check that <b>Actual entry</b> above is your real fill, and that a <b>stop-loss buy (SL-M)</b> is placed at <b>{inr(mine?.stop)}</b>.</li>
          </>
        ) : tooLate ? (
          <li>This pick was made at {pick.scannedAt}, too late for the tested entry. <b>Skip today.</b></li>
        ) : (
          <>
            <li>There was no usable 9:28 pick today. <b>SELL {mine?.qty || ''} {pick.symbol} at MARKET</b> (intraday / MIS) by about <b>9:31</b>. Later than that: skip.</li>
            <li>Type your fill into <b>Actual entry</b> above, then place a <b>stop-loss buy (SL-M)</b> at <b>{inr(mine?.stop)}</b>.</li>
          </>
        )}
        {(sold || !tooLate) && (
          <>
            <MoveStopStep t={mine} />
            <li>{mine?.target ? <>Book profit at <b>{inr(mine.target)}</b> (your target), or buy back</> : <>No target: if the stop is not hit, <b>buy back</b></>} before <b>{exitBy}</b>.</li>
          </>
        )}
        {sold && !tooLate && <li><b>Missed the 9:29 sale?</b> You can still sell at market by about <b>9:31</b> (in the 4-year test it made about half as much per trade). Later than that: skip today.</li>}
      </ol>

      <button className="link-button" onClick={() => setShowWhy(!showWhy)}>
        {showWhy ? '▲ Hide why this stock' : '▼ Why this stock'}
      </button>
      {showWhy && (
        <ul className="why-list">
          {(pick.reasons || []).map((r) => <li key={r}>{r}</li>)}
          <li>Entry: tested on 1-minute prices over 4 years. Selling the 9:28 pick at 9:29 made +121.5% over 460 trades (1% stop, held to 15:15); selling at 9:31 made +61% over 407 trades.</li>
          {nc && <li>News checked at {istClock(nc.at)} ({nc.source === 'live' ? 'live from NSE' : nc.source === 'partial' ? 'partly live, rest from the saved brief' : nc.source === 'saved' ? (/^PC/.test(nc.from || '') ? `collected by your PC on ${nc.savedBrief}` : `from the saved brief of ${nc.savedBrief}`) : 'unavailable'}).</li>}
        </ul>
      )}
    </section>
  );
}

function MarketSnapshot({ onOpenBrief }) {
  const [brief, setBrief] = useState(null);
  useEffect(() => {
    api.get('/brief').then((r) => setBrief(r.data?.brief || null)).catch(() => setBrief(null));
  }, []);
  if (!brief) return null;
  const find = (arr, name) => (arr || []).find((x) => x.name === name);
  const tiles = [
    find(brief.india, 'NIFTY 50'),
    find(brief.india, 'INDIA VIX'),
    find(brief.global, 'S&P 500'),
    find(brief.global, 'Nasdaq'),
  ].filter(Boolean);
  const fii = (brief.fiiDii || []).find((r) => /FII|FPI/i.test(r.category));
  return (
    <section className="card">
      <div className="section-heading">
        <div>
          <h2>Market snapshot</h2>
          <span>From the {brief.date} morning brief</span>
        </div>
        <button className="link-button" onClick={onOpenBrief}>Full brief ›</button>
      </div>
      <div className="tile-grid compact">
        {tiles.map((t) => (
          <div className="tile" key={t.name}>
            <span className="label">{t.name}</span>
            <b>{Number(t.last).toLocaleString('en-IN', { maximumFractionDigits: 2 })}</b>
            <small className={t.changePct >= 0 ? 'pos' : 'neg'}>{pct(t.changePct)}</small>
          </div>
        ))}
        {fii && (
          <div className="tile">
            <span className="label">FII net</span>
            <b className={fii.netCr >= 0 ? 'pos' : 'neg'}>₹{Math.round(fii.netCr).toLocaleString('en-IN')} Cr</b>
            <small>{fii.date}</small>
          </div>
        )}
      </div>
    </section>
  );
}

// What each scan slot does (keep in sync with SLOT_STRATEGIES on the server)
const SLOT_INFO = {
  '09:30': { title: 'Morning pick', sub: 'After the morning brief: results-driven F&O loser first, else the biggest loser' },
};
const fmtSlot = (t) => {
  const [h, m] = t.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

// Live progress of a scan running on the server (from GET /api/status)
function ScanProgress({ scan }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(t); }, []);
  if (!scan?.running) return null;
  const secs = (iso) => Math.max(0, Math.round((new Date(iso) - Date.now()) / 1000));
  const since = Math.max(0, Math.round((Date.now() - new Date(scan.startedAt)) / 1000));
  const label = PICK_SLOTS.includes(scan.slot) ? `${fmtSlot(scan.slot)} scan` : `Manual scan (${scan.slot})`;
  const blocked = scan.lastError && /403|Warmup|blocked/i.test(scan.lastError);
  return (
    <section className="card scan-progress">
      <div className="scan-progress-head">
        <span className="spinner" aria-hidden="true" />
        <b>{label} running</b>
        <span className="muted">{since}s</span>
      </div>
      <small>
        Attempt {scan.attempt} of {scan.maxAttempts}
        {scan.waitingUntil ? ` · next try in ${secs(scan.waitingUntil)}s` : ''}
        {scan.lastError ? ` · last try: ${blocked ? 'NSE blocked the request' : scan.lastError}` : ''}
      </small>
      <small className="muted">It retries by itself, then catches up 3 and 7 minutes after the slot. Please don’t restart the server or start a manual scan.</small>
    </section>
  );
}
const PICK_SLOTS = ['09:30'];

export function Today({ day, recommendations, time, scanTimes, onOpenBrief, guide, serverScan }) {
  const phase = marketPhase();
  const picks = Array.isArray(recommendations?.topPicks) ? recommendations.topPicks : [];

  return (
    <div className="today">
      <div className="status-strip card">
        <span className={`dot-status ${phase.open ? 'on' : ''}`} />
        <b>{phase.label}</b>
        <span className="muted">IST {time}</span>
        <span className="strip-right">
          {scanTimes.map((t) => `${t} ${day?.scans?.some((s) => s.time === t) ? '✓' : '·'}`).join('  ')}
        </span>
      </div>

      <ScanProgress scan={serverScan} />
      <MissingPrices list={missingNow(day, scanTimes)} />

      {scanTimes.map((t) => {
        if (day?.closed) return (
          <section className="card slot-card" key={`closed-${t}`}>
            <div className="section-heading"><div><h2>Market closed today</h2><span>{day.closed.reason}</span></div></div>
            <Empty text="No recommendation today: the market is closed. The next pick comes on the next trading day." />
          </section>
        );
        const scan = day?.scans?.find((s) => s.time === t);
        const slotPicks = picks.filter((p) => p.pickTime === t);
        if (!slotPicks.length && !scan && day?.likely?.for === t) return <LikelyPick key={`likely-${t}`} likely={day.likely} slot={t} />;
        const info = SLOT_INFO[t] || { title: `${t} pick`, sub: '' };
        // the 09:28 pick, if it was made in time and on enough prices
        const lk = day?.likely?.for === t && day.likely.at < t ? day.likely : null;
        const usable = lk && !(lk.coverage?.total && lk.coverage.loaded < lk.coverage.total * 0.8);
        const first = lk?.candidates?.[0], pick = slotPicks[0], sold = scan ? first?.symbol : null;
        if (pick) return (
          <div key={t}>
            {sold && sold !== pick.symbol ? <NotConfirmed sold={sold} now={pick.symbol} late={pick.lateMins >= 2} />
              : !sold && usable ? <NoTrade symbol={pick.symbol} />
                : <TradePlan pick={pick} sold={sold ? first : null} routine={day.routine} />}
          </div>
        );
        if (sold) return <NotConfirmed key={t} sold={sold} />;
        return (
          <section className="card slot-card" key={t}>
            <div className="section-heading">
              <div><h2>{info.title} · {fmtSlot(t)}</h2><span>{info.sub}</span></div>
            </div>
            {!scan && day?.failed?.[t] ? (
              <div className="alert">
                The {fmtSlot(t)} scan failed after {day.failed[t].attempts} tries: {/403|Warmup/i.test(day.failed[t].error) ? 'NSE blocked the request (bot protection).' : day.failed[t].error}
                {' '}No pick for this slot today. A manual scan now uses current prices, so it is not the tested {fmtSlot(t)} entry.
              </div>
            ) : (
              scan?.recommendations?.lowTraded ? <LowTraded low={scan.recommendations.lowTraded} /> : <Empty text={scan ? scan.recommendations?.note || 'No stock qualified today.' : `Appears here at ${fmtSlot(t)} on trading days.`} />
            )}
          </section>
        );
      })}

      {!picks.length && (
        <section className="card">
          <div className="section-heading"><div><h2>Trade calculator</h2><span>No pick yet today: enter any trade to size it</span></div></div>
          <TradeCalc allowSide side="sell" slPct={DEFAULT_SL_PCT} targetPct={DEFAULT_TARGET_PCT} />
        </section>
      )}

      <MarketSnapshot onOpenBrief={onOpenBrief} />
      {guide}
      <p className="paper-note">
        Backtest on F&amp;O stocks, Dec 2022–Dec 2026, 1-minute prices, selling the 9:28 pick at 9:29: +121.5% of the trade value over 460 trades (~0.26% per trade after costs), 1% stop, held to 3:15 PM. The same trades with a 0.5% target: −3.4%. Past results may not repeat: paper-trade first. Not investment advice.
      </p>
    </div>
  );
}
