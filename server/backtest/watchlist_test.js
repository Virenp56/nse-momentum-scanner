// server/backtest/watchlist_test.js
// 2026-12-24: the 09:28 preview and the 09:30 scan each asked Upstox for all
// ~219 F&O stocks, Upstox refused (HTTP 429) and the 09:30 answer came at
// 09:38. Can all stocks be asked once at 09:20 instead, then only those down
// A% at 09:20 for the 09:28 preview, and of these only those down B% at 09:28
// for the 09:30 scan? For every day of 4 years: are both picks still the same?
// "+R": stocks with results today / last session are always asked.
// Same data and pick rules as avoid_losers_test.js.
// AT = time of the first pass (default 09:20; 09:16 = only the 09:15 candle).
// Usage: AT=09:17 YEAR=0..3 OUT=file.json node --max-old-space-size=3000 backtest/watchlist_test.js
//        then: node backtest/watchlist_test.js y0.json y1.json y2.json y3.json
import fs from "fs";
import path from "path";
import { loadData, toMin, CACHE_DIR } from "./lib.js";
import { boardMeetingsIn, corporateActionsIn } from "./newsdata.js";

const COMBOS = [0, 0.01, 0.25, 0.5, 1].flatMap((a) => [0, 1, 1.5, 2].filter((b) => b >= a || !b).flatMap((b) => [false, true].map((r) => ({ a, b, r, k: `${a}/${b}${r ? "+R" : ""}` }))));
if (process.argv.length > 2) {
  const D = process.argv.slice(2).flatMap((f) => JSON.parse(fs.readFileSync(f, "utf8"))), med = (v, p) => [...v].sort((x, y) => x - y)[Math.floor(p * (v.length - 1))];
  console.log(`${D.length} days; 09:28 pick on ${D.filter((d) => d.f28).length}, 09:30 pick on ${D.filter((d) => d.f30).length}`);
  console.table(COMBOS.map(({ k }) => {
    const x = D.filter((d) => d.c[k][0] !== d.f28), y = D.filter((d) => d.c[k][1] !== d.f30);
    return { "A/B": k, "09:28 differs": x.length, "09:30 differs": y.length, "asked 09:28": `${med(D.map((d) => d.c[k][2]), 0.5)} (95%: ${med(D.map((d) => d.c[k][2]), 0.95)}, max ${med(D.map((d) => d.c[k][2]), 1)})`, "asked 09:30": `${med(D.map((d) => d.c[k][3]), 0.5)} (95%: ${med(D.map((d) => d.c[k][3]), 0.95)}, max ${med(D.map((d) => d.c[k][3]), 1)})`, days: [...new Set([...x, ...y])].slice(0, 4).map((d) => `${d.date} ${d.f28}/${d.f30}>${d.c[k][0]}/${d.c[k][1]}`).join(" ") };
  }));
  process.exit(0);
}
const AT = process.env.AT || "09:20";
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const y = Number(process.env.YEAR || 0), end = new Date("2026-12-17T00:00:00Z"); // the cached snapshot
end.setUTCDate(end.getUTCDate() - 365 * (3 - y) - (y < 3 ? 1 : 0));
const { data, nifty, usable, tradingDays } = await loadData(y < 3 ? 364 : 365, { endDate: end.toISOString().slice(0, 10), withDelivery: false });
const months = [...new Set(tradingDays.flatMap((d) => [addDays(d, -7).slice(0, 7), d.slice(0, 7)]))], ND = [...nifty.daily.keys()].sort();
const meet = (await Promise.all(months.map(boardMeetingsIn))).flat().filter((m) => m.results), acts = (await Promise.all(months.map(corporateActionsIn))).flat();
const morning = (s, ym) => { // 1-minute mornings saved by likely_1m_test.js
  for (const k of [`um1_${s}_${ym}`, `um1_${s}_${ym}_2026-12-17`]) try { return JSON.parse(fs.readFileSync(path.join(CACHE_DIR, k.replace(/[^a-z0-9._-]/gi, "_")), "utf8")); } catch { /* next name */ }
  return {};
};
const out = [];
for (const ym of [...new Set(tradingDays.map((d) => d.slice(0, 7)))]) {
  const mm = new Map(usable.map((s) => [s, morning(s, ym)]));
  for (const date of tradingDays.filter((d) => d.startsWith(ym))) {
    const pd = ND.filter((d) => d < date).at(-1), rows = [];
    const ex = new Set(acts.filter((a) => a.d === date).map((a) => a.s)), res = new Set(meet.filter((q) => q.d === date || q.d === pd).map((q) => q.s));
    for (const s of usable) {
      const prev = data.get(s).daily.get(pd), m = (mm.get(s)[date] || []).filter((b) => b[0] < toMin("09:28")), bars = (data.get(s).bars.get(date) || []).filter((b) => b.t + 5 <= toMin("09:30"));
      if (!prev || (!bars.length && !m.length)) continue;
      const at20 = m.filter((b) => b[0] < toMin(AT)).at(-1), c = bars.at(-1)?.c, ch = (v) => (v ? (v / prev - 1) * 100 : null);
      rows.push({ s, p20: ch(at20?.[4]), p28: ch(m.at(-1)?.[4]), t28: m.length ? (m.reduce((a, b) => a + b[5], 0) * m.at(-1)[4]) / 1e7 : 0, p30: ch(c), t30: c ? (bars.reduce((a, b) => a + b.v, 0) * c) / 1e7 : 0 });
    }
    const pick = (list, p, t) => {
      const c = list.filter((r) => r[p] != null && -r[p] >= 3 && -r[p] <= 9.5 && r[t] >= 5 && !ex.has(r.s)).sort((a, b) => a[p] - b[p]);
      return (c.find((r) => res.has(r.s)) || c[0])?.s || null;
    };
    const d = { date, f28: pick(rows, "p28", "t28"), f30: pick(rows, "p30", "t30"), c: {} };
    for (const { a, b, r, k } of COMBOS) { // a stock without a price yet is always asked again; a = 0: everything
      const one = a ? rows.filter((x) => x.p20 == null || x.p20 <= -a || (r && res.has(x.s))) : rows, two = b ? one.filter((x) => x.p28 == null || x.p28 <= -b || (r && res.has(x.s))) : one;
      d.c[k] = [pick(one, "p28", "t28"), pick(two, "p30", "t30"), one.length, two.length];
    }
    out.push(d);
  }
}
fs.writeFileSync(process.env.OUT, JSON.stringify(out));
console.log(`year ${y}: ${out.length} days`);
process.exit(0);
