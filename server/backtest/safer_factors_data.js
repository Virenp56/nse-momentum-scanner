// server/backtest/safer_factors_data.js
// Step 1 of 2 for safer_factors_test.js: facts never tested before about each
// live-routine trade (>= Rs 50 Cr by 09:28), all known before 09:28.
// PART=archive : previous day's NSE files: futures open interest, put/call,
//                option-implied move, days to expiry, FII positions, delivery %
// PART=market  : (YEAR=0..3) India VIX, Bank Nifty, breadth, sector, levels, calendar
// Usage: PART=.. [YEAR=..] IN=ms_y.json[,ms_y.json] OUT=file.json
//        node --max-old-space-size=3000 backtest/safer_factors_data.js
import fs from "fs";
import { loadData, toMin, cached, upstoxJson } from "./lib.js";
import { boardMeetingsIn } from "./newsdata.js";
import { unzipFirst } from "../src/zip.js";

const trades = process.env.IN.split(",").flatMap((f) => JSON.parse(fs.readFileSync(f, "utf8"))).filter((x) => x.f.crore >= 50);
const UA = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" }, NSE = "https://nsearchives.nseindia.com";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pc = (a, b) => (a && b ? (a / b - 1) * 100 : null);
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const upUrl = (code, unit, to, from) => `https://api.upstox.com/v3/historical-candle/${encodeURIComponent(`NSE_INDEX|${code}`)}/${unit}/${to}/${from}`;
const out = {};

async function get(url, bin) {
  for (let i = 0; i < 3; i++) {
    const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(40000) }).catch(() => null);
    if (r?.ok) return bin ? Buffer.from(await r.arrayBuffer()) : r.text();
    if (r?.status === 404) return null;
    await sleep(2000 * (i + 1));
  }
  throw new Error("failed " + url);
}

// ------------------------------------------------ previous day's NSE files
const MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const isoDate = (s) => { const m = /^(\d{2})-([A-Za-z]{3})-(\d{4})$/.exec(s); return m ? `${m[3]}-${String(MON.indexOf(m[2].toUpperCase()) + 1).padStart(2, "0")}-${m[1]}` : s; };

