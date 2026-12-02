// src/jobs.js
// Small run log of scheduled / manual jobs (scans, brief, monthly), kept in
// the key-value store (MongoDB in production) so it survives Render restarts.
// Shown on the app's More page: answers "did the 09:10 brief run, and when?".

import { getDoc, setDoc } from "./db.js";

const KEY = "jobs";
const KEEP = 80;
let queue = Promise.resolve(); // serialise writes to the one document

async function record(entry) {
  queue = queue.then(async () => {
    const list = (await getDoc(KEY).catch(() => null)) || [];
    list.unshift(entry);
    await setDoc(KEY, list.slice(0, KEEP));
  }).catch((e) => console.error("Job log write failed:", e.message));
  return queue;
}

// Runs fn and logs { job, trigger, start, ms, ok, result|error }.
// trigger: "schedule" (in-process cron), "external" (cron-job.org), "manual".
export async function logJob(job, trigger, fn) {
  const start = new Date();
  try {
    const out = await fn();
    const result = typeof out === "string" ? out : out?.logText || "done";
    await record({ job, trigger, start: start.toISOString(), ms: Date.now() - start, ok: true, result });
    return out;
  } catch (e) {
    await record({ job, trigger, start: start.toISOString(), ms: Date.now() - start, ok: false, error: String(e.message || e).slice(0, 200) });
    throw e;
  }
}

export async function getJobs(limit = 40) {
  return ((await getDoc(KEY).catch(() => null)) || []).slice(0, limit);
}
