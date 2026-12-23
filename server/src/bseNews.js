// src/bseNews.js
// Backup source for the news that picks stocks (results dates and ex-dates)
// when NSE blocks the server. The same companies file with BSE. Checked on
// 2026-12-23 against NSE for all F&O stocks: ex-dates 15 Oct - 30 Nov 45 of 45
// the same, results filed 19-23 Oct 33 of 33 the same.
//
// Plain requests to BSE's own website data, a handful per morning. BSE
// refuses some of its other endpoints (403); those are not used.

import { getDoc, setDoc } from "./db.js";
import { getIsinMap, timedFetch } from "./nse.js";

const API = "https://api.bseindia.com/BseIndiaAPI/api/";
const MON = { Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06", Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12" };
const istDate = () => new Date(Date.now() + 19800000).toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const compact = (iso) => iso.replace(/-/g, "");
const fromText = (s) => { const m = /^(\d{1,2}) ([A-Za-z]{3}) (\d{4})/.exec(s || ""); return m && MON[m[2]] ? `${m[3]}-${MON[m[2]]}-${m[1].padStart(2, "0")}` : null; };
const fromCompact = (s) => (/^\d{8}$/.test(s || "") ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}` : null);

async function bse(path, ms = 15000) {
  const res = await timedFetch(API + path, { headers: { Accept: "application/json", Referer: "https://www.bseindia.com/", "User-Agent": "Mozilla/5.0" } }, ms);
  if (!res.ok) throw new Error(`BSE HTTP ${res.status}`);
  return res.json();
}

// BSE scrip code -> NSE symbol, matched by ISIN, else by the same short name
// (an ISIN changes with a face-value split, e.g. BOSCHLTD on 2026-12-23).
// Refreshed weekly and kept in the database.
export function matchCodes(scrips, isinBySymbol) {
  const symbolByIsin = new Map([...isinBySymbol].map(([s, i]) => [i, s]));
  const map = {};
  for (const x of scrips) {
    const s = symbolByIsin.get(x.ISIN_NUMBER?.trim()) || (isinBySymbol.has(x.scrip_id?.trim()) ? x.scrip_id.trim() : null);
    if (s) map[String(x.SCRIP_CD)] = s;
  }
  return map;
}
async function codes() {
  const saved = await getDoc("bsecodes").catch(() => null);
  if (saved?.day >= addDays(istDate(), -7)) return saved.map;
  try {
    const isin = await getIsinMap();
    const lists = [];
    for (const g of ["A", "B"]) lists.push(...(await bse(`ListofScripData/w?Group=${g}&Scripcode=&industry=&segment=Equity&status=Active`, 25000).catch((e) => { if (g === "A") throw e; return []; })));
    const map = matchCodes(lists, isin);
    if (Object.keys(map).length < 300) throw new Error(`BSE stock list matched only ${Object.keys(map).length} stocks`);
    await setDoc("bsecodes", { day: istDate(), map }).catch(() => {});
    return map;
  } catch (e) {
    if (saved?.map) return saved.map;
    throw e;
  }
}

// Results filed from `from` to `to` ("Result" announcements, 50 per page).
async function resultsFiled(from, to) {
  const rows = [];
  for (let page = 1; page <= 12; page++) {
    const j = await bse(`AnnSubCategoryGetData/w?pageno=${page}&strCat=Result&strPrevDate=${compact(from)}&strScrip=&strSearch=P&strToDate=${compact(to)}&strType=C&subcategory=-1`);
    const t = j?.Table || [];
    rows.push(...t);
    if (t.length < 50) break;
  }
  return rows;
}

// Pure mapping, same shape as the brief's NSE lists.
export function mapBse({ upcoming, filed, actions }, code, today, lastSession) {
  const seen = new Set(), meetings = [];
  const add = (symbol, date, desc) => {
    if (!symbol || !date || date < lastSession || date > addDays(today, 10) || seen.has(symbol + date)) return;
    seen.add(symbol + date);
    meetings.push({ symbol, date, purpose: "Financial Results (BSE)", desc, results: true });
  };
  for (const x of upcoming) add(code[String(x.scrip_Code)], fromText(x.meeting_date), "Results date from BSE");
  for (const x of filed) add(code[String(x.SCRIP_CD)], String(x.NEWS_DT || "").slice(0, 10), (x.HEADLINE || x.NEWSSUB || "Results filed").slice(0, 220));
  return {
    meetings,
    actions: actions.map((x) => ({ symbol: code[String(x.scrip_code)], exDate: fromCompact(x.exdate), subject: (x.Purpose || "").replace(/\s+/g, " ").trim() }))
      .filter((a) => a.symbol && a.exDate && a.exDate >= today && a.exDate <= addDays(today, 10)),
  };
}

// { meetings, actions } from BSE; throws if any part is unavailable, so a
// partial answer is never taken for "no results today".
export async function bseNews(today, lastSession) {
  const code = await codes();
  const [upcoming, actions, filed] = await Promise.all([
    bse("Corpforthresults/w"),
    bse(`DefaultData/w?Fdate=${compact(today)}&Purposecode=&TDate=${compact(addDays(today, 10))}&ddlcategorys=E&ddlindustrys=&scripcode=&segment=0&strSearch=S`),
    resultsFiled(lastSession, today),
  ]);
  if (!Array.isArray(upcoming) || !Array.isArray(actions)) throw new Error("BSE answer has an unexpected form");
  return mapBse({ upcoming, filed, actions }, code, today, lastSession);
}
