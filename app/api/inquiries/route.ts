import { connection, NextRequest, NextResponse } from "next/server";
import { appendInquiryUpdate, insertInquiry, readShuntDb } from "@/lib/db";
import { badRequest, isValidCalendarDate, parseJsonBody, serverError } from "@/lib/http";
import { getRecentInquiries } from "@/lib/match";
import { INQUIRY_UPDATE_LABELS, type InquiryUpdateInput, type InquiryUpdateKind } from "@/lib/inquiry-status";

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
const MAX_CONFIRMED_QUANTITY = 10000;

function isPastGlobalDate(dateStr: string): boolean {
  const earliestGlobalToday = new Date(Date.now() - 12 * 3600 * 1000).toISOString().slice(0, 10);
  return dateStr < earliestGlobalToday;
}

export async function GET() {
  await connection();
  try {
    return NextResponse.json({ inquiries: getRecentInquiries() });
  } catch (error) {
    return serverError("GET /api/inquiries", error, "Failed to load inquiries");
  }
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

    if (
      !dealer ||
      !stockId ||
      !body.requested_spec ||
      typeof body.requested_spec !== "object" ||
      Array.isArray(body.requested_spec) ||
      !buyerEmail ||
      !buyerCompany ||
      !neededByDate
    ) {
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
    if (isPastGlobalDate(neededByDate)) {
      return badRequest("needed_by_date cannot be in the past.");
    }

    const matchedUnit = readShuntDb().inventory.find(
      (u) => u.dealer === dealer && u.stock_id === stockId
    );
    if (!matchedUnit) {
      return NextResponse.json({ error: "Matched inventory unit not found." }, { status: 404 });
    }
    if (typeof matchedUnit.quantity_available === "number" && matchedUnit.quantity_available <= 0) {
      return NextResponse.json({ error: "Matched inventory unit is no longer available." }, { status: 409 });
    }

    const created = insertInquiry({
      unit_id: matchedUnit._id,
      dealer,
      stock_id: stockId,
      requested_spec: {
        kva: specKva,
        primary_kv: specKv,
        primary_config: specConfig,
        secondary_v: specSec,
        phase: specPhase,
      },
      buyer_email: buyerEmail,
      buyer_company: buyerCompany,
      needed_by_date: neededByDate,
      created_at: new Date().toISOString(),
    });

    return NextResponse.json(
      { ok: true, inquiry_id: created._id, created_at: created.created_at, inquiry: created },
      { status: 201 }
    );
  } catch (error) {
    return serverError("POST /api/inquiries", error, "Failed to submit swap inquiry");
  }
}

export async function PATCH(req: NextRequest) {
  try {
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
    if (!evidence || evidence.length > 500) return badRequest("Add a supplier note or reference of up to 500 characters.");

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

    const inquiry = appendInquiryUpdate(id, update);
    if (!inquiry) return NextResponse.json({ error: "Inquiry not found." }, { status: 404 });

    return NextResponse.json({ inquiry });
  } catch (error) {
    return serverError("PATCH /api/inquiries", error, "Could not save the supplier update.");
  }
}
