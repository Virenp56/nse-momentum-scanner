// server/backtest/option_strikes_data.js
// Open interest per strike on the evening before each trade (nearest expiry), for
// the falling stocks of the next morning and NIFTY. From NSE's public daily F&O
// file; only this small summary is kept (cache: fostr_<date>). For five_factors_data.js.
// Usage: CP=cp_0.json,.. node backtest/option_strikes_data.js
import fs from "fs";
import path from "path";
import { CACHE_DIR, cached } from "./lib.js";
import { unzipFirst } from "../src/zip.js";

const NSE = "https://nsearchives.nseindia.com", UA = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" };
const MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"], sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (s) => { const m = /^(\d{2})-([A-Za-z]{3})-(\d{4})$/.exec(s); return m ? `${m[3]}-${String(MON.indexOf(m[2].toUpperCase()) + 1).padStart(2, "0")}-${m[1]}` : s; };
const C = process.env.CP.split(",").flatMap((f) => JSON.parse(fs.readFileSync(f, "utf8"))), want = new Map(), cal = [];
for (let y = 2022; y <= 2026; y++) { let j = null; for (const k of [`uxdy_RELIANCE_${y}`, ...Array.from({ length: 16 }, (_, i) => `uxdy_RELIANCE_${y}_2026-12-${30 - i}`)]) { try { j = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, k), "utf8")); break; } catch { /* next name */ } } for (const c of j?.data?.candles || []) cal.push(c[0].slice(0, 10)); }
cal.sort();
for (const x of C) { const pd = cal.filter((d) => d < x.date).at(-1); if (!want.has(pd)) want.set(pd, { date: x.date, S: new Set(["NIFTY"]) }); want.get(pd).S.add(x.s); }
async function get(url) {
  for (let i = 0; i < 3; i++) {
    const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(40000) }).catch(() => null);
    if (r?.ok) return Buffer.from(await r.arrayBuffer());
    if (r?.status === 404) return null;
    if (r?.status === 403) throw new Error("NSE refused (403)");
    await sleep(2000 * (i + 1));
  }
  throw new Error("no answer: " + url);
}
let done = 0, refused = 0; const work = [...want], bad = [], t0 = Date.now();
await Promise.all([1, 2, 3].map(async () => {
  for (let w; refused < 5 && (w = work.shift()); ) {
    const [d, { date, S }] = w;
    try {
      await cached(`fostr_${d}`, async () => {
        const [y, m, dd] = d.split("-");
        const buf = (await get(`${NSE}/content/fo/BhavCopy_NSE_FO_0_0_0_${y}${m}${dd}_F_0000.csv.zip`)) || (await get(`${NSE}/content/historical/DERIVATIVES/${y}/${MON[m - 1]}/fo${dd}${MON[m - 1]}${y}bhav.csv.zip`));
        if (!buf) throw new Error("no file");
        const L = unzipFirst(buf).split(/\r?\n/), h = L[0].split(",").map((x) => x.trim()), at = (n) => h.indexOf(n), R = {};
        const I = h.includes("TckrSymb") ? { t: at("FinInstrmTp"), s: at("TckrSymb"), e: at("XpryDt"), k: at("StrkPric"), o: at("OptnTp"), c: at("ClsPric"), oi: at("OpnIntrst") } : { t: at("INSTRUMENT"), s: at("SYMBOL"), e: at("EXPIRY_DT"), k: at("STRIKE_PR"), o: at("OPTION_TYP"), c: at("CLOSE"), oi: at("OPEN_INT") };
        for (const l of L.slice(1)) {
          const c = l.split(","), s = c[I.s]?.trim(); if (!s || !S.has(s)) continue;
          const e = iso(c[I.e].trim()), fut = /^FUT|^STF$|^IDF$/.test(c[I.t].trim()), q = ((R[s] ||= {})[e] ||= { f: null, C: {}, P: {} }); if (e < date) continue;
          if (fut) q.f = +c[I.c]; else if (+c[I.oi]) q[c[I.o].trim() === "CE" ? "C" : "P"][+c[I.k]] = [+c[I.oi], +c[I.c]];
        }
        const out = {}; for (const s in R) { const es = Object.keys(R[s]).filter((e) => e >= date).sort(), e = es.find((x) => Object.keys(R[s][x].C).length); out[s] = e ? { e, f: R[s][e].f ?? es.map((x) => R[s][x].f).find(Boolean) ?? null, C: R[s][e].C, P: R[s][e].P } : null; }
        return out;
      });
    } catch (e) { bad.push(`${d} ${e.message}`); if (/refused/.test(e.message)) refused++; }
    if (++done % 100 === 0) console.log(`${done}/${want.size}, ${((Date.now() - t0) / 1000).toFixed(0)} s, failed ${bad.length}`);
  }
}));
console.log(`done ${done}/${want.size}, failed ${bad.length}: ${bad.slice(0, 8).join("; ")}`);
process.exit(0);
