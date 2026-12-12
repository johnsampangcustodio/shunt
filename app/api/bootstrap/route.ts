import { connection, NextRequest, NextResponse } from "next/server";
import { serverError } from "@/lib/http";
import {
  getAvailableInventory,
  getRecentInquiries,
  getStatsCounts,
  runMatchQuery,
} from "@/lib/match";
import { getSessionHashFromRequest } from "@/lib/security";

export async function GET(req: NextRequest) {
  await connection();
  try {
    const sessionHash = getSessionHashFromRequest(req);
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
      inquiries: getRecentInquiries(sessionHash),
    });
  } catch (error) {
    return serverError("GET /api/bootstrap", error, "Failed to bootstrap dashboard");
  }
}
