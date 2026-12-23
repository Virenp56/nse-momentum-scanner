// src/pcNews.js
// News collected on the user's PC and sent to the server (NSE and BSE both
// refuse Render's address).
//   collectNews()  runs on the PC (scripts/send-news.js)
//   cleanNews()    checks what arrives at POST /api/news/import
//   importNews()   saves it into the brief and the holiday list

import { withBrowserJob } from "./nse.js";
import { getDoc, setDoc } from "./db.js";
import { fetchEventLists, istToday, keepLastGoodNews } from "./brief.js";
import { bseNews } from "./bseNews.js";
import { refreshHolidays, saveHolidays, previousSession } from "./holidays.js";

export async function collectNews() {
  const today = istToday(), errors = [];
  // the holiday list first: it decides which day was the last session
  const holidays = await refreshHolidays().catch((e) => { errors.push(`holidays: ${e.message.slice(0, 100)}`); return null; });
  const lastSession = await previousSession(today);
  const lists = await withBrowserJob(() => fetchEventLists(today, lastSession, errors));
  let source = lists.meetings && lists.actions ? "NSE" : null;
  if (!source) {
    const b = await bseNews(today, lastSession).catch((e) => { errors.push(`BSE: ${e.message.slice(0, 100)}`); return null; });
    if (b) { lists.meetings ||= b.meetings; lists.actions ||= b.actions; source = "BSE"; }
  }
  return { day: today, source, ...lists, holidays, errors };
}

const DATE = /^\d{4}-\d{2}-\d{2}$/, TIME = /^\d{2}:\d{2}$/, SYMBOL = /^[A-Z0-9&_-]{1,30}$/;
const text = (s, n) => (typeof s === "string" ? s.slice(0, n) : "");
const list = (x, map, max) => (Array.isArray(x) ? x.slice(0, max).map((r) => (r && typeof r === "object" ? map(r) : null)).filter(Boolean) : null);
const event = (r, dateField) => SYMBOL.test(r.symbol) && DATE.test(r[dateField]);

// Only known fields in known forms; null = that list was not collected.
export function cleanNews(body) {
  const b = body && typeof body === "object" ? body : {};
  return {
    day: DATE.test(b.day) ? b.day : null,
    source: ["NSE", "BSE"].includes(b.source) ? b.source : null,
    meetings: list(b.meetings, (r) => event(r, "date") && { symbol: r.symbol, date: r.date, purpose: text(r.purpose, 200), desc: text(r.desc, 220), results: r.results === true }, 5000),
    actions: list(b.actions, (r) => event(r, "exDate") && { symbol: r.symbol, exDate: r.exDate, subject: text(r.subject, 200) }, 3000),
    announcements: list(b.announcements, (r) => event(r, "date") && { symbol: r.symbol, date: r.date, time: TIME.test(r.time) ? r.time : null, subject: text(r.subject, 200), text: text(r.text, 240), link: /^https:\/\//.test(r.link) ? text(r.link, 400) : null }, 5000),
    ban: b.ban && DATE.test(b.ban.forDate) && Array.isArray(b.ban.symbols) ? { forDate: b.ban.forDate, symbols: b.ban.symbols.filter((s) => SYMBOL.test(s)).slice(0, 300) } : null,
    holidays: list(b.holidays, (r) => DATE.test(r.date) && { date: r.date, name: text(r.name, 100) }, 60),
  };
}

// Lists that are null keep their last good version. Returns the log text.
export async function importNews(body) {
  const today = istToday(), n = cleanNews(body);
  if (n.day !== today) throw Object.assign(new Error(`news is for ${n.day || "an unknown day"}, today is ${today}`), { status: 400 });
  if (![n.meetings, n.actions, n.announcements, n.holidays].some((x) => x?.length)) throw Object.assign(new Error("nothing usable in the news"), { status: 400 });
  if (n.holidays?.length) await saveHolidays(n.holidays);
  const lastSession = await previousSession(today);
  const prev = await getDoc("brief");
  await setDoc("brief", {
    // a first import before any brief exists gets the brief's empty form
    ...(prev || { builtAt: null, date: today, lastSession, global: [], india: [], preopen: { date: null, isToday: false, topGainers: [], topLosers: [] }, fiiDii: [], deals: [], errors: [] }),
    ...keepLastGoodNews(n, prev, today, lastSession),
    ...(n.ban ? { ban: n.ban } : prev?.ban ? {} : { ban: { forDate: null, symbols: [] } }),
    ...(n.meetings && n.actions && n.source ? { newsSource: `PC (${n.source})` } : {}),
    pcNewsAt: new Date().toISOString(),
  });
  const c = (x) => (x ? x.length : "not collected");
  return `from the PC (${n.source || "no source"}): meetings ${c(n.meetings)}, ex-dates ${c(n.actions)}, announcements ${c(n.announcements)}, holidays ${c(n.holidays)}`;
}
