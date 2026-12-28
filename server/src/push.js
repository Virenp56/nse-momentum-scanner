// src/push.js
// Phone notifications (Web Push) for the installed app: the 09:28 pick and the
// 09:30 check. Free, no account: the phone's browser gives an address at its
// push service (Google for Chrome) and the server sends to it. The key pair is
// made once and kept in the database, never shown or committed.
// Alerts only repeat what the Today tab shows; the scans never wait for them.

import { generateVAPIDKeys, sendNotification } from "web-push";
import { getDoc, setDoc } from "./db.js";
import { logNote } from "./jobs.js";

const MAX_PHONES = 10;
const SITE = (process.env.CLIENT_ORIGIN || "").split(",").find((x) => x.startsWith("https://")) || "https://nse-momentum-scanner.netlify.app";
// only real push services: the server must not be made to call other addresses
const SERVICES = [/^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /^web\.push\.apple\.com$/, /\.notify\.windows\.com$/];

let keysPending = null;
const keys = () => (keysPending ||= (async () => {
  const saved = await getDoc("pushkeys");
  if (saved?.publicKey && saved?.privateKey) return saved;
  const made = generateVAPIDKeys();
  await setDoc("pushkeys", made);
  return made;
})().catch((e) => { keysPending = null; throw e; }));
export const publicKey = async () => (await keys()).publicKey;

let queue = Promise.resolve(); // one change of the list at a time
const change = (fn) => (queue = queue.catch(() => {}).then(async () => {
  const list = (await getDoc("pushsubs")) || [];
  const next = await fn(list);
  if (next) await setDoc("pushsubs", next);
}));
const bad = (text) => Object.assign(new Error(text), { status: 400 });

export async function subscribe(sub) {
  let host = "";
  try { const u = new URL(sub?.endpoint); if (u.protocol === "https:" && !u.port) host = u.hostname; } catch { /* checked below */ }
  const ok = (s, n) => typeof s === "string" && /^[\w-]+=*$/.test(s) && s.length <= n;
  if (!SERVICES.some((r) => r.test(host)) || sub.endpoint.length > 1000 || !ok(sub.keys?.p256dh, 120) || !ok(sub.keys?.auth, 60)) throw bad("not a valid notification address");
  await change((list) => {
    const others = list.filter((x) => x.endpoint !== sub.endpoint);
    if (others.length >= MAX_PHONES) throw bad(`already ${MAX_PHONES} devices with alerts`);
    return [...others, { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, at: new Date().toISOString() }];
  });
}
export const unsubscribe = (endpoint) => change((list) => list.filter((x) => x.endpoint !== endpoint));

// Sends to every phone (or one). Phones that removed the app are forgotten.
// TTL: a phone without signal for 5 minutes gets nothing rather than old news.
async function send(message, only = null) {
  const list = ((await getDoc("pushsubs")) || []).filter((x) => !only || x.endpoint === only);
  if (!list.length) return { sent: 0, of: 0, errors: [] };
  const { publicKey: pub, privateKey } = await keys(), gone = [], errors = [];
  await Promise.all(list.map((s) => sendNotification({ endpoint: s.endpoint, keys: s.keys }, JSON.stringify(message), {
    vapidDetails: { subject: SITE, publicKey: pub, privateKey }, TTL: 300, urgency: "high", timeout: 10000,
  }).catch((e) => {
    if (e.statusCode === 404 || e.statusCode === 410) gone.push(s.endpoint);
    errors.push(e.statusCode ? `HTTP ${e.statusCode}` : e.message.slice(0, 60));
  })));
  if (gone.length) await change((l) => l.filter((x) => !gone.includes(x.endpoint)));
  return { sent: list.length - errors.length, of: list.length, errors };
}

let lastTest = 0;
export async function sendTest(endpoint) {
  if (Date.now() - lastTest < 3000) throw Object.assign(new Error("wait a few seconds"), { status: 429 });
  lastTest = Date.now();
  const r = await send({ title: "Test alert", body: "Alerts work. On trading days the first one comes at about 9:12.", tag: "test" }, String(endpoint || "-"));
  if (!r.sent) throw bad(r.of ? `not delivered: ${r.errors.join(", ")}` : "this device is not registered");
}

