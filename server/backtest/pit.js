// server/backtest/pit.js
// Point-in-time F&O stock universe from NSE archive bhavcopies, to avoid the
// survivorship bias of using TODAY's F&O list for past dates.
//
// For the first trading day of each month we read the F&O bhavcopy (which
// stocks had stock futures that day) and map each symbol to its ISIN
// (new-format files carry the ISIN; for old ones we use the cash bhavcopy).

import { unzipFirst } from "../src/zip.js";
import { cached } from "./lib.js";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
const MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

async function getZipText(url) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, { headers: { "User-Agent": UA } }).catch(() => null);
    if (res?.ok) return unzipFirst(Buffer.from(await res.arrayBuffer()));
    if (res?.status === 404) return null;
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
  }
  return null;
}

const parseCsv = (text) => {
  const lines = text.split(/\r?\n/).filter(Boolean);
  const head = lines[0].split(",").map((s) => s.trim());
  return { head, rows: lines.slice(1).map((l) => l.split(",").map((s) => s.trim())) };
};

// Returns [{ sym, isin }] of stock-futures underlyings on `date` (YYYY-MM-DD)
async function fnoMembersOn(date) {
  return cached(`pit_${date}`, async () => {
    const [y, m, d] = date.split("-");
    const mon = MON[Number(m) - 1];
    if (date >= "2024-07-08") {
      const txt = await getZipText(`https://nsearchives.nseindia.com/content/fo/BhavCopy_NSE_FO_0_0_0_${y}${m}${d}_F_0000.csv.zip`);
      if (!txt) return null;
      const { head, rows } = parseCsv(txt);
      const iT = head.indexOf("FinInstrmTp"), iS = head.indexOf("TckrSymb"), iI = head.indexOf("ISIN");
      const out = new Map();
      for (const r of rows) if (r[iT] === "STF" && r[iS]) out.set(r[iS], r[iI] || null);
      return [...out].map(([sym, isin]) => ({ sym, isin }));
    }
    const fo = await getZipText(`https://nsearchives.nseindia.com/content/historical/DERIVATIVES/${y}/${mon}/fo${d}${mon}${y}bhav.csv.zip`);
    if (!fo) return null;
    const F = parseCsv(fo);
    const iI = F.head.indexOf("INSTRUMENT"), iS = F.head.indexOf("SYMBOL");
    const syms = new Set(F.rows.filter((r) => r[iI] === "FUTSTK").map((r) => r[iS]));
    const cm = await getZipText(`https://nsearchives.nseindia.com/content/historical/EQUITIES/${y}/${mon}/cm${d}${mon}${y}bhav.csv.zip`);
    const isin = new Map();
    if (cm) {
      const C = parseCsv(cm);
      const cS = C.head.indexOf("SYMBOL"), cI = C.head.indexOf("ISIN"), cSer = C.head.indexOf("SERIES");
      for (const r of C.rows) if (r[cSer] === "EQ") isin.set(r[cS], r[cI]);
    }
    return [...syms].map((sym) => ({ sym, isin: isin.get(sym) || null }));
  });
}

// firstDays: first trading day of each month (YYYY-MM-DD).
// Returns Map("YYYY-MM" -> [{sym, isin}]) for months whose file was found.
export async function pointInTimeFno(firstDays) {
  const out = new Map();
  let next = 0;
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (next < firstDays.length) {
      const d = firstDays[next++];
      const members = await fnoMembersOn(d).catch(() => null);
      if (members?.length) out.set(d.slice(0, 7), members);
    }
  }));
  return out;
}

// ---------------------------------------------------------------------------
// Point-in-time LIQUID universe (all NSE stocks, not just F&O): the `topN`
// EQ-series stocks by traded value on `date`, from the cash bhavcopy.
// Returns [{ sym, isin, close, valueCr }] sorted by traded value.
export async function liquidUniverseOn(date, topN = 500) {
  const rows = await cached(`liq_${date}`, async () => {
    const [y, m, d] = date.split("-");
    const mon = MON[Number(m) - 1];
    const out = [];
    if (date >= "2024-07-08") {
      const txt = await getZipText(`https://nsearchives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_${y}${m}${d}_F_0000.csv.zip`);
      if (!txt) return null;
      const { head, rows: R } = parseCsv(txt);
      const iS = head.indexOf("TckrSymb"), iSer = head.indexOf("SctySrs"), iI = head.indexOf("ISIN");
      const iC = head.indexOf("ClsPric"), iV = head.indexOf("TtlTrfVal");
      for (const r of R) if (r[iSer] === "EQ") out.push({ sym: r[iS], isin: r[iI], close: +r[iC], valueCr: +r[iV] / 1e7 });
    } else {
      const txt = await getZipText(`https://nsearchives.nseindia.com/content/historical/EQUITIES/${y}/${mon}/cm${d}${mon}${y}bhav.csv.zip`);
      if (!txt) return null;
      const { head, rows: R } = parseCsv(txt);
      const iS = head.indexOf("SYMBOL"), iSer = head.indexOf("SERIES"), iI = head.indexOf("ISIN");
      const iC = head.indexOf("CLOSE"), iV = head.indexOf("TOTTRDVAL");
      for (const r of R) if (r[iSer] === "EQ") out.push({ sym: r[iS], isin: r[iI], close: +r[iC], valueCr: +r[iV] / 1e7 });
    }
    out.sort((a, b) => b.valueCr - a.valueCr);
    return out.slice(0, 800); // cache a bit more than needed
  });
  // Company shares only: ETFs / fund units (ISIN "INF...") also trade in the
  // EQ series but are not stocks (liquid ETFs would game the low-vol rank).
  return rows ? rows.filter((r) => r.isin?.startsWith("INE")).slice(0, topN) : null;
}
