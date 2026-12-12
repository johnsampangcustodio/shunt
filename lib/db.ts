import { randomBytes } from "crypto";
import fs from "fs";
import path from "path";
import type { InquiryUpdate, InquiryUpdateInput } from "./inquiry-status.ts";

export interface InventoryRecord {
  _id: string;
  dealer: string;
  source_url: string;
  stock_id: string;
  title: string | null;
  kva: number;
  primary_kv_options: number[];
  primary_config: "delta" | "wye" | null;
  secondary_v: string | null;
  phase: number | null;
  feed_type: string | null;
  fluid: string | null;
  condition: string | null;
  manufacturer: string | null;
  quantity_available: number | null;
  scraped_at: string;
}

export type PublicInventoryRecord = Omit<InventoryRecord, "source_url">;

export interface LeadTimeRecord {
  _id: string;
  category: string;
  kva_min: number;
  kva_max: number;
  oem: string | null;
  lead_time_weeks: number;
  source: string;
  source_hash?: string;
  observed_at: string;
}

export interface InquiryRecord {
  _id: string;
  unit_id: string;
  dealer: string;
  stock_id: string;
  requested_spec: {
    kva: number;
    primary_kv: number;
    primary_config: string;
    secondary_v: string;
    phase: number;
  };
  buyer_email: string;
  buyer_company: string;
  needed_by_date?: string;
  jobsite_zip?: string;
  session_hash?: string;
  created_at: string;
  updates?: InquiryUpdate[];
}

export type PublicInquiryRecord = Omit<InquiryRecord, "buyer_email" | "buyer_company" | "session_hash">;

export interface SurplusSubmissionRecord {
  _id: string;
  kva: number;
  primary_kv: number;
  secondary_v: string;
  phase: number;
  condition: "new_surplus" | "remanufactured" | "used";
  location: string;
  asking_price_usd?: number;
  notes?: string;
  seller_email: string;
  seller_company: string;
  submitted_at: string;
}

export interface ShuntDbData {
  inventory: InventoryRecord[];
  lead_times: LeadTimeRecord[];
  inquiries: InquiryRecord[];
  surplus_submissions?: SurplusSubmissionRecord[];
}

const DB_FILE_PATH = path.join(process.cwd(), "data", "shunt_db.json");

declare global {
  var _shuntDbCache: { mtimeMs: number; data: ShuntDbData } | undefined;
}

export function readShuntDb(): ShuntDbData {
  const dir = path.dirname(DB_FILE_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(DB_FILE_PATH)) {
    const empty: ShuntDbData = { inventory: [], lead_times: [], inquiries: [], surplus_submissions: [] };
    fs.writeFileSync(DB_FILE_PATH, JSON.stringify(empty, null, 2), "utf-8");
    global._shuntDbCache = { mtimeMs: fs.statSync(DB_FILE_PATH).mtimeMs, data: empty };
    return empty;
  }

  const mtimeMs = fs.statSync(DB_FILE_PATH).mtimeMs;
  if (global._shuntDbCache && global._shuntDbCache.mtimeMs === mtimeMs) {
    return global._shuntDbCache.data;
  }

  const parsed = JSON.parse(fs.readFileSync(DB_FILE_PATH, "utf-8")) as Partial<ShuntDbData>;
  const data: ShuntDbData = {
    inventory: Array.isArray(parsed.inventory) ? parsed.inventory : [],
    lead_times: Array.isArray(parsed.lead_times) ? parsed.lead_times : [],
    inquiries: Array.isArray(parsed.inquiries) ? parsed.inquiries : [],
    surplus_submissions: Array.isArray(parsed.surplus_submissions) ? parsed.surplus_submissions : [],
  };
  global._shuntDbCache = { mtimeMs, data };
  return data;
}

function writeShuntDb(data: ShuntDbData): void {
  const dir = path.dirname(DB_FILE_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${DB_FILE_PATH}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf-8");
  fs.renameSync(tmpPath, DB_FILE_PATH);
  global._shuntDbCache = { mtimeMs: fs.statSync(DB_FILE_PATH).mtimeMs, data };
}

export function insertLeadTimes(records: Omit<LeadTimeRecord, "_id">[]): LeadTimeRecord[] {
  const current = readShuntDb();
  const inserted = records.map((r) => ({ ...r, _id: randomBytes(12).toString("hex") }));
  writeShuntDb({ ...current, lead_times: [...current.lead_times, ...inserted] });
  return inserted;
}

export function insertInquiry(record: Omit<InquiryRecord, "_id">): InquiryRecord {
  const current = readShuntDb();
  const inserted: InquiryRecord = { ...record, _id: randomBytes(12).toString("hex") };
  writeShuntDb({ ...current, inquiries: [...current.inquiries, inserted] });
  return inserted;
}

export function insertSurplusSubmission(
  record: Omit<SurplusSubmissionRecord, "_id">
): SurplusSubmissionRecord {
  const current = readShuntDb();
  const inserted: SurplusSubmissionRecord = { ...record, _id: randomBytes(12).toString("hex") };
  const existing = current.surplus_submissions ?? [];
  writeShuntDb({ ...current, surplus_submissions: [...existing, inserted] });
  return inserted;
}

export function appendInquiryUpdate(
  id: string,
  input: InquiryUpdateInput,
  sessionHash?: string | null
): InquiryRecord | null {
  const current = readShuntDb();
  const inquiry = current.inquiries.find((record) => record._id === id);
  if (!inquiry) return null;
  if (inquiry.session_hash && inquiry.session_hash !== sessionHash) return null;

  const updates = inquiry.updates ?? [];
  const latest = updates.at(-1);
  if (
    latest?.kind === input.kind &&
    latest.evidence === input.evidence &&
    latest.quantity === input.quantity &&
    latest.delivery_date === input.delivery_date &&
    latest.quoted_price_usd === input.quoted_price_usd
  ) {
    return inquiry;
  }

  const updated = { ...inquiry, updates: [...updates, { ...input, recorded_at: new Date().toISOString() }] };
  writeShuntDb({
    ...current,
    inquiries: current.inquiries.map((record) => (record._id === id ? updated : record)),
  });
  return updated;
}