// Small summary per stock; the big daily file itself is not kept
const foDay = (d) => cached(`fosum_${d}`, async () => {
  const [y, m, dd] = d.split("-");
  let buf = await get(`${NSE}/content/fo/BhavCopy_NSE_FO_0_0_0_${y}${m}${dd}_F_0000.csv.zip`, true);
  if (!buf) buf = await get(`${NSE}/content/historical/DERIVATIVES/${y}/${MON[m - 1]}/fo${dd}${MON[m - 1]}${y}bhav.csv.zip`, true);
  if (!buf) throw new Error("no F&O file for " + d);
  const lines = unzipFirst(buf).split(/\r?\n/), h = lines[0].split(",").map((x) => x.trim()), at = (n) => h.indexOf(n);
  const I = h.includes("TckrSymb")
    ? { t: at("FinInstrmTp"), s: at("TckrSymb"), e: at("XpryDt"), k: at("StrkPric"), o: at("OptnTp"), c: at("ClsPric"), oi: at("OpnIntrst"), ch: at("ChngInOpnIntrst") }
    : { t: at("INSTRUMENT"), s: at("SYMBOL"), e: at("EXPIRY_DT"), k: at("STRIKE_PR"), o: at("OPTION_TYP"), c: at("CLOSE"), oi: at("OPEN_INT"), ch: at("CHG_IN_OI") };
  const S = {};
  for (const l of lines.slice(1)) {
    const c = l.split(",");
    if (c.length < 10) continue;
    const t = c[I.t].trim(), s = c[I.s].trim(), e = isoDate(c[I.e].trim());
    const index = /IDX|^ID/.test(t), fut = /^FUT|^STF$|^IDF$/.test(t);
    if (index && s !== "NIFTY") continue;
    const q = (S[s] ||= { fOI: 0, fCh: 0, ce: 0, pe: 0, ceCh: 0, peCh: 0, F: [], O: {} }), oi = +c[I.oi] || 0, ch = +c[I.ch] || 0;
    if (fut) { q.fOI += oi; q.fCh += ch; q.F.push([e, +c[I.c]]); continue; }
    const ce = c[I.o].trim() === "CE";
    q[ce ? "ce" : "pe"] += oi; q[ce ? "ceCh" : "peCh"] += ch;
    (q.O[e] ||= {})[`${ce ? "C" : "P"}${+c[I.k]}`] = +c[I.c];
  }
  const R = {};
  for (const [s, q] of Object.entries(S)) {
    q.F.sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const near = q.F[0], exp = Object.keys(q.O).sort().find((e) => e > d);
    let atm = null;
    if (near && exp) {
      const o = q.O[exp], ks = Object.keys(o).filter((k) => k[0] === "C").map((k) => +k.slice(1)).filter((k) => o["C" + k] && o["P" + k]).sort((a, b) => Math.abs(a - near[1]) - Math.abs(b - near[1]));
      if (ks.length) atm = { exp, px: ((o["C" + ks[0]] + o["P" + ks[0]]) / near[1]) * 100 };
    }
    R[s] = { fOI: q.fOI, fCh: q.fCh, ce: q.ce, pe: q.pe, ceCh: q.ceCh, peCh: q.peCh, exps: q.F.map((f) => f[0]), fut: near?.[1], next: q.F[1]?.[1], atm };
  }
  return R;
});
const dmy = (d) => d.split("-").reverse().join("");
const partDay = (d) => cached(`fiioi_${d}`, async () => {
  const t = await get(`${NSE}/content/nsccl/fao_participant_oi_${dmy(d)}.csv`), o = {};
  for (const l of (t || "").split(/\r?\n/)) { const c = l.split(",").map((x) => x.trim()); if (/^(FII|Client|Pro|DII)$/.test(c[0])) o[c[0]] = c.slice(1, 13).map(Number); }
  return o;
});
const deliv = (d) => cached(`deliv_${d}`, async () => {
  const csv = await get(`${NSE}/products/content/sec_bhavdata_full_${dmy(d)}.csv`), o = {};
  if (!csv) return o;
  const L = csv.split(/\r?\n/), h = L[0].split(",").map((x) => x.trim()), a = h.indexOf("SYMBOL"), b = h.indexOf("SERIES"), k = h.indexOf("DELIV_PER");
  for (const l of L.slice(1)) { const c = l.split(",").map((x) => x.trim()); if (c[b] === "EQ") o[c[a]] = parseFloat(c[k]) || 0; }
  return o;
});
const longPct = (p) => (p ? (p[0] / (p[0] + p[1])) * 100 : null); // index futures: long / (long + short)
const days = (a, b) => (new Date(a) - new Date(b)) / 864e5;

