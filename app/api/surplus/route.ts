import { NextRequest, NextResponse } from "next/server";
import { insertSurplusSubmission } from "@/lib/db";
import { badRequest, forbidden, parseJsonBody, serverError, tooManyRequests } from "@/lib/http";
import { checkSameOrigin, getClientIp } from "@/lib/security";
import { checkRateLimit } from "@/lib/security-core";
import { buildSlackSurplusMessage, postWebhookAlert } from "@/lib/webhook";

interface SurplusPayload {
  kva?: unknown;
  primary_kv?: unknown;
  secondary_v?: unknown;
  phase?: unknown;
  condition?: unknown;
  location?: unknown;
  asking_price_usd?: unknown;
  notes?: unknown;
  seller_email?: unknown;
  seller_company?: unknown;
}

const VALID_CONDITIONS = ["new_surplus", "remanufactured", "used"] as const;

export async function POST(req: NextRequest) {
  try {
    if (!checkSameOrigin(req)) return forbidden();
    const rate = checkRateLimit("surplus:post", getClientIp(req), 12, 600_000);
    if (!rate.allowed) return tooManyRequests(rate.retryAfterSeconds);

    const parsed = await parseJsonBody<SurplusPayload>(req);
    if ("error" in parsed) return parsed.error;

    const body = parsed.data;
    const kva = Number(body.kva);
    const primaryKv = Number(body.primary_kv);
    const secondaryV = typeof body.secondary_v === "string" ? body.secondary_v.trim() : "";
    const phase = Number(body.phase ?? 3);
    const condition = typeof body.condition === "string" ? body.condition.trim() : "";
    const location = typeof body.location === "string" ? body.location.trim() : "";
    const sellerEmail = typeof body.seller_email === "string" ? body.seller_email.trim() : "";
    const sellerCompany = typeof body.seller_company === "string" ? body.seller_company.trim() : "";
    const notes = typeof body.notes === "string" ? body.notes.trim() : "";

    if (
      !Number.isFinite(kva) ||
      kva < 1 ||
      kva > 100000 ||
      !Number.isFinite(primaryKv) ||
      primaryKv < 0.1 ||
      primaryKv > 500 ||
      !secondaryV ||
      secondaryV.length > 64 ||
      ![1, 3].includes(phase) ||
      !VALID_CONDITIONS.includes(condition as (typeof VALID_CONDITIONS)[number]) ||
      location.length < 2 ||
      location.length > 80 ||
      !sellerEmail ||
      sellerEmail.length > 160 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sellerEmail) ||
      !sellerCompany ||
      sellerCompany.length > 160 ||
      notes.length > 500
    ) {
      return badRequest("Enter valid unit specs, location, and contact details.");
    }

    let askingPriceUsd: number | undefined;
    if (body.asking_price_usd !== undefined && body.asking_price_usd !== null && body.asking_price_usd !== "") {
      const parsedPrice = Number(body.asking_price_usd);
      if (!Number.isFinite(parsedPrice) || parsedPrice < 100 || parsedPrice > 10_000_000) {
        return badRequest("Asking price must be between $100 and $10,000,000 USD.");
      }
      askingPriceUsd = Math.round(parsedPrice);
    }

    const created = insertSurplusSubmission({
      kva: Math.round(kva),
      primary_kv: Number(primaryKv.toFixed(2)),
      secondary_v: secondaryV,
      phase,
      condition: condition as (typeof VALID_CONDITIONS)[number],
      location,
      ...(askingPriceUsd !== undefined ? { asking_price_usd: askingPriceUsd } : {}),
      ...(notes ? { notes } : {}),
      seller_email: sellerEmail,
      seller_company: sellerCompany,
      submitted_at: new Date().toISOString(),
    });

    let alertSent = false;
    const webhookUrl = process.env.ALERT_WEBHOOK_URL;
    if (webhookUrl && checkRateLimit("webhook:fire", "global", 20, 300_000).allowed) {
      const alertText = buildSlackSurplusMessage({
        submissionId: created._id,
        sellerCompany,
        sellerEmail,
        kva: created.kva,
        primaryKv: created.primary_kv,
        secondaryV: created.secondary_v,
        phase: created.phase,
        condition: created.condition,
        location: created.location,
        askingPriceUsd,
        notes: notes || undefined,
      });
      alertSent = await postWebhookAlert(webhookUrl, alertText);
    }

    return NextResponse.json(
      { ok: true, submission_id: created._id, alert_sent: alertSent },
      { status: 201 }
    );
  } catch (error) {
    return serverError("POST /api/surplus", error, "Failed to submit surplus listing");
  }
}
