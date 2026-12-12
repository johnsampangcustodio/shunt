import { createHash } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { extractText } from "unpdf";
import { insertLeadTimes, readShuntDb } from "@/lib/db";
import { badRequest, forbidden, serverError, tooManyRequests } from "@/lib/http";
import { extractBomItemsFromText } from "@/lib/pdf-parser";
import { checkSameOrigin, getClientIp } from "@/lib/security";
import { checkRateLimit } from "@/lib/security-core";

const MAX_PDF_BYTES = 10 * 1024 * 1024;

export async function POST(req: NextRequest) {
  try {
    if (!checkSameOrigin(req)) return forbidden();
    const rate = checkRateLimit("parse:post", getClientIp(req), 25, 300_000);
    if (!rate.allowed) return tooManyRequests(rate.retryAfterSeconds);
    const formData = await req.formData();
    const file = formData.get("file");

    if (!(file instanceof File)) return badRequest("Missing PDF file in form-data field 'file'.");
    if (file.size === 0 || file.size > MAX_PDF_BYTES) return badRequest("PDF file must be between 1 byte and 10 MB.");
    if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
      return badRequest("Only PDF files are supported.");
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (buffer.subarray(0, 5).toString("latin1") !== "%PDF-") {
      return badRequest("Invalid PDF file: missing %PDF- header.");
    }

    let rawText: string;
    try {
      rawText = (await extractText(new Uint8Array(arrayBuffer), { mergePages: true })).text;
    } catch {
      return badRequest("Unable to parse corrupted or malformed PDF file.");
    }

    const items = extractBomItemsFromText(rawText);
    const sourceHash = createHash("sha256").update(buffer).digest("hex");
    const observedAt = new Date().toISOString();

    const leadTimeRecords = items
      .filter((i) => typeof i.kva === "number" && i.kva > 0 && typeof i.quoted_lead_time_weeks === "number" && i.quoted_lead_time_weeks > 0)
      .map((i) => ({
        category: "pad_mount_transformer",
        kva_min: i.kva!,
        kva_max: i.kva!,
        oem: i.quoted_oem ?? null,
        lead_time_weeks: i.quoted_lead_time_weeks!,
        source: "user_quote_pdf",
        source_hash: sourceHash,
        observed_at: observedAt,
      }));

    let quotes_recorded = 0;
    let already_indexed = false;
    if (leadTimeRecords.length > 0) {
      const existing = readShuntDb().lead_times.some((lt) => lt.source_hash === sourceHash);
      if (existing) {
        already_indexed = true;
      } else {
        insertLeadTimes(leadTimeRecords);
        quotes_recorded = leadTimeRecords.length;
      }
    }

    return NextResponse.json({ items, quotes_recorded, already_indexed });
  } catch (error) {
    return serverError("POST /api/parse-quote", error, "Failed to parse quote PDF");
  }
}
