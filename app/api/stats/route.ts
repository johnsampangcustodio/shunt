import { connection, NextResponse } from "next/server";
import { serverError } from "@/lib/http";
import { getStatsCounts } from "@/lib/match";
import { getShuntDb } from "@/lib/mongodb";

export async function GET() {
  await connection();
  try {
    return NextResponse.json(await getStatsCounts(await getShuntDb()));
  } catch (error) {
    return serverError("GET /api/stats", error, "Failed to fetch live stats");
  }
}