// ---- texts --------------------------------------------------------------------
const rs = (n) => `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const loadedEnough = (lk) => !(lk.coverage?.total && lk.coverage.loaded < lk.coverage.total * 0.8);

// After the 09:28 preview. now: "HH:MM". null = nothing useful to say (any more).
export function likelyAlert(day, now) {
  const lk = day?.likely;
  if (now >= "09:30") return null;
  if (!lk || !loadedEnough(lk)) return { title: "Prices failed to load", body: "Do not sell at 9:29. Wait for the 9:30 check." };
  const c = lk.candidates?.[0];
  if (c) return { title: `Likely pick: ${c.symbol} (short)`, body: `${c.changePct}% at ${rs(c.price)}. Sell at market at about 9:29, then place the stop 1% above your fill. Check again at 9:30.` };
  if (lk.lowTraded) return { title: "No trade today", body: `${lk.lowTraded.symbol} had too little traded (${rs(lk.lowTraded.crore)} Cr).` };
  return { title: "No trade today", body: "No stock fits the rules at 9:28." };
}

// After the 09:30 scan, or when it failed / is late (no scan saved yet).
export function checkAlert(day, time = "09:30") {
  const lk = day?.likely?.for === time && day.likely.at < time ? day.likely : null, usable = lk && loadedEnough(lk);
  const sold = usable ? lk.candidates?.[0]?.symbol : null, scan = day?.scans?.find((s) => s.time === time), pick = scan?.recommendations?.topPicks?.[0];
  if (!scan) return sold ? { title: `${sold}: not confirmed yet`, body: "The 9:30 check is late. Keep your stop in place and open the app." }
    : usable ? null : { title: "No answer yet", body: "The 9:30 check is late or failed. Do not sell yet. Open the app." };
  if (sold) return pick?.symbol === sold
    ? { title: `Hold ${sold}`, body: "The 9:30 check shows the same stock. Hold until your target, your stop or 15:15." }
    : { title: `BUY BACK ${sold}`, body: `The 9:30 check shows ${pick ? pick.symbol : "no stock"}. Close ${sold} now${pick ? ` and do not take ${pick.symbol}` : ""}.` };
  if (usable) return null; // "no trade today" was already sent at 09:28
  if (!pick) return { title: "No trade today", body: "No stock fits the rules at 9:30." };
  return { title: `9:30 pick: ${pick.symbol} (short)`, body: pick.lateMins >= 2 ? "This answer came late. Open the app before you sell." : `About ${rs(pick.entry)}. Sell at market at about 9:31, then place the stop 1% above your fill.` };
}

// Sends once per day and kind, even after a restart. Never throws.
let alerts = Promise.resolve(); // one at a time, so two scans cannot both send it
export const alertOnce = (kind, date, message) => (alerts = alerts.then(() => sendOnce(kind, date, message)));
const sentHere = new Set(); // saves a database read for repeated calls
async function sendOnce(kind, date, message) {
  if (!message || sentHere.has(`${date} ${kind} ${message.title}`)) return;
  try {
    const key = `${date} ${kind} ${message.title}`, sent = (await getDoc("pushsent"))?.keys || [];
    sentHere.add(key);
    if (sent.includes(key)) return;
    await setDoc("pushsent", { keys: [...sent, key].slice(-60) });
    const r = await send({ ...message, tag: kind }); // own tag: a new alert does not hide another kind
    if (r.of) await logNote("alert", "system", `"${message.title}" sent to ${r.sent} of ${r.of} devices${r.errors.length ? ` (${r.errors.join(", ")})` : ""}`, r.sent > 0);
  } catch (e) {
    sentHere.delete(`${date} ${kind} ${message.title}`); // not saved as sent: may be tried again
    console.error("[alert]", e.message);
  }
}
