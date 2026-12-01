// server/backtest/news_test.js
// Do news / event / market factors improve the live 09:30 rule?
//
// Base rule (live): at 09:30 short the biggest F&O loser down 3-9.5% with
// >= Rs 5 Cr traded, stop 0.75%, no target, square off 15:15, ~0.1% costs.
// Each variant changes only WHICH candidate is taken (or skips the day):
// "skip X" moves to the next-ranked loser, "only X" takes the first loser
// that has X. Judged on two halves: Dec 2022-Nov 2024 and Dec 2024-Nov 2026.
//
// Usage: node --max-old-space-size=4096 backtest/news_test.js

import { loadData, toMin, COST_PCT } from "./lib.js";
import { announcementsIn, boardMeetingsIn, corporateActionsIn, banListOn } from "./newsdata.js";

const ymd = (d) => d.toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
const SCAN = toMin("09:30"), SQ = toMin("15:15");
const NEG = /resign|downgrad|loss|declin|default|penalt|fraud|raid|search|seiz|litigat|strike|fire|shut|cancel|terminat|weak|fall|probe|show.?cause|insolven|pledge|fine\b|suspen|withdraw|exit|lower/i;
const POS = /order|win|award|approv|acqui|upgrade|record|growth|bonus|buyback|dividend|contract|launch|partnership|expan|capacity/i;

