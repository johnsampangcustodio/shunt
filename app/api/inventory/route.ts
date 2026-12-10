import { connection, NextResponse } from "next/server";
import { serverError } from "@/lib/http";
import { getAvailableInventory } from "@/lib/match";
import { getShuntDb } from "@/lib/mongodb";

export async function GET() {
  await connection();
  try {
    return NextResponse.json({ units: await getAvailableInventory(await getShuntDb()) });
  } catch (error) {
    return serverError("GET /api/inventory", error, "Failed to load inventory index");
  }
}
