import { connection, NextResponse } from "next/server";
import { getShuntDb } from "@/lib/mongodb";

export async function GET() {
  await connection();
  try {
    const db = await getShuntDb();
    const docs = (await db
      .collection("inventory")
      .find({})
      .toArray()) as Array<Record<string, unknown>>;

    const units = docs
      .filter(
        (u) =>
          u.quantity_available === null ||
          u.quantity_available === undefined ||
          Number(u.quantity_available) > 0
      )
      .map((u) => ({
        ...u,
        _id: String(u._id),
        kva: Number(u.kva ?? 0),
        est_ship_weeks: Number(u.est_ship_weeks ?? 2),
      }))
      .sort((a, b) => b.kva - a.kva);

    return NextResponse.json({ units });
  } catch (error) {
    console.error("GET /api/inventory error:", error);
    return NextResponse.json(
      { error: "Failed to load inventory index" },
      { status: 500 }
    );
  }
}
