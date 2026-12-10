import { connection, NextResponse } from "next/server";
import { serverError } from "@/lib/http";
import { getAvailableInventory, getStatsCounts, runMatchQuery } from "@/lib/match";
import { getShuntDb } from "@/lib/mongodb";

export async function GET() {
  await connection();
  try {
    const db = await getShuntDb();
    const [stats, defaultMatch, inventory] = await Promise.all([
      getStatsCounts(db),
      runMatchQuery(db, {
        kva: 2500,
        primary_kv: 14.4,
        primary_config: "any",
        secondary_v: "480Y/277",
        phase: 3,
      }),
      getAvailableInventory(db),
    ]);
    return NextResponse.json({ stats, defaultMatch, inventory });
  } catch (error) {
    return serverError("GET /api/bootstrap", error, "Failed to bootstrap dashboard");
  }
}
