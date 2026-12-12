import { connection, NextRequest, NextResponse } from "next/server";
import { appendInquiryUpdate, insertInquiry, readShuntDb } from "@/lib/db";
import {
  badRequest,
  forbidden,
  isValidCalendarDate,
  parseJsonBody,
  serverError,
  tooManyRequests,
} from "@/lib/http";
import { INQUIRY_UPDATE_LABELS, type InquiryUpdateInput, type InquiryUpdateKind } from "@/lib/inquiry-status";
import { getRecentInquiries } from "@/lib/match";
import {
  attachSessionCookie,
  checkSameOrigin,
  getClientIp,
  getSessionHashFromRequest,
} from "@/lib/security";
import {
  checkRateLimit,
  createSessionToken,
  hashSessionToken,
  sanitizeInquiryForClient,
} from "@/lib/security-core";
import { buildSlackInquiryMessage, postWebhookAlert } from "@/lib/webhook";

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
  jobsite_zip?: unknown;
}

const MAX_LEN = 160;
const MAX_CONFIRMED_QUANTITY = 10000;
const MAX_QUOTED_PRICE_USD = 10_000_000;
const DUPLICATE_WINDOW_MS = 15 * 60 * 1000;

function isPastGlobalDate(dateStr: string): boolean {
  const earliestGlobalToday = new Date(Date.now() - 12 * 3600 * 1000).toISOString().slice(0, 10);
  return dateStr < earliestGlobalToday;
}

export async function GET(req: NextRequest) {
  await connection();
  try {
    const sessionHash = getSessionHashFromRequest(req);
    return NextResponse.json({ inquiries: getRecentInquiries(sessionHash) });
  } catch (error) {
    return serverError("GET /api/inquiries", error, "Failed to load inquiries");
  }
}