// ---------------------------------------------------------------- market cues --
async function yahooDaily(sym) {
  const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=1d&range=5y`, { headers: { "User-Agent": "Mozilla/5.0" } });
  const j = (await r.json())?.chart?.result?.[0];
  const out = [];
  (j?.timestamp || []).forEach((ts, i) => { const c = j.indicators.quote[0].close[i]; if (c != null) out.push([ymd(new Date(ts * 1000)), c]); });
  return out; // [date, close] ascending
}
const spx = await yahooDaily("^GSPC");
// S&P 500 % change of the last US session that closed before an Indian date
const spxPrevChange = (d) => {
  let k = spx.findIndex((r) => r[0] >= d) - 1;
  if (k < 0) k = spx.length - 1;
  return k >= 1 ? ((spx[k][1] - spx[k - 1][1]) / spx[k - 1][1]) * 100 : 0;
};

// ---------------------------------------------------------------- the replay --
const trades = []; // per day: list of ranked candidates with features
const today = new Date(ymd(new Date(Date.now() + 19800000)));
for (let y = 0; y < 4; y++) {
  const end = new Date(today);
  end.setUTCDate(end.getUTCDate() - 365 * (3 - y));
  if (y < 3) end.setUTCDate(end.getUTCDate() - 1);
  const endDate = ymd(end);
  const { data, nifty, usable, tradingDays } = await loadData(y < 3 ? 364 : 365, { endDate, withDelivery: false });
  const allDaily = [...nifty.daily.keys()].sort();
  const months = [...new Set([tradingDays[0], ...tradingDays].flatMap((d) => [addDays(d, -7).slice(0, 7), d.slice(0, 7)]))];
  const ann = (await Promise.all(months.map((m) => announcementsIn(m)))).flat();
  const meet = (await Promise.all(months.map((m) => boardMeetingsIn(m)))).flat();
  const acts = (await Promise.all(months.map((m) => corporateActionsIn(m)))).flat();
  const annBy = new Map();
  for (const a of ann) (annBy.get(a.s) || annBy.set(a.s, []).get(a.s)).push(a);

  for (const date of tradingDays) {
    if (date > endDate) continue;
    const pd = allDaily.filter((x) => x < date).at(-1);
    const ban = new Set(await banListOn(date));
    const nb = nifty.bars.get(date) || [];
    const nLast = nb.filter((b) => b.t + 5 <= SCAN).at(-1)?.c;
    const nPrev = nifty.daily.get(pd);
    const niftyChg = nLast && nPrev ? ((nLast - nPrev) / nPrev) * 100 : 0;
    const spxChg = spxPrevChange(date);

    const cands = [];
    for (const s of usable) {
      const bars = data.get(s).bars.get(date), prev = data.get(s).daily.get(pd);
      if (!bars || !prev) continue;
      const closed = bars.filter((b) => b.t + 5 <= SCAN);
      if (!closed.length) continue;
      const ltp = closed.at(-1).c, p = ((ltp - prev) / prev) * 100;
      const turn = (closed.reduce((a, b) => a + b.v, 0) * ltp) / 1e7;
      if (-p < 3 || -p > 9.5 || turn < 5) continue;
      // fresh filings: after the previous session's 15:30 close up to 09:30 today
      const fresh = (annBy.get(s) || []).filter((a) =>
        (a.d === pd && (a.t || "00:00") >= "15:30") || (a.d > pd && a.d < date) || (a.d === date && (a.t || "23:59") <= "09:30"));
      const text = fresh.map((a) => `${a.subj} ${a.txt}`).join(" ");
      const results = meet.some((m) => m.s === s && m.results && (m.d === date || m.d === pd));
      // simulate the short
      const e = ltp, stop = e * 1.0075;
      const fut = bars.filter((b) => b.t >= SCAN && b.t < SQ);
      if (!fut.length) continue;
      let exit = fut.at(-1).c;
      for (const b of fut) if (b.h >= stop) { exit = stop; break; }
      cands.push({
        s, p, net: ((e - exit) / e) * 100 - COST_PCT,
        ban: ban.has(s),
        exToday: acts.some((a) => a.s === s && a.d === date),
        results,
        news: fresh.length > 0,
        neg: fresh.length > 0 && NEG.test(text),
        pos: fresh.length > 0 && POS.test(text),
      });
    }
    cands.sort((a, b) => a.p - b.p); // biggest loser first
    trades.push({ date, cands, niftyChg, spxChg });
  }
  process.stdout.write(`year ${y} done\n`);
}

// ---------------------------------------------------------------- variants --
const V = {
  "base (live rule)": { pick: () => true },
  "skip F&O ban": { pick: (c) => !c.ban },
  "skip ex-date today": { pick: (c) => !c.exToday },
  "skip results today/yesterday": { pick: (c) => !c.results },
  "ONLY results today/yesterday": { pick: (c) => c.results },
  "ONLY fresh news": { pick: (c) => c.news },
  "skip fresh news": { pick: (c) => !c.news },
  "ONLY negative-keyword news": { pick: (c) => c.neg },
  "skip positive-keyword news": { pick: (c) => !c.pos },
  "safety: skip ban + ex-date": { pick: (c) => !c.ban && !c.exToday },
  "safety + skip results": { pick: (c) => !c.ban && !c.exToday && !c.results },
  "only when NIFTY down at 9:30": { day: (d) => d.niftyChg < 0, pick: () => true },
  "only when NIFTY up at 9:30": { day: (d) => d.niftyChg > 0, pick: () => true },
  "skip after S&P +1% day": { day: (d) => d.spxChg <= 1, pick: () => true },
  "only after S&P down day": { day: (d) => d.spxChg < 0, pick: () => true },
  // combinations (choose = custom selection from the ranked losers)
  "prefer results, else base": { choose: (cs) => cs.find((c) => c.results) || cs[0] },
  "prefer results, else base; skip ex-date": { choose: (cs) => { const ok = cs.filter((c) => !c.exToday); return ok.find((c) => c.results) || ok[0]; } },
  "ONLY results; skip ex-date": { choose: (cs) => cs.find((c) => c.results && !c.exToday) },
  "ONLY results or negative news; skip ex-date": { choose: (cs) => cs.find((c) => (c.results || c.neg) && !c.exToday) },
};

const half = (d) => (d < "2024-12-01" ? "A" : "B");
const rows = [];
for (const [name, v] of Object.entries(V)) {
  const st = { A: [], B: [] };
  const byYear = {};
  for (const d of trades) {
    if (v.day && !v.day(d)) continue;
    const c = v.choose ? v.choose(d.cands) : d.cands.find(v.pick);
    if (!c) continue;
    st[half(d.date)].push(c.net);
    (byYear[d.date.slice(0, 4)] ||= []).push(c.net);
  }
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const pf = (a) => { const g = sum(a.filter((x) => x > 0)), l = -sum(a.filter((x) => x < 0)); return l ? g / l : 0; };
  const all = [...st.A, ...st.B];
  rows.push({
    variant: name,
    "Dec22-Nov24 net%": +sum(st.A).toFixed(1), "Dec24-Nov26 net%": +sum(st.B).toFixed(1),
    "4y net%": +sum(all).toFixed(1), trades: all.length,
    "avg/trade%": +(sum(all) / Math.max(all.length, 1)).toFixed(3), PF: +pf(all).toFixed(2),
    "win%": +((all.filter((x) => x > 0).length / Math.max(all.length, 1)) * 100).toFixed(1),
    "yrs +": Object.values(byYear).filter((a) => sum(a) > 0).length + "/" + Object.keys(byYear).length,
  });
}
console.table(rows);
const base = rows[0];
const better = rows.slice(1).filter((r) => r["Dec22-Nov24 net%"] > base["Dec22-Nov24 net%"] && r["Dec24-Nov26 net%"] > base["Dec24-Nov26 net%"]);
console.log("Better than the live rule in BOTH halves:", better.length ? better.map((r) => r.variant).join(" | ") : "none");
const withNews = trades.reduce((a, d) => a + (d.cands[0]?.news ? 1 : 0), 0);
console.log(`Days where the live pick had fresh news before 09:30: ${withNews} of ${trades.filter((d) => d.cands.length).length}`);
process.exit(0);
