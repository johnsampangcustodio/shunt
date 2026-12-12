import { readShuntDb } from "@/lib/db";
import { sanitizeInquiryForClient, sanitizePublicUnit, sanitizeUnitForClient } from "@/lib/security-core";

export interface MatchSpec {
  kva: number;
  primary_kv: number;
  primary_config: "delta" | "wye" | "any";
  secondary_v: string;
  phase: number;
}

export function normalizeSecondaryV(raw: string): string {
  const compact = raw.trim().replace(/\s+/g, "").toUpperCase();
  if (compact === "480Y/277" || compact === "480Y/277V") return "480Y/277";
  if (compact === "208Y/120" || compact === "208Y/120V") return "208Y/120";
  if (compact === "4160Y/2400" || compact === "4160Y/2400V") return "4160Y/2400";
  if (compact === "480V" || compact === "480") return "480";
  if (compact === "4160V" || compact === "4160") return "4160";
  return raw.trim();
}

function computeMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round((sorted[mid - 1] + sorted[mid]) / 2)
    : sorted[mid];
}

export function runMatchQuery(spec: MatchSpec) {
  const db = readShuntDb();
  const kvMin = Number((spec.primary_kv - 0.1001).toFixed(4));
  const kvMax = Number((spec.primary_kv + 0.1001).toFixed(4));
  const secondaryV = normalizeSecondaryV(spec.secondary_v);

  const leadTimes = db.lead_times
    .filter(
      (d) =>
        d.category === "pad_mount_transformer" &&
        d.kva_min <= spec.kva * 1.25 &&
        d.kva_max >= spec.kva * 0.75 &&
        Number.isFinite(d.lead_time_weeks) &&
        d.lead_time_weeks > 0
    )
    .map((d) => d.lead_time_weeks);

  const oem_median_weeks = computeMedian(leadTimes);

  const matches = db.inventory
    .filter(
      (u) =>
        u.phase === spec.phase &&
        u.secondary_v === secondaryV &&
        u.kva >= spec.kva &&
        u.kva <= spec.kva * 1.5 &&
        u.primary_kv_options.some((kv) => kv >= kvMin && kv <= kvMax) &&
        (u.quantity_available === null || u.quantity_available > 0) &&
        (spec.primary_config === "any" || u.primary_config === null || u.primary_config === spec.primary_config)
    )
    .map((u) => {
      const engineering_flags: string[] = [];
      const isOversize = u.kva > spec.kva;
      if (isOversize) engineering_flags.push("Verify pad footprint & upstream breaker");
      if (spec.primary_config !== "any" && u.primary_config !== spec.primary_config) {
        engineering_flags.push("Verify Delta/Wye configuration");
      }

      return sanitizeUnitForClient({
        ...u,
        match_type: isOversize ? ("OVERSIZE" as const) : ("EXACT" as const),
        engineering_flags,
      });
    })
    .sort(
      (a, b) =>
        (a.match_type === b.match_type ? 0 : a.match_type === "EXACT" ? -1 : 1) ||
        a.engineering_flags.length - b.engineering_flags.length ||
        a.kva - b.kva ||
        (b.quantity_available ?? 0) - (a.quantity_available ?? 0)
    );

  return {
    oem_median_weeks,
    lead_time_sample_count: leadTimes.length,
    matches,
  };
}

export function getAvailableInventory() {
  return readShuntDb()
    .inventory.filter((u) => u.quantity_available === null || u.quantity_available > 0)
    .sort((a, b) => b.kva - a.kva)
    .map(sanitizePublicUnit);
}

export function getStatsCounts() {
  const db = readShuntDb();
  return {
    inventory_count: db.inventory.length,
    lead_time_count: db.lead_times.length,
    inquiry_count: db.inquiries.length,
  };
}

export function getRecentInquiries(sessionHash?: string | null) {
  if (!sessionHash) return [];
  return [...readShuntDb().inquiries]
    .filter((r) => r.session_hash === sessionHash)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map(sanitizeInquiryForClient);
}
