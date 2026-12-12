import { createHash, randomBytes } from "crypto";
import type { InquiryRecord, InventoryRecord, PublicInquiryRecord, PublicInventoryRecord } from "./db.ts";

interface RateBucket {
  timestamps: number[];
}

const MAX_TRACKED_KEYS = 2000;
const globalBuckets = new Map<string, RateBucket>();

export function checkRateLimit(
  scope: string,
  key: string,
  maxRequests: number,
  windowMs: number,
  nowMs = Date.now()
): { allowed: boolean; retryAfterSeconds: number } {
  const bucketKey = `${scope}:${key}`;
  const cutoff = nowMs - windowMs;

  if (globalBuckets.size > MAX_TRACKED_KEYS) {
    for (const [k, bucket] of globalBuckets) {
      const active = bucket.timestamps.filter((t) => t > cutoff);
      if (active.length === 0) globalBuckets.delete(k);
    }
  }

  const existing = globalBuckets.get(bucketKey);
  const recent = existing ? existing.timestamps.filter((t) => t > cutoff) : [];

  if (recent.length >= maxRequests) {
    const oldest = recent[0];
    const retryAfterMs = Math.max(1000, oldest + windowMs - nowMs);
    globalBuckets.set(bucketKey, { timestamps: recent });
    return { allowed: false, retryAfterSeconds: Math.ceil(retryAfterMs / 1000) };
  }

  recent.push(nowMs);
  globalBuckets.set(bucketKey, { timestamps: recent });
  return { allowed: true, retryAfterSeconds: 0 };
}

export function resetRateLimitsForTests(): void {
  globalBuckets.clear();
}

export function createSessionToken(): string {
  return randomBytes(24).toString("hex");
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function sanitizeUnitForClient<T extends InventoryRecord>(unit: T): Omit<T, "source_url"> {
  const clone: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(unit)) {
    if (key !== "source_url") clone[key] = value;
  }
  return clone as Omit<T, "source_url">;
}

export function sanitizePublicUnit(unit: InventoryRecord): PublicInventoryRecord {
  return sanitizeUnitForClient(unit);
}

export function sanitizeInquiryForClient(record: InquiryRecord): PublicInquiryRecord {
  return {
    _id: record._id,
    unit_id: record.unit_id,
    dealer: record.dealer,
    stock_id: record.stock_id,
    requested_spec: record.requested_spec,
    ...(record.needed_by_date ? { needed_by_date: record.needed_by_date } : {}),
    ...(record.jobsite_zip ? { jobsite_zip: record.jobsite_zip } : {}),
    created_at: record.created_at,
    ...(record.updates ? { updates: record.updates } : {}),
  };
}
