import { Db, MongoClient } from "mongodb";
import { getLocalShuntDb, LocalShuntDb } from "@/lib/local-db";

declare global {
  var _mongoClientPromise: Promise<MongoClient> | undefined;
}

export function isPlaceholderMongoUri(uri?: string): boolean {
  if (!uri) return true;
  return uri.includes("<user>") || uri.includes("<pass>") || uri.includes("<cluster>");
}

export function getMongoClientPromise(): Promise<MongoClient> {
  const uri = process.env.MONGODB_URI;
  if (!uri || isPlaceholderMongoUri(uri)) {
    throw new Error("MONGODB_URI is not configured with a live MongoDB URI");
  }
  if (!global._mongoClientPromise) {
    const client = new MongoClient(uri);
    global._mongoClientPromise = client.connect();
  }
  return global._mongoClientPromise;
}

export async function getShuntDb(): Promise<Db | LocalShuntDb> {
  const uri = process.env.MONGODB_URI;
  if (isPlaceholderMongoUri(uri)) {
    return getLocalShuntDb();
  }
  const client = await getMongoClientPromise();
  return client.db("shunt");
}
