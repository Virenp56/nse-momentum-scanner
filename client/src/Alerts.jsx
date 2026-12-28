// Phone alerts on / off for this device (More page). The server sends them:
// server/src/push.js; public/sw.js shows them.
import { useEffect, useState } from 'react';
import { api } from './api';

const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const bytes = (b64) => Uint8Array.from(atob(b64.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const sameKey = (sub, key) => { const a = new Uint8Array(sub.options.applicationServerKey || []), b = bytes(key); return a.length === b.length && a.every((x, i) => x === b[i]); };

async function connect() {
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  const { key } = (await api.get('/push/key', { timeout: 70000 })).data;
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, key)) { await sub.unsubscribe(); sub = null; }
  sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) });
  await api.post('/push/subscribe', sub.toJSON());
  return sub;
}
const current = async () => (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();

// On every start: renew this device's address if alerts are on (it can change).
export function renewAlerts() {
  if (supported && Notification.permission === 'granted') current().then((s) => s && connect()).catch(() => {});
}

export function Alerts() {
  const [on, setOn] = useState(false), [busy, setBusy] = useState(false), [note, setNote] = useState('');
  useEffect(() => { if (supported && Notification.permission === 'granted') current().then((s) => setOn(!!s)).catch(() => {}); }, []);
  const run = async (fn) => {
    setBusy(true); setNote('');
    try { await fn(); } catch (e) { setNote(e.response?.data?.error || e.message || 'It did not work. Try again.'); }
    setBusy(false);
  };
  const test = async (sub) => { await api.post('/push/test', { endpoint: sub.endpoint }); setNote('Test alert sent. It should appear within a few seconds.'); };
  const turnOn = () => run(async () => {
    if ((await Notification.requestPermission()) !== 'granted') throw new Error('Alerts are blocked. Allow notifications for this app in the phone settings, then try again.');
    const sub = await connect(); setOn(true); await test(sub);
  });
  const turnOff = () => run(async () => {
    const sub = await current();
    if (sub) { await api.post('/push/unsubscribe', { endpoint: sub.endpoint }); await sub.unsubscribe(); }
    setOn(false); setNote('Alerts are off on this device.');
  });
  return (
    <section className="settings alerts-settings">
      <div className="section-title"><h2>Phone alerts</h2><span>{on ? 'On for this device' : 'Off for this device'}</span></div>
      {!supported ? <p className="muted">This browser cannot show alerts. On Android, open the site in Chrome and install it. On iPhone, add it to the Home Screen and open it from there.</p> : (
        <>
          <button className={on ? 'action' : 'action primary'} disabled={busy} onClick={on ? turnOff : turnOn}>
            <span>{on ? '✕' : '◔'}</span>
            <div><b>{busy ? 'Please wait…' : on ? 'Turn alerts off' : 'Turn alerts on'}</b><small>Picks, problems, target, stop and 15:10 exit, also when the app is closed</small></div>
            <i>›</i>
          </button>
          {on && (
            <button className="action" disabled={busy} onClick={() => run(async () => test(await connect()))}>
              <span>✓</span><div><b>Send a test alert</b><small>Check that it reaches this device</small></div><i>›</i>
            </button>
          )}
          {note && <p className="muted" role="status">{note}</p>}
        </>
      )}
    </section>
  );
}
