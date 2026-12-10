import fs from "fs";
import path from "path";
import { ObjectId } from "mongodb";
import { NextRequest, NextResponse } from "next/server";
import { getShuntDb } from "@/lib/mongodb";

interface InquiryPayload {
  unit_id?: string;
  dealer: string;
  stock_id: string;
  requested_spec: {
    kva: number;
    primary_kv: number;
    primary_config?: string;
    secondary_v: string;
    phase: number;
  };
  buyer_email: string;
  buyer_company: string;
  needed_by_date: string;
}

function isValidCalendarDate(dateStr: string): boolean {
  const m = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() + 1 === month &&
    dt.getUTCDate() === day
  );
}

export async function POST(req: NextRequest) {
  try {
    let body: Partial<InquiryPayload>;
    try {
      body = (await req.json()) as Partial<InquiryPayload>;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body." },
        { status: 400 }
      );
    }

    const dealer = typeof body.dealer === "string" ? body.dealer.trim() : "";
    const stockId = typeof body.stock_id === "string" ? body.stock_id.trim() : "";
    const emailTrimmed = typeof body.buyer_email === "string" ? body.buyer_email.trim() : "";
    const companyTrimmed = typeof body.buyer_company === "string" ? body.buyer_company.trim() : "";
    const neededByDate = typeof body.needed_by_date === "string" ? body.needed_by_date.trim() : "";

    if (!dealer || !stockId || !body.requested_spec || !emailTrimmed || !companyTrimmed || !neededByDate) {
      return NextResponse.json(
        { error: "Missing required inquiry fields." },
        { status: 400 }
      );
    }

    const specKva = Number(body.requested_spec.kva);
    const specKv = Number(body.requested_spec.primary_kv);
    const specSec = typeof body.requested_spec.secondary_v === "string" ? body.requested_spec.secondary_v.trim() : "";
    const specPhase = Number(body.requested_spec.phase ?? 3);

    if (
      !Number.isFinite(specKva) ||
      specKva <= 0 ||
      !Number.isFinite(specKv) ||
      specKv <= 0 ||
      !specSec ||
      ![1, 3].includes(specPhase)
    ) {
      return NextResponse.json(
        { error: "Invalid requested_spec: kva, primary_kv, secondary_v, and phase (1 or 3) are required." },
        { status: 400 }
      );
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrimmed)) {
      return NextResponse.json(
        { error: "Invalid buyer_email format." },
        { status: 400 }
      );
    }

    if (!isValidCalendarDate(neededByDate)) {
      return NextResponse.json(
        { error: "Invalid needed_by_date calendar date (expected YYYY-MM-DD)." },
        { status: 400 }
      );
    }

    const todayIso = new Date().toISOString().slice(0, 10);
    if (neededByDate < todayIso) {
      return NextResponse.json(
        { error: "needed_by_date cannot be in the past." },
        { status: 400 }
      );
    }

    const db = await getShuntDb();

    let unitIdValue: ObjectId | string | null = body.unit_id ?? null;
    if (typeof body.unit_id === "string" && ObjectId.isValid(body.unit_id)) {
      unitIdValue = new ObjectId(body.unit_id);
    }

    const created_at = new Date().toISOString();
    const inquiryDoc = {
      unit_id: unitIdValue,
      dealer,
      stock_id: stockId,
      requested_spec: {
        ...body.requested_spec,
        kva: specKva,
        primary_kv: specKv,
        secondary_v: specSec,
        phase: specPhase,
      },
      buyer_email: emailTrimmed,
      buyer_company: companyTrimmed,
      needed_by_date: neededByDate,
      created_at,
    };

    const insertResult = await db.collection("inquiries").insertOne(inquiryDoc);

    const webhookUrl = process.env.ALERT_WEBHOOK_URL;
    const spec = body.requested_spec;
    const summary = [
      `⚡ **SHUNT SWAP INQUIRY**`,
      `**Company:** ${body.buyer_company} (${body.buyer_email})`,
      `**Needed By:** ${body.needed_by_date}`,
      `**Spec:** ${spec.kva} kVA | ${spec.primary_kv} kV (${spec.primary_config ?? "any"}) → ${spec.secondary_v} | ${spec.phase}-Phase`,
      `**Matched Unit:** ${body.dealer} — Stock ID \`${body.stock_id}\``,
    ].join("\n");

    if (webhookUrl && !webhookUrl.endsWith("...")) {
      try {
        await fetch(webhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            content: summary,
            inquiry_id: String(insertResult.insertedId),
            buyer_email: body.buyer_email,
            buyer_company: body.buyer_company,
            needed_by_date: body.needed_by_date,
            requested_spec: body.requested_spec,
            dealer: body.dealer,
            stock_id: body.stock_id,
            created_at,
          }),
        });
      } catch (webhookErr) {
        console.error("Failed to deliver inquiry alert webhook:", webhookErr);
      }
    } else {
      const logDir = path.join(process.cwd(), "data");
      if (!fs.existsSync(logDir)) {
        fs.mkdirSync(logDir, { recursive: true });
      }
      const logLine = `[${created_at}] ${summary.replace(/\n/g, " | ")}\n`;
      fs.appendFileSync(path.join(logDir, "inquiry_alerts.log"), logLine, "utf-8");
      console.info(logLine);
    }

    return NextResponse.json(
      {
        ok: true,
        inquiry_id: String(insertResult.insertedId),
        created_at,
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("POST /api/inquiries error:", error);
    return NextResponse.json(
      { error: "Failed to submit swap inquiry" },
      { status: 500 }
    );
  }
}
