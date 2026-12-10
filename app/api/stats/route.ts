import { connection, NextResponse } from "next/server";
import { getShuntDb } from "@/lib/mongodb";

export async function GET() {
  await connection();
  try {
    const db = await getShuntDb();
    const [inventory_count, lead_time_count] = await Promise.all([
      db.collection("inventory").countDocuments(),
      db.collection("lead_times").countDocuments(),
    ]);

    return NextResponse.json({ inventory_count, lead_time_count });
  } catch (error) {
    console.error("GET /api/stats error:", error);
    return NextResponse.json(
      { error: "Failed to fetch live stats" },
      { status: 500 }
    );
  }
}
