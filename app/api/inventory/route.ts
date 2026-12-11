import { connection, NextResponse } from "next/server";
import { serverError } from "@/lib/http";
import { getAvailableInventory } from "@/lib/match";

export async function GET() {
  await connection();
  try {
    return NextResponse.json({ units: getAvailableInventory() });
  } catch (error) {
    return serverError("GET /api/inventory", error, "Failed to load inventory index");
  }
}
