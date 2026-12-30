// server/backtest/fo_then_check.js
// Does the live routine's 4-year result depend on stocks that joined F&O only
// later? The tests use today's F&O list. Here only stocks that had futures by
// that date count (daily NSE files saved by safer_factors_data.js).
//  A. the 460 live trades, split by that; B. the pick chosen again among the stocks
//  in F&O then (biggest faller at 09:28, results first where known, no 09:30 check)
// Usage: MS=ms_0.json,.. CP=cp_0.json,.. node backtest/fo_then_check.js
import fs from "fs";
import path from "path";
import { CACHE_DIR } from "./lib.js";
const load = (l) => l.split(",").flatMap((f) => JSON.parse(fs.readFileSync(f, "utf8")));
const T = load(process.env.MS).filter((x) => x.f.crore >= 50).sort((a, b) => (a.date < b.date ? -1 : 1)), C = load(process.env.CP), first = new Map(); let files = 0;
for (let t = Date.parse("2022-12-01"); t <= Date.parse("2026-12-16"); t += 864e5) { const d = new Date(t).toISOString().slice(0, 10); let j; try { j = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, `fosum_${d}`), "utf8")); } catch { continue; } files++; for (const s in j) if (j[s].exps?.length && !first.has(s)) first.set(s, files === 1 ? "0" : d); }
const then = (s, d) => first.has(s) && first.get(s) < d, STY = { "hold to 15:15": [0, 0], "0.5% target": [0.5, 0], "stop to entry": [0, 0.75] };
function trade(x, [tgt, be]) { const i0 = x.m.findIndex((b) => b[0] >= 569), e = x.m[i0][1], pct = (p) => (1 - p / e) * 100; let stop = e * 1.01, low = e, last = e; for (let i = i0; i < x.m.length; i++) { const [t, o, h, l, c] = x.m[i]; if (!x.same && t >= 571) return pct(o) - 0.1; if (h >= stop) return pct(Math.max(stop, i > i0 ? o : 0)) - 0.1; if (tgt && i > i0 && l <= e * (1 - tgt / 100)) return tgt - 0.1; low = Math.min(low, l); if (be && pct(low) >= be) stop = Math.min(stop, e); last = c; } return pct(last) - 0.1; }
const stat = (L) => { let c = 0, pk = 0, dd = 0, w = 0; const h = [0, 0], y = {}; for (const [d, v] of L) { c += v; h[d < "2024-12-01" ? 0 : 1] += v; y[d.slice(0, 4)] = (y[d.slice(0, 4)] || 0) + v; if (v > 0) w++; pk = Math.max(pk, c); dd = Math.min(dd, c - pk); } return { trades: L.length, total: +c.toFixed(1), "per trade": +(c / L.length).toFixed(3), halves: h.map((v) => v.toFixed(0)).join(" / "), years: Object.values(y).map((v) => v.toFixed(0)).join(" / "), "won%": Math.round((100 * w) / L.length), worst: +dd.toFixed(1) }; };
console.log(`${files} daily files`); const rows = {};
for (const [n, o] of Object.entries(STY)) { const f = (g) => stat(T.filter(g).map((x) => [x.date, trade(x, o)])); rows[`${n}: all`] = f(() => true); rows[`${n}: in F&O then`] = f((x) => then(x.s, x.date)); rows[`${n}: joined later`] = f((x) => !then(x.s, x.date)); }
console.table(rows);
const D = new Map(), live = new Map(T.map((x) => [x.date, x])); for (const x of C) { if (!D.has(x.date)) D.set(x.date, []); D.get(x.date).push(x); }
const again = (st) => [...D.keys()].sort().flatMap((d) => { const q = D.get(d).filter((x) => then(x.s, d)).sort((a, b) => a.move - b.move), l = live.get(d); if (!q.length) return []; if (l?.f.results && q.some((x) => x.s === l.s)) return [[d, q.find((x) => x.s === l.s)[st]]]; return [[d, q[0][st]]]; });
const old = (st) => [...D.keys()].sort().map((d) => { const q = D.get(d).sort((a, b) => a.move - b.move), l = live.get(d); return [d, (q.find((x) => l?.f.results && x.s === l.s) || q[0])[st]]; });
console.table({ "B hold: today's list": stat(old("hold")), "B hold: list of that time": stat(again("hold")), "B 0.5% target: today's list": stat(old("quick")), "B 0.5% target: list of that time": stat(again("quick")) });
const c = {}; for (const x of T) if (!then(x.s, x.date)) c[x.s] = (c[x.s] || 0) + 1; console.log("joined later:", Object.entries(c).sort((a, b) => b[1] - a[1]).map((q) => q.join(" ")).join(", "));
process.exit(0);
