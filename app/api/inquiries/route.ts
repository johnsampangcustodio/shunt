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
    primary_config?: unknown;
    secondary_v?: unknown;
    phase?: unknown;
  };
  buyer_email?: string;
  buyer_company?: string;
  needed_by_date?: string;
}

const MAX_LEN = 160;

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
    if ([dealer, stockId, buyerEmail, buyerCompany].some((s) => s.length > MAX_LEN)) {
      return badRequest(`Inquiry fields must not exceed ${MAX_LEN} characters.`);
    }

    const specKva = Number(body.requested_spec.kva);
    const specKv = Number(body.requested_spec.primary_kv);
    const specSec = typeof body.requested_spec.secondary_v === "string" ? body.requested_spec.secondary_v.trim() : "";
    const specPhase = Number(body.requested_spec.phase ?? 3);
    const specConfig = body.requested_spec.primary_config ?? "any";

    if (
      !Number.isFinite(specKva) ||
      specKva < 1 ||
      specKva > 100000 ||
      !Number.isFinite(specKv) ||
      specKv < 0.1 ||
      specKv > 500 ||
      !specSec ||
      specSec.length > 64 ||
      ![1, 3].includes(specPhase) ||
      typeof specConfig !== "string" ||
      !["any", "delta", "wye"].includes(specConfig)
    ) {
      return badRequest("Invalid requested_spec parameters.");
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyerEmail)) {
      return badRequest("Invalid buyer_email format.");
    }
    if (!isValidCalendarDate(neededByDate)) {
      return badRequest("Invalid needed_by_date calendar date (expected YYYY-MM-DD).");
    }

    const earliestGlobalToday = new Date(Date.now() - 12 * 3600 * 1000).toISOString().slice(0, 10);
    if (neededByDate < earliestGlobalToday) {
      return badRequest("needed_by_date cannot be in the past.");
    }

    const db = await getShuntDb();
    const matchedUnits = await db
      .collection("inventory")
      .find({ dealer, stock_id: stockId })
      .project({ _id: 1, quantity_available: 1 })
      .toArray();

    if (matchedUnits.length === 0) {
      return NextResponse.json({ error: "Matched inventory unit not found." }, { status: 404 });
    }
    const qty = matchedUnits[0].quantity_available;
    if (typeof qty === "number" && qty <= 0) {
      return NextResponse.json({ error: "Matched inventory unit is no longer available." }, { status: 409 });
    }

    const unitIdValue =
      typeof body.unit_id === "string" && ObjectId.isValid(body.unit_id)
        ? new ObjectId(body.unit_id)
        : String(matchedUnits[0]._id);

    const created_at = new Date().toISOString();
    const requested_spec = { kva: specKva, primary_kv: specKv, primary_config: specConfig, secondary_v: specSec, phase: specPhase };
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
      `**Spec:** ${specKva} kVA | ${specKv} kV (${specConfig}) → ${specSec} | ${specPhase}-Phase`,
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
