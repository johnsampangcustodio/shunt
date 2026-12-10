import { createHash } from "crypto";
import Anthropic from "@anthropic-ai/sdk";
import { NextRequest, NextResponse } from "next/server";
import { extractText } from "unpdf";
import { extractBomItemsLocally } from "@/lib/bom-fallback";
import { badRequest, serverError } from "@/lib/http";
import { getShuntDb } from "@/lib/mongodb";
import {
  CLAUDE_MODEL,
  EXTRACT_BOM_SYSTEM_PROMPT,
  EXTRACT_BOM_TOOL,
  type ExtractedBomItem,
} from "@/lib/prompts";

const MAX_PDF_BYTES = 10 * 1024 * 1024;

function isPlaceholderKey(key?: string): boolean {
  return !key || key.trim() === "" || key.trim() === "sk-ant-..." || key.includes("...");
}

async function extractWithClaude(buffer: Buffer): Promise<ExtractedBomItem[]> {
  const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const response = await anthropic.messages.create({
    model: CLAUDE_MODEL,
    max_tokens: 4096,
    temperature: 0,
    system: [{ type: "text", text: EXTRACT_BOM_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
    tools: [EXTRACT_BOM_TOOL],
    tool_choice: { type: "tool", name: "extract_bom_transformers" },
    messages: [
      {
        role: "user",
        content: [
          {
            type: "document",
            source: { type: "base64", media_type: "application/pdf", data: buffer.toString("base64") },
          },
          { type: "text", text: "Extract all pad-mount and distribution transformer line items from this quote/BOM PDF." },
        ],
      },
    ],
  } as Anthropic.MessageCreateParamsNonStreaming);

  const toolBlock = response.content.find(
    (b): b is Anthropic.ToolUseBlock => b.type === "tool_use" && b.name === "extract_bom_transformers"
  );
  const input = (toolBlock?.input ?? { items: [] }) as { items?: ExtractedBomItem[] };
  return Array.isArray(input.items) ? input.items : [];
}

export async function POST(req: NextRequest) {
  try {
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

    let items: ExtractedBomItem[];
    if (isPlaceholderKey(process.env.ANTHROPIC_API_KEY)) {
      try {
        const { text } = await extractText(new Uint8Array(arrayBuffer), { mergePages: true });
        items = extractBomItemsLocally(text);
      } catch {
        return badRequest("Unable to parse corrupted or malformed PDF file.");
      }
    } else {
      items = await extractWithClaude(buffer);
    }

    const sourceHash = createHash("sha256").update(buffer).digest("hex");
    const observedAt = new Date().toISOString();
    const leadTimeRecords = items
      .filter((i) => typeof i.kva === "number" && i.kva > 0 && typeof i.quoted_lead_time_weeks === "number" && i.quoted_lead_time_weeks > 0)
      .map((i) => ({
        category: "pad_mount_transformer",
        kva_min: i.kva,
        kva_max: i.kva,
        oem: i.quoted_oem ?? null,
        lead_time_weeks: i.quoted_lead_time_weeks,
        source: "user_quote_pdf",
        source_hash: sourceHash,
        observed_at: observedAt,
      }));

    let quotes_recorded = 0;
    let already_indexed = false;
    if (leadTimeRecords.length > 0) {
      const db = await getShuntDb();
      const existing = await db.collection("lead_times").find({ source_hash: sourceHash }).project({ _id: 1 }).toArray();
      if (existing.length > 0) {
        already_indexed = true;
      } else {
        await db.collection("lead_times").insertMany(leadTimeRecords);
        quotes_recorded = leadTimeRecords.length;
      }
    }

    return NextResponse.json({ items, quotes_recorded, already_indexed });
  } catch (error) {
    return serverError("POST /api/parse-quote", error, "Failed to parse quote PDF");
  }
}
