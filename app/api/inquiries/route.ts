import fs from "fs";
import path from "path";
import { ObjectId } from "mongodb";
import { after, NextRequest, NextResponse } from "next/server";
import { badRequest, isValidCalendarDate, parseJsonBody, serverError } from "@/lib/http";
import { getShuntDb } from "@/lib/mongodb";

interface InquiryPayload {
  unit_id?: string;
  dealer?: string;
  stock_id?: string;
  requested_spec?: {
    kva?: unknown;
    primary_kv?: unknown;
    primary_config?: string;
    secondary_v?: unknown;
    phase?: unknown;
  };
  buyer_email?: string;
  buyer_company?: string;
  needed_by_date?: string;
}

async function dispatchInquiryAlert(payload: Record<string, unknown>, summary: string) {
  const webhookUrl = process.env.ALERT_WEBHOOK_URL;
  if (webhookUrl && !webhookUrl.endsWith("...")) {
    await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: summary, ...payload }),
    });
    return;
  }

  const logDir = path.join(process.cwd(), "data");
  if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
  fs.appendFileSync(
    path.join(logDir, "inquiry_alerts.log"),
    `[${payload.created_at}] ${summary.replace(/\n/g, " | ")}\n`,
    "utf-8"
  );
}

export async function POST(req: NextRequest) {
  try {
    const parsed = await parseJsonBody<InquiryPayload>(req);
    if ("error" in parsed) return parsed.error;

    const body = parsed.data;
    const dealer = typeof body.dealer === "string" ? body.dealer.trim() : "";
    const stockId = typeof body.stock_id === "string" ? body.stock_id.trim() : "";
    const buyerEmail = typeof body.buyer_email === "string" ? body.buyer_email.trim() : "";
    const buyerCompany = typeof body.buyer_company === "string" ? body.buyer_company.trim() : "";
    const neededByDate = typeof body.needed_by_date === "string" ? body.needed_by_date.trim() : "";

    if (!dealer || !stockId || !body.requested_spec || !buyerEmail || !buyerCompany || !neededByDate) {
      return badRequest("Missing required inquiry fields.");
    }

    const specKva = Number(body.requested_spec.kva);
    const specKv = Number(body.requested_spec.primary_kv);
    const specSec = typeof body.requested_spec.secondary_v === "string" ? body.requested_spec.secondary_v.trim() : "";
    const specPhase = Number(body.requested_spec.phase ?? 3);

    if (!Number.isFinite(specKva) || specKva <= 0 || !Number.isFinite(specKv) || specKv <= 0 || !specSec || ![1, 3].includes(specPhase)) {
      return badRequest("Invalid requested_spec: kva, primary_kv, secondary_v, and phase (1 or 3) are required.");
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyerEmail)) {
      return badRequest("Invalid buyer_email format.");
    }
    if (!isValidCalendarDate(neededByDate)) {
      return badRequest("Invalid needed_by_date calendar date (expected YYYY-MM-DD).");
    }
    if (neededByDate < new Date().toISOString().slice(0, 10)) {
      return badRequest("needed_by_date cannot be in the past.");
    }

    const unitIdValue =
      typeof body.unit_id === "string" && ObjectId.isValid(body.unit_id)
        ? new ObjectId(body.unit_id)
        : (body.unit_id ?? null);

    const created_at = new Date().toISOString();
    const requested_spec = { ...body.requested_spec, kva: specKva, primary_kv: specKv, secondary_v: specSec, phase: specPhase };
    const db = await getShuntDb();
    const { insertedId } = await db.collection("inquiries").insertOne({
      unit_id: unitIdValue,
      dealer,
      stock_id: stockId,
      requested_spec,
      buyer_email: buyerEmail,
      buyer_company: buyerCompany,
      needed_by_date: neededByDate,
      created_at,
    });

    const summary = [
      `⚡ **SHUNT SWAP INQUIRY**`,
      `**Company:** ${buyerCompany} (${buyerEmail})`,
      `**Needed By:** ${neededByDate}`,
      `**Spec:** ${specKva} kVA | ${specKv} kV (${body.requested_spec.primary_config ?? "any"}) → ${specSec} | ${specPhase}-Phase`,
      `**Matched Unit:** ${dealer} — Stock ID \`${stockId}\``,
    ].join("\n");

    after(async () => {
      try {
        await dispatchInquiryAlert(
          { inquiry_id: String(insertedId), dealer, stock_id: stockId, requested_spec, buyer_email: buyerEmail, buyer_company: buyerCompany, needed_by_date: neededByDate, created_at },
          summary
        );
      } catch (err) {
        console.error("Background inquiry alert dispatch failed:", err);
      }
    });

    return NextResponse.json({ ok: true, inquiry_id: String(insertedId), created_at }, { status: 201 });
  } catch (error) {
    return serverError("POST /api/inquiries", error, "Failed to submit swap inquiry");
  }
}