export async function POST(req: NextRequest) {
  try {
    if (!checkSameOrigin(req)) return forbidden();
    const rate = checkRateLimit("inquiries:post", getClientIp(req), 25, 300_000);
    if (!rate.allowed) return tooManyRequests(rate.retryAfterSeconds);

    const parsed = await parseJsonBody<InquiryPayload>(req);
    if ("error" in parsed) return parsed.error;

    const body = parsed.data;
    const dealer = typeof body.dealer === "string" ? body.dealer.trim() : "";
    const stockId = typeof body.stock_id === "string" ? body.stock_id.trim() : "";
    const buyerEmail = typeof body.buyer_email === "string" ? body.buyer_email.trim() : "";
    const buyerCompany = typeof body.buyer_company === "string" ? body.buyer_company.trim() : "";
    const neededByDate = typeof body.needed_by_date === "string" ? body.needed_by_date.trim() : "";
    const jobsiteZip = typeof body.jobsite_zip === "string" ? body.jobsite_zip.trim() : "";

    if (
      !dealer ||
      !stockId ||
      !body.requested_spec ||
      typeof body.requested_spec !== "object" ||
      Array.isArray(body.requested_spec) ||
      !buyerEmail ||
      !buyerCompany
    ) {
      return badRequest("Missing required inquiry fields.");
    }
    if ([dealer, stockId, buyerEmail, buyerCompany].some((s) => s.length > MAX_LEN)) {
      return badRequest(`Inquiry fields must not exceed ${MAX_LEN} characters.`);
    }
    if (jobsiteZip && (!/^[A-Za-z0-9\s,-]{2,32}$/.test(jobsiteZip) || jobsiteZip.length > 32)) {
      return badRequest("Invalid jobsite ZIP or city format (2-32 characters).");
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
    if (neededByDate) {
      if (!isValidCalendarDate(neededByDate)) {
        return badRequest("Invalid needed_by_date calendar date (expected YYYY-MM-DD).");
      }
      if (isPastGlobalDate(neededByDate)) {
        return badRequest("needed_by_date cannot be in the past.");
      }
    }

    const db = readShuntDb();
    const matchedUnit = db.inventory.find(
      (u) => u.dealer === dealer && u.stock_id === stockId
    );
    if (!matchedUnit) {
      return NextResponse.json({ error: "Matched inventory unit not found." }, { status: 404 });
    }
    if (typeof matchedUnit.quantity_available === "number" && matchedUnit.quantity_available <= 0) {
      return NextResponse.json({ error: "Matched inventory unit is no longer available." }, { status: 409 });
    }

    const nowMs = Date.now();
    const normalizedEmail = buyerEmail.toLowerCase();
    const duplicate = db.inquiries.some(
      (existing) =>
        existing.unit_id === matchedUnit._id &&
        existing.buyer_email.toLowerCase() === normalizedEmail &&
        nowMs - Date.parse(existing.created_at) < DUPLICATE_WINDOW_MS
    );
    if (duplicate) {
      return NextResponse.json(
        { error: "A quote request for this unit and email was already submitted recently." },
        { status: 409 }
      );
    }

    const existingSessionHash = getSessionHashFromRequest(req);
    const newSessionToken = existingSessionHash ? null : createSessionToken();
    const sessionHash = existingSessionHash ?? hashSessionToken(newSessionToken!);

    const requestedSpec = {
      kva: specKva,
      primary_kv: specKv,
      primary_config: specConfig,
      secondary_v: specSec,
      phase: specPhase,
    };

    const created = insertInquiry({
      unit_id: matchedUnit._id,
      dealer,
      stock_id: stockId,
      requested_spec: requestedSpec,
      buyer_email: buyerEmail,
      buyer_company: buyerCompany,
      ...(neededByDate ? { needed_by_date: neededByDate } : {}),
      ...(jobsiteZip ? { jobsite_zip: jobsiteZip } : {}),
      session_hash: sessionHash,
      created_at: new Date().toISOString(),
    });

    let alertSent = false;
    const webhookUrl = process.env.ALERT_WEBHOOK_URL;
    if (webhookUrl && checkRateLimit("webhook:fire", "global", 20, 300_000).allowed) {
      const alertText = buildSlackInquiryMessage({
        inquiryId: created._id,
        dealer,
        stockId,
        sourceUrl: matchedUnit.source_url,
        requestedSpec,
        buyerCompany,
        buyerEmail,
        neededByDate: neededByDate || undefined,
        jobsiteZip: jobsiteZip || undefined,
      });
      alertSent = await postWebhookAlert(webhookUrl, alertText);
    }

    const response = NextResponse.json(
      {
        ok: true,
        inquiry_id: created._id,
        created_at: created.created_at,
        alert_sent: alertSent,
        inquiry: sanitizeInquiryForClient(created),
      },
      { status: 201 }
    );
    if (newSessionToken) attachSessionCookie(response, newSessionToken);
    return response;
  } catch (error) {
    return serverError("POST /api/inquiries", error, "Failed to submit swap inquiry");
  }
}

export async function PATCH(req: NextRequest) {
  try {
    if (!checkSameOrigin(req)) return forbidden();
    const rate = checkRateLimit("inquiries:patch", getClientIp(req), 40, 300_000);
    if (!rate.allowed) return tooManyRequests(rate.retryAfterSeconds);

    const sessionHash = getSessionHashFromRequest(req);
    if (!sessionHash) {
      return NextResponse.json({ error: "Inquiry not found." }, { status: 404 });
    }

    const parsed = await parseJsonBody<unknown>(req);
    if ("error" in parsed) return parsed.error;
    const body = parsed.data;
    if (!body || typeof body !== "object") return badRequest("Invalid inquiry update.");

    const data = body as Record<string, unknown>;
    const id = typeof data.id === "string" ? data.id : "";
    const evidence = typeof data.evidence === "string" ? data.evidence.trim() : "";
    if (!/^[0-9a-f]{24}$/.test(id)) return badRequest("Invalid inquiry reference.");
    if (typeof data.kind !== "string" || !Object.hasOwn(INQUIRY_UPDATE_LABELS, data.kind)) {
      return badRequest("Choose an update type.");
    }
    if (!evidence || evidence.length > 500) {
      return badRequest("Add a supplier note or reference of up to 500 characters.");
    }

    const update: InquiryUpdateInput = { kind: data.kind as InquiryUpdateKind, evidence };
    if (update.kind === "stock_confirmed") {
      if (
        typeof data.quantity !== "number" ||
        !Number.isSafeInteger(data.quantity) ||
        data.quantity < 1 ||
        data.quantity > MAX_CONFIRMED_QUANTITY
      ) {
        return badRequest("Enter the quantity the supplier confirmed.");
      }
      update.quantity = data.quantity;
    }
    if (update.kind === "delivery_confirmed") {
      if (typeof data.delivery_date !== "string" || !isValidCalendarDate(data.delivery_date)) {
        return badRequest("Enter the delivery date the supplier confirmed.");
      }
      if (isPastGlobalDate(data.delivery_date)) {
        return badRequest("Confirmed delivery date cannot be in the past.");
      }
      update.delivery_date = data.delivery_date;
    }
    if (
      (update.kind === "stock_confirmed" || update.kind === "delivery_confirmed") &&
      data.quoted_price_usd !== undefined &&
      data.quoted_price_usd !== null
    ) {
      if (
        typeof data.quoted_price_usd !== "number" ||
        !Number.isFinite(data.quoted_price_usd) ||
        data.quoted_price_usd < 100 ||
        data.quoted_price_usd > MAX_QUOTED_PRICE_USD
      ) {
        return badRequest("Enter a quoted price between $100 and $10,000,000 USD.");
      }
      update.quoted_price_usd = Math.round(data.quoted_price_usd);
    }

    const inquiry = appendInquiryUpdate(id, update, sessionHash);
    if (!inquiry) return NextResponse.json({ error: "Inquiry not found." }, { status: 404 });

    return NextResponse.json({ inquiry: sanitizeInquiryForClient(inquiry) });
  } catch (error) {
    return serverError("PATCH /api/inquiries", error, "Could not save the supplier update.");
  }
}