async function archive() {
  const nd = [];
  for (let y = 2022; y <= 2026; y++) for (const c of (await cached(`idxd_NIFTY_${y}_a`, () => upstoxJson(upUrl("Nifty 50", "days/1", `${y}-12-31`, `${y}-01-01`))))?.data?.candles || []) nd.push(c[0].slice(0, 10));
  nd.sort();
  let done = 0, miss = 0;
  const work = [...trades];
  await Promise.all([1, 2, 3].map(async () => {
    for (let x; (x = work.shift()); ) {
      const [pd2, pd] = nd.filter((d) => d < x.date).slice(-2);
      try {
        const F = await foDay(pd), P = await partDay(pd), P2 = await partDay(pd2), V = await deliv(pd), q = F[x.s], n = F.NIFTY;
        if (!q) miss++;
        const exp = q?.exps.find((e) => e >= x.date), fii = longPct(P.FII), fii2 = longPct(P2.FII);
        out[`${x.date}|${x.s}`] = {
          oiChg: q?.fOI ? (q.fCh / Math.max(1, q.fOI - q.fCh)) * 100 : null, pcr: q?.ce ? q.pe / q.ce : null,
          callAdd: q?.ce ? (q.ceCh / q.ce) * 100 : null, putAdd: q?.pe ? (q.peCh / q.pe) * 100 : null,
          implied: q?.atm ? q.atm.px / Math.sqrt(Math.max(1, days(q.atm.exp, pd))) : null, rollGap: pc(q?.next, q?.fut),
          toExpiry: exp ? days(exp, x.date) : null, niftyPcr: n?.ce ? n.pe / n.ce : null, delivery: V[x.s] ?? null,
          fiiLong: fii, fiiChg: fii != null && fii2 != null ? fii - fii2 : null, clientLong: longPct(P.Client),
        };
      } catch (e) { miss++; console.log("  !", x.date, x.s, e.message.slice(0, 100)); }
      if (++done % 60 === 0) console.log(`archive ${done}/${trades.length}, missing ${miss}`);
    }
  }));
  console.log(`archive done: ${Object.keys(out).length} trades, missing ${miss}`);
}

// ------------------------------------------------ market, sector, levels
async function indexSeries(name, code) {
  const D = new Map(), B = new Map();
  for (const yy of new Set(trades.flatMap((x) => [+x.date.slice(0, 4) - 1, +x.date.slice(0, 4)])))
    for (const c of (await cached(`idxd_${name}_${yy}_a`, () => upstoxJson(upUrl(code, "days/1", `${yy}-12-31`, `${yy}-01-01`))))?.data?.candles || []) D.set(c[0].slice(0, 10), c[4]);
  for (const ym of new Set(trades.map((x) => x.date.slice(0, 7)))) {
    const last = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5), 0)).getUTCDate();
    for (const [a, b] of [["01", "15"], ["16", last]])
      for (const c of (await cached(`idx5_${name}_${ym}_${a}`, () => upstoxJson(upUrl(code, "minutes/5", `${ym}-${b}`, `${ym}-${a}`))))?.data?.candles || []) {
        const d = c[0].slice(0, 10), t = +c[0].slice(11, 13) * 60 + +c[0].slice(14, 16);
        if (t + 5 <= toMin("09:25") && !(B.get(d)?.t >= t)) B.set(d, { t, c: c[4] });
      }
  }
  return { D, B };
}

