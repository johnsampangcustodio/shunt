import { randomBytes } from "crypto";
import fs from "fs";
import path from "path";

export type LocalDoc = Record<string, unknown> & { _id?: string };
type CollectionName = "inventory" | "lead_times" | "inquiries";
type LocalDbSchema = Record<CollectionName, LocalDoc[]>;

const DB_FILE_PATH = path.join(process.cwd(), "data", "shunt_db.json");

declare global {
  var _localShuntCache: { mtimeMs: number; data: LocalDbSchema } | undefined;
}

function readDb(): LocalDbSchema {
  const dir = path.dirname(DB_FILE_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(DB_FILE_PATH)) {
    const empty: LocalDbSchema = { inventory: [], lead_times: [], inquiries: [] };
    fs.writeFileSync(DB_FILE_PATH, JSON.stringify(empty, null, 2), "utf-8");
    global._localShuntCache = { mtimeMs: fs.statSync(DB_FILE_PATH).mtimeMs, data: empty };
    return empty;
  }

  const mtimeMs = fs.statSync(DB_FILE_PATH).mtimeMs;
  if (global._localShuntCache && global._localShuntCache.mtimeMs === mtimeMs) {
    return global._localShuntCache.data;
  }

  const parsed = JSON.parse(fs.readFileSync(DB_FILE_PATH, "utf-8")) as Partial<LocalDbSchema>;
  const data: LocalDbSchema = {
    inventory: Array.isArray(parsed.inventory) ? parsed.inventory : [],
    lead_times: Array.isArray(parsed.lead_times) ? parsed.lead_times : [],
    inquiries: Array.isArray(parsed.inquiries) ? parsed.inquiries : [],
  };
  global._localShuntCache = { mtimeMs, data };
  return data;
}

function writeDb(data: LocalDbSchema): void {
  const dir = path.dirname(DB_FILE_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${DB_FILE_PATH}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf-8");
  fs.renameSync(tmpPath, DB_FILE_PATH);
  global._localShuntCache = { mtimeMs: fs.statSync(DB_FILE_PATH).mtimeMs, data };
}

function matchesCondition(value: unknown, cond: unknown): boolean {
  if (cond === null || typeof cond !== "object" || Array.isArray(cond)) return value === cond;
  const ops = cond as Record<string, unknown>;
  if ("$elemMatch" in ops) return Array.isArray(value) && value.some((el) => matchesCondition(el, ops.$elemMatch));
  if ("$in" in ops) return Array.isArray(ops.$in) && ops.$in.includes(value);
  if ("$ne" in ops && value === ops.$ne) return false;
  if ("$gt" in ops && (typeof value !== "number" || value <= Number(ops.$gt))) return false;
  if ("$gte" in ops && (typeof value !== "number" || value < Number(ops.$gte))) return false;
  if ("$lt" in ops && (typeof value !== "number" || value >= Number(ops.$lt))) return false;
  if ("$lte" in ops && (typeof value !== "number" || value > Number(ops.$lte))) return false;
  return true;
}

function matchesFilter(doc: LocalDoc, filter: Record<string, unknown>): boolean {
  return Object.entries(filter).every(([k, cond]) =>
    k === "$or" && Array.isArray(cond)
      ? cond.some((sub) => matchesFilter(doc, sub as Record<string, unknown>))
      : matchesCondition(doc[k], cond)
  );
}

class LocalCursor {
  private projection: Record<string, number> | null = null;
  constructor(private docs: LocalDoc[]) {}

  project(spec: Record<string, number>): LocalCursor {
    this.projection = spec;
    return this;
  }

  async toArray(): Promise<LocalDoc[]> {
    if (!this.projection) return this.docs.map((doc) => ({ ...doc }));
    const keys = Object.entries(this.projection).filter(([, v]) => v === 1).map(([k]) => k);
    return this.docs.map((doc) => {
      const out: LocalDoc = {};
      if ("_id" in doc && this.projection?._id !== 0) out._id = doc._id;
      for (const k of keys) out[k] = doc[k];
      return out;
    });
  }
}

class LocalCollection {
  constructor(private name: CollectionName) {}

  async countDocuments(filter: Record<string, unknown> = {}): Promise<number> {
    const docs = readDb()[this.name];
    return Object.keys(filter).length === 0 ? docs.length : docs.filter((d) => matchesFilter(d, filter)).length;
  }

  find(filter: Record<string, unknown> = {}): LocalCursor {
    return new LocalCursor(readDb()[this.name].filter((d) => matchesFilter(d, filter)));
  }

  async insertOne(doc: LocalDoc): Promise<{ insertedId: string }> {
    return { insertedId: (await this.insertMany([doc])).insertedIds[0] };
  }

  async insertMany(docs: LocalDoc[]): Promise<{ insertedIds: string[] }> {
    const current = readDb();
    const next: LocalDbSchema = {
      inventory: [...current.inventory],
      lead_times: [...current.lead_times],
      inquiries: [...current.inquiries],
    };
    const insertedIds = docs.map((doc) => {
      const _id = doc._id ? String(doc._id) : randomBytes(12).toString("hex");
      next[this.name].push({ ...doc, _id });
      return _id;
    });
    writeDb(next);
    return { insertedIds };
  }
}

export class LocalShuntDb {
  collection(name: CollectionName): LocalCollection {
    return new LocalCollection(name);
  }
}

export function getLocalShuntDb(): LocalShuntDb {
  return new LocalShuntDb();
}
