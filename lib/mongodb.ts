import { Db, MongoClient } from "mongodb";
import { getLocalShuntDb, LocalShuntDb } from "@/lib/local-db";

declare global {
  var _mongoClientPromise: Promise<MongoClient> | undefined;
  var _mongoIndexesPromise: Promise<void> | undefined;
}

export function isPlaceholderMongoUri(uri?: string): boolean {
  return !uri || uri.includes("<user>") || uri.includes("<pass>") || uri.includes("<cluster>");
}

async function ensureIndexes(db: Db): Promise<void> {
  if (!global._mongoIndexesPromise) {
    global._mongoIndexesPromise = Promise.all([
      db.collection("inventory").createIndex(
        { phase: 1, secondary_v: 1, kva: 1, primary_kv_options: 1 },
        { background: true }
      ),
      db.collection("inventory").createIndex(
        { dealer: 1, stock_id: 1, source_url: 1 },
        { unique: true, background: true }
      ),
      db.collection("lead_times").createIndex(
        { category: 1, kva_min: 1, kva_max: 1 },
        { background: true }
      ),
      db.collection("lead_times").createIndex({ source_hash: 1 }, { background: true }),
    ])
      .then(() => undefined)
      .catch(() => {
        global._mongoIndexesPromise = undefined;
      });
  }
  return global._mongoIndexesPromise;
}

export async function getShuntDb(): Promise<Db | LocalShuntDb> {
  const uri = process.env.MONGODB_URI;
  if (isPlaceholderMongoUri(uri)) {
    if (process.env.VERCEL === "1") {
      throw new Error("MONGODB_URI must be configured on Vercel.");
    }
    return getLocalShuntDb();
  }
  if (!global._mongoClientPromise) {
    global._mongoClientPromise = new MongoClient(uri!, { maxPoolSize: 10 }).connect();
  }
  const db = (await global._mongoClientPromise).db("shunt");
  await ensureIndexes(db);
  return db;
}
