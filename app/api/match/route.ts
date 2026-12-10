import { NextRequest, NextResponse } from "next/server";
import { getShuntDb } from "@/lib/mongodb";

interface MatchRequest {
  kva: number;
  primary_kv: number;
  primary_config?: "delta" | "wye" | "any";
  secondary_v: string;
  phase: number;
}

interface InventoryUnit {
  _id: unknown;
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
  est_ship_weeks?: number;
  scraped_at?: string;
}

function computeMedian(values: number[]): number {
  if (values.length === 0) return 52;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
  }
  return sorted[mid];
}

export async function POST(req: NextRequest) {
  try {
    let body: Partial<MatchRequest>;
    try {
      body = (await req.json()) as Partial<MatchRequest>;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body." },
        { status: 400 }
      );
    }

    const kva = Number(body.kva);
    const primary_kv = Number(body.primary_kv);
    const phase = body.phase === undefined ? 3 : Number(body.phase);
    const secondary_v = typeof body.secondary_v === "string" ? body.secondary_v.trim() : "";
    const primary_config = body.primary_config ?? "any";

    if (!["any", "delta", "wye"].includes(primary_config)) {
      return NextResponse.json(
        { error: "Invalid primary_config: expected 'any', 'delta', or 'wye'." },
        { status: 400 }
      );
    }

    if (![1, 3].includes(phase)) {
      return NextResponse.json(
        { error: "Invalid phase: expected 1 or 3." },
        { status: 400 }
      );
    }

    if (!Number.isFinite(kva) || kva <= 0 || !Number.isFinite(primary_kv) || primary_kv <= 0 || !secondary_v) {
      return NextResponse.json(
        { error: "Invalid spec parameters: kva, primary_kv, and secondary_v are required." },
        { status: 400 }
      );
    }

    const db = await getShuntDb();

    const leadTimeDocs = await db
      .collection("lead_times")
      .find({
        category: "pad_mount_transformer",
        kva_min: { $lte: kva * 1.25 },
        kva_max: { $gte: kva * 0.75 },
      })
      .project({ lead_time_weeks: 1 })
      .toArray();

    const leadTimeValues = leadTimeDocs
      .map((doc) => Number(doc.lead_time_weeks))
      .filter((v) => Number.isFinite(v) && v > 0);

    const oem_median_weeks = computeMedian(leadTimeValues);
    const lead_time_sample_count = leadTimeValues.length;

    const rawCandidates = (await db
      .collection("inventory")
      .find({
        phase,
        secondary_v,
        primary_kv_options: {
          $elemMatch: {
            $gte: primary_kv - 0.1,
            $lte: primary_kv + 0.1,
          },
        },
        kva: {
          $gte: kva,
          $lte: kva * 1.5,
        },
      })
      .toArray()) as InventoryUnit[];

    const candidates = rawCandidates.filter((unit) => {
      // Exclude sold-out units
      if (unit.quantity_available !== null && unit.quantity_available <= 0) {
        return false;
      }
      // Exclude hard Delta vs Wye winding mismatches
      if (
        primary_config !== "any" &&
        unit.primary_config !== null &&
        unit.primary_config !== primary_config
      ) {
        return false;
      }
      return true;
    });

    const matches = candidates.map((unit) => {
      const engineering_flags: string[] = [];
      const isOversize = unit.kva > kva;

      if (isOversize) {
        engineering_flags.push("Verify pad footprint & upstream breaker");
      }

      if (
        primary_config !== "any" &&
        (unit.primary_config === null || unit.primary_config !== primary_config)
      ) {
        engineering_flags.push("Verify Delta/Wye configuration");
      }

      const match_type: "EXACT" | "OVERSIZE" =
        unit.kva === kva &&
        (primary_config === "any" || unit.primary_config === primary_config)
          ? "EXACT"
          : isOversize
            ? "OVERSIZE"
            : "EXACT";

      const est_ship_weeks = unit.est_ship_weeks ?? 2;
      const weeks_saved = oem_median_weeks - est_ship_weeks;

      return {
        ...unit,
        _id: String(unit._id),
        est_ship_weeks,
        match_type,
        engineering_flags,
        weeks_saved,
      };
    });

    matches.sort((a, b) => {
      if (a.match_type !== b.match_type) {
        return a.match_type === "EXACT" ? -1 : 1;
      }
      if (a.engineering_flags.length !== b.engineering_flags.length) {
        return a.engineering_flags.length - b.engineering_flags.length;
      }
      const deltaA = a.kva - kva;
      const deltaB = b.kva - kva;
      if (deltaA !== deltaB) {
        return deltaA - deltaB;
      }
      return a.est_ship_weeks - b.est_ship_weeks;
    });

    return NextResponse.json({
      oem_median_weeks,
      lead_time_sample_count,
      matches,
    });
  } catch (error) {
    console.error("POST /api/match error:", error);
    return NextResponse.json(
      { error: "Failed to run spec matching engine" },
      { status: 500 }
    );
  }
}
