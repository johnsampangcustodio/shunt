import { connection, NextResponse } from "next/server";
import { serverError } from "@/lib/http";
import {
  getAvailableInventory,
  getRecentInquiries,
  getStatsCounts,
  runMatchQuery,
} from "@/lib/match";

export async function GET() {
  await connection();
  try {
    return NextResponse.json({
      stats: getStatsCounts(),
      defaultMatch: runMatchQuery({
        kva: 2500,
        primary_kv: 14.4,
        primary_config: "any",
        secondary_v: "480Y/277",
        phase: 3,
      }),
      inventory: getAvailableInventory(),
      inquiries: getRecentInquiries(),
    });
  } catch (error) {
    return serverError("GET /api/bootstrap", error, "Failed to bootstrap dashboard");
  }
}
