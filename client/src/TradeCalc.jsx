// src/TradeCalc.jsx
// Trade calculator for the Today tab: actual entry price, stop-loss %, optional
// target %, capital and leverage -> quantity, stop / target prices and the
// rupee result at each, after intraday charges. Works for shorts and buys.
import { useEffect, useMemo, useState } from 'react';

const roundTick = (v) => Math.round(v / 0.05) * 0.05; // NSE tick ₹0.05
const inr = (v, d = 2) =>
  v == null || Number.isNaN(v) ? '—' : `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const signed = (v) => `${v >= 0 ? '+' : '−'}${inr(Math.abs(v), 0)}`;

function readNum(key, fallback) {
  try { const v = Number(localStorage.getItem(key)); return v > 0 ? v : fallback; } catch { return fallback; }
}
function saveNum(key, v) {
  try { localStorage.setItem(key, String(v)); } catch { /* ignore */ }
}

// Groww charges for NSE equity INTRADAY (groww.in/pricing, checked 2026-12-16):
//   brokerage  ₹20 or 0.1% per executed order, whichever is lower, minimum ₹5
//   STT        0.025% on the SELL leg
//   exchange   0.00307% (NSE) on both legs
//   SEBI       0.0001% on both legs
//   IPFT       0.0001% (NSE) on both legs
//   stamp duty 0.003% on the BUY leg
//   GST        18% on brokerage + exchange + SEBI + IPFT
// For a short the SELL leg is the entry and the BUY leg is the exit.
// Not included: Groww's ₹50 (+GST) auto square-off charge if a position is
// left open until their square-off time.
export const BROKER = "Groww";
const growwBrokerage = (value) => Math.max(5, Math.min(20, value * 0.001));
// Charges of ONE order (the entry leg), which Groww blocks together with the
// margin when the order is placed. isSell: a short's entry is a sell.
export function oneOrderCharges(value, isSell) {
  const brokerage = growwBrokerage(value);
  const exchange = value * 0.0000307, sebi = value * 0.000001, ipft = value * 0.000001;
  const gst = (brokerage + exchange + sebi + ipft) * 0.18;
  return brokerage + exchange + sebi + ipft + gst + (isSell ? value * 0.00025 : value * 0.00003);
}
// Largest quantity whose margin (value / leverage) plus one order's charges
// fits in the capital (user's Groww orders failed by one share otherwise).
export function affordableQty(capital, leverage, price, isSell) {
  const lev = leverage || 1;
  let q = Math.floor((capital * lev) / price);
  while (q > 0 && (q * price) / lev + oneOrderCharges(q * price, isSell) > capital) q--;
  return q;
}

export function intradayCharges(sellValue, buyValue) {
  const brokerage = growwBrokerage(sellValue) + growwBrokerage(buyValue);
  const stt = sellValue * 0.00025;
  const stamp = buyValue * 0.00003;
  const turnover = sellValue + buyValue;
  const exchange = turnover * 0.0000307;
  const sebi = turnover * 0.000001;
  const ipft = turnover * 0.000001;
  const gst = (brokerage + exchange + sebi + ipft) * 0.18;
  return brokerage + stt + stamp + exchange + sebi + ipft + gst;
}

// Small "Copy" button: puts a plain number on the clipboard (for pasting
// into the broker's order screen). Falls back to a hidden textarea.
export function CopyBtn({ value, label = 'Copy' }) {
  const [done, setDone] = useState(false);
  if (value == null || value === '' || Number.isNaN(Number(value))) return null;
  const text = String(value);
  const copy = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const t = document.createElement('textarea');
      t.value = text; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
      document.body.appendChild(t); t.select();
      try { document.execCommand('copy'); } catch { /* ignore */ }
      document.body.removeChild(t);
    }
    setDone(true);
    setTimeout(() => setDone(false), 1200);
  };
  return <button type="button" className={`copy-btn ${done ? 'done' : ''}`} onClick={copy} aria-label={`${label} ${text}`}>{done ? 'Copied' : 'Copy'}</button>;
}
const plain = (v) => (v == null ? null : Number(Number(v).toFixed(2)));

const num = (s) => { const v = Number(String(s).replace(/[^0-9.]/g, '')); return v > 0 ? v : 0; };

// Props: side 'sell'|'buy'; entry, slPct, targetPct = defaults (from the pick);
// allowSide shows a Short/Buy switch (standalone use); onChange gets
// { qty, entry, stop, target } so the card's steps use the same numbers.
// Once a short is this % in profit, move the stop to the entry price
// (server/backtest/multi_strategy_test.js, 460 trades, 4 years: full losses
// 49% -> 30% of trades, result +118% vs +121%; 0.7-0.8% gave about the same).
export const MOVE_STOP_PCT = 0.75;

// The typed fill price, kept for the day per stock, so the 09:30 card starts
// with the entry typed on the 09:28 card.
const istDay = () => new Date(Date.now() + 19800000).toISOString().slice(0, 10);
function savedEntry(symbol) {
  try { const v = JSON.parse(localStorage.getItem('entryFill')); return symbol && v?.symbol === symbol && v.day === istDay() ? v.price : null; } catch { return null; }
}
function saveEntry(symbol, price) {
  if (!symbol) return;
  try { localStorage.setItem('entryFill', JSON.stringify({ symbol, day: istDay(), price })); } catch { /* ignore */ }
}

// Card step: when to move the stop. t = what TradeCalc reports.
export function MoveStopStep({ t }) {
  if (!t?.moveStopAt) return null;
  if (t.targetFirst) return (
    <li>Your target closes the trade before the price at which the stop should move ({inr(t.moveStopAt)}). To hold for the bigger falls instead, clear the <b>Target %</b> box.</li>
  );
  return (
    <li>If the price falls to <b>{inr(t.moveStopAt)}</b> ({MOVE_STOP_PCT}% in your favour), <b>move the stop to your entry price, {inr(t.entry)}</b>. After that you risk only charges and slippage.</li>
  );
}

export function TradeCalc({ side: sideProp = 'sell', entry: defEntry, slPct: defSl, testedSlPct, targetPct: defTgt, allowSide = false, symbol, onChange, children }) {
  const [side, setSide] = useState(sideProp);
  const [entryS, setEntryS] = useState(() => { const v = savedEntry(symbol) || defEntry; return v ? String(v) : ''; });
  const [slS, setSlS] = useState(defSl ? String(defSl) : '');
  const [tgtS, setTgtS] = useState(defTgt ? String(defTgt) : '');
  const [capital, setCapital] = useState(() => readNum('intradayCapital', 20000));
  const [leverage, setLeverage] = useState(() => readNum('intradayLeverage', 5));

  const c = useMemo(() => {
    const entry = num(entryS), sl = num(slS), tgt = num(tgtS);
    const isShort = side === 'sell';
    if (!(entry > 0)) return null;
    const qty = affordableQty(capital, leverage, entry, isShort);
    const position = qty * entry;
    const stop = sl > 0 ? roundTick(entry * (1 + (isShort ? sl : -sl) / 100)) : null;
    const target = tgt > 0 ? roundTick(entry * (1 + (isShort ? -tgt : tgt) / 100)) : null;
    const result = (exit) => {
      const gross = (isShort ? entry - exit : exit - entry) * qty;
      const charges = isShort ? intradayCharges(entry * qty, exit * qty) : intradayCharges(exit * qty, entry * qty);
      return { gross, charges, net: gross - charges };
    };
    // only tested for shorts
    const moveStopAt = isShort && stop ? roundTick(entry * (1 - MOVE_STOP_PCT / 100)) : null;
    return {
      moveStopAt, targetFirst: !!(moveStopAt && target && target >= moveStopAt),
      entry, qty, position, margin: leverage ? position / leverage : position, stop, target,
      entryCharges: oneOrderCharges(position, isShort),
      atStop: stop ? result(stop) : null,
      atTarget: target ? result(target) : null,
      perPct: position / 100,
      breakevenPct: position ? (result(entry).charges / position) * 100 : 0,
    };
  }, [entryS, slS, tgtS, capital, leverage, side]);

  useEffect(() => {
    onChange?.(c ? { qty: c.qty, entry: c.entry, stop: c.stop, target: c.target, moveStopAt: c.moveStopAt, targetFirst: c.targetFirst } : null);
  }, [c?.qty, c?.entry, c?.stop, c?.target, c?.moveStopAt, c?.targetFirst]); // eslint-disable-line react-hooks/exhaustive-deps

  const field = (label, value, set, opts = {}) => (
    <label className="calc-field">
      <span>{label}</span>
      <input inputMode="decimal" value={value} placeholder={opts.placeholder || ''} aria-label={label}
        onChange={(e) => { set(e.target.value.replace(/[^0-9.]/g, '')); opts.after?.(e.target.value); }} />
      {opts.hint && <small>{opts.hint}</small>}
    </label>
  );

  return (
    <div className="trade-calc">
      {allowSide && (
        <div className="calc-side" role="group" aria-label="Trade direction">
          <button className={side === 'sell' ? 'on short' : ''} onClick={() => setSide('sell')}>Short</button>
          <button className={side === 'buy' ? 'on long' : ''} onClick={() => setSide('buy')}>Buy</button>
        </div>
      )}
      <div className="calc-inputs">
        {field('Actual entry ₹', entryS, setEntryS, { placeholder: 'fill price', after: (v) => saveEntry(symbol, num(v)), hint: defEntry ? `recommended ${inr(defEntry)}` : null })}
        {field('Stop-loss %', slS, setSlS, { hint: testedSlPct ? `tested ${testedSlPct}%` : 'tested 1% (9:30)' })}
        {field('Target %', tgtS, setTgtS, { placeholder: 'none', hint: 'tested: no target (hold to 15:15)' })}
        {field('Capital ₹', capital ? String(capital) : '', (v) => { const n = num(v); setCapital(n); saveNum('intradayCapital', n); })}
        {field('Leverage ×', leverage ? String(leverage) : '', (v) => { const n = num(v); setLeverage(n); saveNum('intradayLeverage', n); })}
      </div>

      {c ? (
        <div className="calc-out">
          <div className="calc-row"><span>Quantity</span><b>{c.qty} shares <CopyBtn value={c.qty} label="Copy quantity" /></b></div>
          <div className="calc-row"><span>Position · margin used <small>(+ {inr(c.entryCharges, 0)} kept for this order’s charges)</small></span><b>{inr(c.position, 0)} · {inr(c.margin, 0)}</b></div>
          <div className="calc-row"><span>Stop-loss price</span><b className="neg">{c.stop ? inr(c.stop) : '—'} {c.stop && <CopyBtn value={plain(c.stop)} label="Copy stop-loss price" />}</b></div>
          {c.atStop && (
            <div className="calc-row"><span>If stopped <small>(gross {signed(c.atStop.gross)}, charges {inr(c.atStop.charges, 0)})</small></span><b className="neg">{signed(c.atStop.net)}</b></div>
          )}
          {c.moveStopAt && !c.targetFirst && (
            <div className="calc-row"><span>At {inr(c.moveStopAt)}, move stop to <small>({MOVE_STOP_PCT}% in your favour; your entry price)</small></span><b>{inr(c.entry)} <CopyBtn value={plain(c.entry)} label="Copy new stop price" /></b></div>
          )}
          <div className="calc-row"><span>Target price</span><b className="pos">{c.target ? inr(c.target) : 'none · hold to 15:15'} {c.target && <CopyBtn value={plain(c.target)} label="Copy target price" />}</b></div>
          {c.atTarget && (
            <div className="calc-row"><span>If target hit <small>(gross {signed(c.atTarget.gross)}, charges {inr(c.atTarget.charges, 0)})</small></span><b className={c.atTarget.net >= 0 ? 'pos' : 'neg'}>{signed(c.atTarget.net)}</b></div>
          )}
          <div className="calc-row"><span>Each 1% move</span><b>{inr(c.perPct, 0)}</b></div>
          <div className="calc-row"><span>Break-even move (covers charges)</span><b>{c.breakevenPct.toFixed(3)}%</b></div>
          {children?.(c)}
        </div>
      ) : (
        <p className="muted calc-empty">Enter the entry price to calculate.</p>
      )}
      <small className="muted calc-note">Groww intraday charges: brokerage ₹20 or 0.1% per order (min ₹5), STT, NSE exchange, SEBI, IPFT, stamp duty and GST. Not included: Groww’s ₹50 + GST auto square-off charge if you leave the position open until their square-off time. Your contract note is the final figure.</small>
    </div>
  );
}
