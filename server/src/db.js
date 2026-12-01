// src/db.js
// Tiny key-value store so data survives restarts on hosts with a wiped disk
// (e.g. Render free plan).
//   - MongoDB when MONGODB_URI (or MONGO_URL) is set: collection "kv",
//     one document per key { _id: key, value, updatedAt }
//   - otherwise local JSON files in server/data/<key>.json (development)

import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import mongoose from "mongoose";

const URI = process.env.MONGODB_URI || process.env.MONGO_URL || "";
const DATA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data");

export const storageKind = () => (URI ? "mongodb" : "files");

// ---- MongoDB ------------------------------------------------------------------
let KV = null;
let connecting = null;

async function kv() {
  if (KV) return KV;
  connecting ||= (async () => {
    await mongoose.connect(URI, { serverSelectionTimeoutMS: 10000 });
    const schema = new mongoose.Schema(
      { _id: String, value: mongoose.Schema.Types.Mixed, updatedAt: Date },
      { versionKey: false, minimize: false }
    );
    KV = mongoose.models.kv || mongoose.model("kv", schema, "kv");
    console.log("Storage: MongoDB connected");
    return KV;
  })().catch((err) => {
    connecting = null; // allow a retry on the next call
    throw new Error(`MongoDB connection failed: ${err.message}`);
  });
  return connecting;
}

// ---- files ----------------------------------------------------------------------
const fileFor = (key) => path.join(DATA_DIR, `${key.replace(/[^a-z0-9._-]/gi, "_")}.json`);

// ---- API ------------------------------------------------------------------------
export async function getDoc(key) {
  if (URI) {
    const doc = await (await kv()).findById(key).lean();
    return doc ? doc.value : null;
  }
  try { return JSON.parse(await fs.readFile(fileFor(key), "utf-8")); } catch { return null; }
}

export async function setDoc(key, value) {
  if (URI) {
    await (await kv()).updateOne({ _id: key }, { $set: { value, updatedAt: new Date() } }, { upsert: true });
    return value;
  }
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(fileFor(key), JSON.stringify(value), "utf-8");
  return value;
}

// Keys starting with `prefix`, newest first (e.g. "day:2026-12-01")
export async function listKeys(prefix, limit = 60) {
  if (URI) {
    const docs = await (await kv())
      .find({ _id: { $regex: `^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}` } }, { _id: 1 })
      .sort({ _id: -1 })
      .limit(limit)
      .lean();
    return docs.map((d) => d._id);
  }
  const safe = prefix.replace(/[^a-z0-9._-]/gi, "_");
  const names = await fs.readdir(DATA_DIR).catch(() => []);
  return names
    .filter((n) => n.startsWith(safe) && n.endsWith(".json"))
    .map((n) => prefix + n.slice(safe.length, -5))
    .sort()
    .reverse()
    .slice(0, limit);
}
