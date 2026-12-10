import { randomBytes } from "crypto";
import fs from "fs";
import path from "path";

export type LocalDoc = Record<string, unknown> & { _id?: string };

interface LocalDbSchema {
  inventory: LocalDoc[];
  lead_times: LocalDoc[];
  inquiries: LocalDoc[];
}

const DB_FILE_PATH = path.join(process.cwd(), "data", "shunt_db.json");

function ensureDbFile(): LocalDbSchema {
  const dir = path.dirname(DB_FILE_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  if (!fs.existsSync(DB_FILE_PATH)) {
    const empty: LocalDbSchema = { inventory: [], lead_times: [], inquiries: [] };
    fs.writeFileSync(DB_FILE_PATH, JSON.stringify(empty, null, 2), "utf-8");
    return empty;
  }
  const raw = fs.readFileSync(DB_FILE_PATH, "utf-8");
  const parsed = JSON.parse(raw) as Partial<LocalDbSchema>;
  return {
    inventory: Array.isArray(parsed.inventory) ? parsed.inventory : [],
    lead_times: Array.isArray(parsed.lead_times) ? parsed.lead_times : [],
    inquiries: Array.isArray(parsed.inquiries) ? parsed.inquiries : [],
  };
}

function writeDbFile(data: LocalDbSchema): void {
  const dir = path.dirname(DB_FILE_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(DB_FILE_PATH, JSON.stringify(data, null, 2), "utf-8");
}

function matchesCondition(value: unknown, condition: unknown): boolean {
  if (
    condition !== null &&
    typeof condition === "object" &&
    !Array.isArray(condition)
  ) {
    const ops = condition as Record<string, unknown>;
    if ("$elemMatch" in ops) {
      if (!Array.isArray(value)) return false;
      return value.some((el) => matchesCondition(el, ops.$elemMatch));
    }
    if ("$in" in ops) {
      return Array.isArray(ops.$in) && ops.$in.includes(value);
    }
    if ("$ne" in ops && value === ops.$ne) {
      return false;
    }
    if ("$gt" in ops && (typeof value !== "number" || value <= Number(ops.$gt))) {
      return false;
    }
    if ("$gte" in ops && (typeof value !== "number" || value < Number(ops.$gte))) {
      return false;
    }
    if ("$lt" in ops && (typeof value !== "number" || value >= Number(ops.$lt))) {
      return false;
    }
    if ("$lte" in ops && (typeof value !== "number" || value > Number(ops.$lte))) {
      return false;
    }
    return true;
  }
  return value === condition;
}

function matchesFilter(doc: LocalDoc, filter: Record<string, unknown>): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === "$or" && Array.isArray(condition)) {
      return condition.some((sub) => matchesFilter(doc, sub as Record<string, unknown>));
    }
    return matchesCondition(doc[key], condition);
  });
}

function makeObjectIdHex(): string {
  return randomBytes(12).toString("hex");
}

class LocalCursor {
  private docs: LocalDoc[];
  private projection: Record<string, number> | null = null;

  constructor(docs: LocalDoc[]) {
    this.docs = docs;
  }

  project(spec: Record<string, number>): LocalCursor {
    this.projection = spec;
    return this;
  }

  async toArray(): Promise<LocalDoc[]> {
    if (!this.projection) return this.docs;
    const includeKeys = Object.entries(this.projection)
      .filter(([, v]) => v === 1)
      .map(([k]) => k);
    return this.docs.map((doc) => {
      const out: LocalDoc = {};
      if ("_id" in doc) out._id = doc._id;
      for (const key of includeKeys) {
        out[key] = doc[key];
      }
      return out;
    });
  }
}

class LocalCollection {
  private name: keyof LocalDbSchema;

  constructor(name: keyof LocalDbSchema) {
    this.name = name;
  }

  async countDocuments(filter: Record<string, unknown> = {}): Promise<number> {
    const db = ensureDbFile();
    const docs = db[this.name];
    if (Object.keys(filter).length === 0) return docs.length;
    return docs.filter((d) => matchesFilter(d, filter)).length;
  }

  find(filter: Record<string, unknown> = {}): LocalCursor {
    const db = ensureDbFile();
    const docs = db[this.name].filter((d) => matchesFilter(d, filter));
    return new LocalCursor(docs);
  }

  async insertOne(doc: LocalDoc): Promise<{ insertedId: string }> {
    const db = ensureDbFile();
    const _id = doc._id ? String(doc._id) : makeObjectIdHex();
    db[this.name].push({ ...doc, _id });
    writeDbFile(db);
    return { insertedId: _id };
  }

  async insertMany(docs: LocalDoc[]): Promise<{ insertedIds: string[] }> {
    const db = ensureDbFile();
    const insertedIds: string[] = [];
    for (const doc of docs) {
      const _id = doc._id ? String(doc._id) : makeObjectIdHex();
      db[this.name].push({ ...doc, _id });
      insertedIds.push(_id);
    }
    writeDbFile(db);
    return { insertedIds };
  }
}

export class LocalShuntDb {
  collection(name: keyof LocalDbSchema): LocalCollection {
    return new LocalCollection(name);
  }
}

export function getLocalShuntDb(): LocalShuntDb {
  return new LocalShuntDb();
}
