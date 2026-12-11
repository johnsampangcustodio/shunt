import { connection, NextResponse } from "next/server";
import { serverError } from "@/lib/http";
import { getStatsCounts } from "@/lib/match";

export async function GET() {
  await connection();
  try {
    return NextResponse.json(getStatsCounts());
  } catch (error) {
    return serverError("GET /api/stats", error, "Failed to fetch live stats");
  }
}
