import type { Db } from "mongodb";
import type { LocalShuntDb } from "@/lib/local-db";

export type ShuntDb = Db | LocalShuntDb;

export interface MatchSpec {
  kva: number;
  primary_kv: number;
  primary_config: "delta" | "wye" | "any";
  secondary_v: string;
  phase: number;
}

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
  est_ship_weeks: number;
  scraped_at?: string;
}

export const INVENTORY_PROJECTION = {
  _id: 1,
  dealer: 1,
  source_url: 1,
  stock_id: 1,
  title: 1,
  kva: 1,
  primary_kv_options: 1,
  primary_config: 1,
  secondary_v: 1,
  phase: 1,
  feed_type: 1,
  fluid: 1,
  condition: 1,
  manufacturer: 1,
  quantity_available: 1,
  est_ship_weeks: 1,
  scraped_at: 1,
} as const;

function computeMedian(values: number[]): number {
  if (values.length === 0) return 52;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round((sorted[mid - 1] + sorted[mid]) / 2)
    : sorted[mid];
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

export async function runMatchQuery(db: ShuntDb, spec: MatchSpec) {
  const kvMin = Number((spec.primary_kv - 0.1001).toFixed(4));
  const kvMax = Number((spec.primary_kv + 0.1001).toFixed(4));
  const secondaryV = normalizeSecondaryV(spec.secondary_v);

  const [leadTimeDocs, rawCandidates] = await Promise.all([
    db
      .collection("lead_times")
      .find({
        category: "pad_mount_transformer",
        kva_min: { $lte: spec.kva * 1.25 },
        kva_max: { $gte: spec.kva * 0.75 },
      })
      .project({ _id: 0, lead_time_weeks: 1 })
      .toArray(),
    db
      .collection("inventory")
      .find({
        phase: spec.phase,
        secondary_v: secondaryV,
        primary_kv_options: {
          $elemMatch: { $gte: kvMin, $lte: kvMax },
        },
        kva: { $gte: spec.kva, $lte: spec.kva * 1.5 },
      })
      .project(INVENTORY_PROJECTION)
      .toArray() as Promise<InventoryRecord[]>,
  ]);

  const leadTimes = leadTimeDocs
    .map((d) => Number(d.lead_time_weeks))
    .filter((v) => Number.isFinite(v) && v > 0);
  const oem_median_weeks = computeMedian(leadTimes);

  const matches = rawCandidates
    .filter(
      (u) =>
        (u.quantity_available === null || u.quantity_available === undefined || u.quantity_available > 0) &&
        (spec.primary_config === "any" || u.primary_config === null || u.primary_config === spec.primary_config)
    )
    .map((u) => {
      const engineering_flags: string[] = [];
      const isOversize = u.kva > spec.kva;
      if (isOversize) engineering_flags.push("Verify pad footprint & upstream breaker");
      if (spec.primary_config !== "any" && u.primary_config !== spec.primary_config) {
        engineering_flags.push("Verify Delta/Wye configuration");
      }

      const est_ship_weeks = u.est_ship_weeks ?? 2;
      return {
        ...u,
        _id: String(u._id),
        est_ship_weeks,
        match_type: isOversize ? ("OVERSIZE" as const) : ("EXACT" as const),
        engineering_flags,
        weeks_saved: Math.max(0, oem_median_weeks - est_ship_weeks),
      };
    })
    .sort(
      (a, b) =>
        (a.match_type === b.match_type ? 0 : a.match_type === "EXACT" ? -1 : 1) ||
        a.engineering_flags.length - b.engineering_flags.length ||
        a.kva - b.kva ||
        a.est_ship_weeks - b.est_ship_weeks
    );

  return {
    oem_median_weeks,
    lead_time_sample_count: leadTimes.length,
    matches,
  };
}

export async function getAvailableInventory(db: ShuntDb) {
  const docs = (await db
    .collection("inventory")
    .find({})
    .project(INVENTORY_PROJECTION)
    .toArray()) as InventoryRecord[];

  return docs
    .filter((u) => u.quantity_available === null || u.quantity_available === undefined || u.quantity_available > 0)
    .map((u) => ({ ...u, _id: String(u._id), kva: Number(u.kva ?? 0), est_ship_weeks: Number(u.est_ship_weeks ?? 2) }))
    .sort((a, b) => b.kva - a.kva);
}

export async function getStatsCounts(db: ShuntDb) {
  const [inventory_count, lead_time_count] = await Promise.all([
    db.collection("inventory").countDocuments(),
    db.collection("lead_times").countDocuments(),
  ]);
  return { inventory_count, lead_time_count };
}
