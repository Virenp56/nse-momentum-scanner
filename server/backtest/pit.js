// server/backtest/pit.js
// Point-in-time F&O stock universe from NSE archive bhavcopies, to avoid the
// survivorship bias of using TODAY's F&O list for past dates.
//
// For the first trading day of each month we read the F&O bhavcopy (which
// stocks had stock futures that day) and map each symbol to its ISIN
// (new-format files carry the ISIN; for old ones we use the cash bhavcopy).

import zlib from "zlib";
import { cached } from "./lib.js";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
const MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

// Minimal single-entry ZIP reader using the central directory.
function unzipFirst(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("not a zip");
  const cd = buf.readUInt32LE(eocd + 16);
  const method = buf.readUInt16LE(cd + 10);
  const compSize = buf.readUInt32LE(cd + 20);
  const local = buf.readUInt32LE(cd + 42);
  const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
  const data = buf.subarray(start, start + compSize);
  return (method === 0 ? data : zlib.inflateRawSync(data)).toString("utf-8");
}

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