async function market() {
  const y = +process.env.YEAR, end = new Date("2026-12-17T00:00:00Z"); // same snapshot as avoid_losers_test.js
  end.setUTCDate(end.getUTCDate() - 365 * (3 - y) - (y < 3 ? 1 : 0));
  const { data, nifty, usable } = await loadData(y < 3 ? 364 : 365, { endDate: end.toISOString().slice(0, 10), withDelivery: false });
  const sec = {};
  for (const l of (await cached("ind_nifty500.json", () => get(`${NSE}/content/indices/ind_nifty500list.csv`))).split(/\r?\n/).slice(1)) { const c = l.split(","); if (c.length >= 5) sec[c.at(-3)] = c.at(-4); }
  const vix = await indexSeries("VIX", "India VIX"), bank = await indexSeries("BANK", "Nifty Bank");
  const before = (D, date) => [...D.entries()].filter(([d]) => d < date).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map((q) => q[1]);
  const months = new Set(trades.flatMap((x) => { const d = new Date(x.date); d.setUTCDate(d.getUTCDate() - 7); return [x.date.slice(0, 7), d.toISOString().slice(0, 7)]; }));
  const meet = (await Promise.all([...months].map(boardMeetingsIn))).flat(), ND = [...nifty.daily.keys()].sort();
  for (const x of trades) {
    const pd = ND.filter((d) => d < x.date).at(-1), px = x.f.price, mv = [];
    for (const s of usable) {
      const p = data.get(s).daily.get(pd), b = (data.get(s).bars.get(x.date) || []).filter((q) => q.t + 5 <= toMin("09:25")).at(-1);
      if (p && b) mv.push([s, pc(b.c, p) || 0]);
    }
    const all = mv.map((q) => q[1]).sort((a, b) => a - b), med = all[Math.floor(all.length / 2)], m0 = avg(all);
    const peers = mv.filter(([s]) => s !== x.s && sec[s] && sec[s] === sec[x.s]).map((q) => q[1]), okPeers = peers.length >= 2;
    const C = before(data.get(x.s).daily, x.date), chg = C.slice(1).map((v, i) => pc(v, C[i]) || 0), N = before(nifty.daily, x.date);
    const lo = (n) => Math.min(...C.slice(-n)), ma = (n) => (C.length >= n ? avg(C.slice(-n)) : null);
    const vd = before(vix.D, x.date), v = vix.B.get(x.date)?.c, e = x.m.filter((b) => b[0] < 568), low = Math.min(...e.map((b) => b[3]));
    const mt = meet.filter((q) => q.s === x.s && q.results && (q.d === x.date || q.d === pd));
    const bars = (data.get(x.s).bars.get(x.date) || []).filter((b) => b.t < toMin("09:25")), gapDays = days(x.date, pd);
    out[`${x.date}|${x.s}`] = {
      vix: v ?? null, vixChg: pc(v, vd.at(-1)), vixVs20: pc(vd.at(-1), avg(vd.slice(-20))), bankMove: pc(bank.B.get(x.date)?.c, bank.D.get(pd)),
      breadthUp: (all.filter((q) => q > 0).length / all.length) * 100, medianMove: med, spread: Math.sqrt(avg(all.map((q) => (q - m0) ** 2))),
      down3: all.filter((q) => q <= -3).length, up3: all.filter((q) => q >= 3).length,
      vsMarket: x.f.move - med, leadOver2nd: x.f.move - Math.min(...mv.filter((q) => q[0] !== x.s).map((q) => q[1])),
      sectorMove: okPeers ? avg(peers) : null, vsSector: okPeers ? x.f.move - avg(peers) : null,
      from52Low: C.length > 200 ? pc(px, lo(250)) : null, from52High: C.length > 200 ? pc(px, Math.max(...C.slice(-250))) : null, from20Low: C.length >= 20 ? pc(px, lo(20)) : null,
      vs20avg: pc(px, ma(20)), vs50avg: pc(px, ma(50)), vs200avg: pc(px, ma(200)), falls20: chg.slice(-20).filter((q) => q <= -3).length, trend60: C.length > 60 ? pc(C.at(-1), C.at(-61)) : null,
      nifty20: pc(N.at(-1), avg(N.slice(-20))), nifty5: pc(N.at(-1), N.at(-6)),
      redMinutes: (e.filter((b) => b[4] < b[1]).length / e.length) * 100, biggestUpMin: Math.max(...e.map((b) => pc(b[4], b[1]))), sinceLow: 568 - e.findLast((b) => b[3] === low)[0],
      volFade: bars.length > 1 && bars[0].v ? bars.at(-1).v / bars[0].v : null,
      afterBreak: gapDays > 1 ? 1 : 0, dayOfMonth: +x.date.slice(8), resultsToday: mt.some((q) => q.d === x.date) ? 1 : 0, resultsYesterday: mt.length && mt.every((q) => q.d === pd) ? 1 : 0,
    };
  }
  const k = Object.values(out), has = (f) => k.filter((q) => q[f] != null).length;
  console.log(`year ${y}: ${k.length} trades; known: vix ${has("vix")}, bank ${has("bankMove")}, sector ${has("sectorMove")}, 52w ${has("from52Low")}, results today ${k.filter((q) => q.resultsToday).length} / yesterday ${k.filter((q) => q.resultsYesterday).length}`);
}

await (process.env.PART === "archive" ? archive() : market());
fs.writeFileSync(process.env.OUT, JSON.stringify(out));
process.exit(0);
