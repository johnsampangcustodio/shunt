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

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Partial<InquiryPayload>;

    if (
      !body.dealer ||
      !body.stock_id ||
      !body.requested_spec ||
      !body.buyer_email ||
      !body.buyer_company ||
      !body.needed_by_date
    ) {
      return NextResponse.json(
        { error: "Missing required inquiry fields." },
        { status: 400 }
      );
    }

    const emailTrimmed = body.buyer_email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrimmed)) {
      return NextResponse.json(
        { error: "Invalid buyer_email format." },
        { status: 400 }
      );
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(body.needed_by_date) || Number.isNaN(Date.parse(body.needed_by_date))) {
      return NextResponse.json(
        { error: "Invalid needed_by_date format (expected YYYY-MM-DD)." },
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
      dealer: body.dealer,
      stock_id: body.stock_id,
      requested_spec: body.requested_spec,
      buyer_email: body.buyer_email,
      buyer_company: body.buyer_company,
      needed_by_date: body.needed_by_date,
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
