import { createHash } from "crypto";
import Anthropic from "@anthropic-ai/sdk";
import { NextRequest, NextResponse } from "next/server";
import { extractText } from "unpdf";
import { getShuntDb } from "@/lib/mongodb";
import {
  CLAUDE_MODEL,
  EXTRACT_BOM_SYSTEM_PROMPT,
  EXTRACT_BOM_TOOL,
  type ExtractedBomItem,
} from "@/lib/prompts";

const MAX_PDF_BYTES = 10 * 1024 * 1024;

function isPlaceholderAnthropicKey(key?: string): boolean {
  return !key || key.trim() === "" || key.trim() === "sk-ant-..." || key.includes("...");
}

function parseKvaFromText(text: string): number | null {
  const mvaMatch = text.match(/(\d+(?:\.\d+)?)\s*MVA\b/i);
  if (mvaMatch) {
    return Math.round(parseFloat(mvaMatch[1]) * 1000);
  }
  const kvaMatch = text.match(/([\d,]+)\s*kVA\b/i);
  if (kvaMatch) {
    return parseInt(kvaMatch[1].replace(/,/g, ""), 10);
  }
  return null;
}

function parsePrimaryKvFromText(text: string): number | null {
  const kvMatch = text.match(
    /\b(34\.5|24\.94|14\.4|13\.8|13\.2|12\.47|4\.16)\s*(?:Y|GRDY)?(?:\s*\/\s*[\d.]+)?\s*kV\b/i
  );
  if (kvMatch) return parseFloat(kvMatch[1]);
  const voltMatch = text.match(
    /\b(34500|24940|14400|13800|13200|12470|4160)\s*(?:Y|GRDY)?\s*V?\b/i
  );
  if (voltMatch) return Number((parseInt(voltMatch[1], 10) / 1000).toFixed(2));
  return null;
}

function parseSecondaryVFromText(text: string): string | null {
  if (/480\s*Y\s*\/\s*277/i.test(text)) return "480Y/277";
  if (/208\s*Y\s*\/\s*120/i.test(text)) return "208Y/120";
  if (/240\s*\/\s*120/i.test(text)) return "240/120";
  if (/4\.?160?\s*Y\s*\/\s*2\.?4/i.test(text)) return "4160Y/2400";
  if (/\b480\s*V?\b/i.test(text) && !/14400/i.test(text)) return "480";
  return null;
}

function parsePrimaryConfig(text: string): "delta" | "wye" | null {
  if (/\bdelta\b/i.test(text)) return "delta";
  const withoutSecondaryWye = text
    .replace(/480\s*Y\s*\/\s*277/gi, "")
    .replace(/208\s*Y\s*\/\s*120/gi, "")
    .replace(/4\.?160?\s*Y\s*\/\s*2\.?4\d*/gi, "");
  if (/\bwye\b|grdy|\b\d+(?:\.\d+)?\s*y\b/i.test(withoutSecondaryWye)) {
    return "wye";
  }
  return null;
}

function parseLeadTimeWeeks(text: string): number | null {
  const rangeMatch = text.match(/(\d+)\s*[-–to]+\s*(\d+)\s*(?:weeks?|wks?)\b/i);
  if (rangeMatch) {
    return Math.round((parseInt(rangeMatch[1], 10) + parseInt(rangeMatch[2], 10)) / 2);
  }
  const weeksMatch = text.match(/(\d+)\s*(?:weeks?|wks?)\b/i);
  if (weeksMatch) {
    return parseInt(weeksMatch[1], 10);
  }
  const monthsMatch = text.match(/(\d+)\s*(?:months?|mos?)\b/i);
  if (monthsMatch) {
    return Math.round(parseInt(monthsMatch[1], 10) * 4.33);
  }
  return null;
}

function parseOem(text: string): string | null {
  const oems = ["Eaton", "Schneider", "ABB", "Hitachi", "GE", "Siemens", "Square D"];
  for (const oem of oems) {
    if (new RegExp(`\\b${oem}\\b`, "i").test(text)) return oem;
  }
  return null;
}

function extractBomItemsLocally(rawText: string): ExtractedBomItem[] {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const items: ExtractedBomItem[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/(kVA|MVA|pad[-\s]?mount|transformer)/i.test(line)) continue;

    // Collect up to 4 lines for this line item, stopping before the next transformer kVA/MVA line
    const blockLines = [line];
    for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
      if (/\b\d+(?:\.\d+)?\s*(?:kVA|MVA)\b/i.test(lines[j])) break;
      blockLines.push(lines[j]);
    }
    const windowText = blockLines.join(" ");
    const kva = parseKvaFromText(windowText);
    if (!kva) continue;

    const primary_kv = parsePrimaryKvFromText(windowText);
    const primary_config = parsePrimaryConfig(windowText);
    const secondary_v = parseSecondaryVFromText(windowText);
    const phase: 1 | 3 | null = /single[-\s]?phase|1[-\s]?ph/i.test(windowText)
      ? 1
      : /three[-\s]?phase|3[-\s]?ph|480y\/277|208y\/120|delta/i.test(windowText)
        ? 3
        : null;

    items.push({
      label: line.slice(0, 80),
      kva,
      primary_kv,
      primary_config,
      secondary_v,
      phase,
      quoted_oem: parseOem(windowText),
      quoted_lead_time_weeks: parseLeadTimeWeeks(windowText),
    });
  }

  // Deduplicate by kva + primary_kv + secondary_v + lead_time
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.kva}-${item.primary_kv}-${item.secondary_v}-${item.quoted_lead_time_weeks}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function POST(req: NextRequest) {
  try {
    const formData = await req.formData();
    const file = formData.get("file");

    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: "Missing PDF file in form-data field 'file'." },
        { status: 400 }
      );
    }

    if (file.size === 0 || file.size > MAX_PDF_BYTES) {
      return NextResponse.json(
        { error: "PDF file must be between 1 byte and 10 MB." },
        { status: 400 }
      );
    }

    const isPdf =
      file.type === "application/pdf" ||
      file.name.toLowerCase().endsWith(".pdf");
    if (!isPdf) {
      return NextResponse.json(
        { error: "Only PDF files are supported." },
        { status: 400 }
      );
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (buffer.subarray(0, 5).toString("latin1") !== "%PDF-") {
      return NextResponse.json(
        { error: "Invalid PDF file: missing %PDF- header." },
        { status: 400 }
      );
    }
    const sourceHash = createHash("sha256").update(buffer).digest("hex");
    let items: ExtractedBomItem[] = [];

    if (isPlaceholderAnthropicKey(process.env.ANTHROPIC_API_KEY)) {
      try {
        const { text } = await extractText(new Uint8Array(arrayBuffer), {
          mergePages: true,
        });
        items = extractBomItemsLocally(text);
      } catch {
        return NextResponse.json(
          { error: "Unable to parse corrupted or malformed PDF file." },
          { status: 400 }
        );
      }
    } else {
      const base64Pdf = buffer.toString("base64");
      const anthropic = new Anthropic({
        apiKey: process.env.ANTHROPIC_API_KEY,
      });

      const response = await anthropic.messages.create({
        model: CLAUDE_MODEL,
        max_tokens: 4096,
        temperature: 0,
        system: EXTRACT_BOM_SYSTEM_PROMPT,
        tools: [EXTRACT_BOM_TOOL],
        tool_choice: { type: "tool", name: "extract_bom_transformers" },
        messages: [
          {
            role: "user",
            content: [
              {
                type: "document",
                source: {
                  type: "base64",
                  media_type: "application/pdf",
                  data: base64Pdf,
                },
              },
              {
                type: "text",
                text: "Extract all pad-mount and distribution transformer line items from this quote/BOM PDF.",
              },
            ],
          },
        ],
      } as Anthropic.MessageCreateParamsNonStreaming);

      const toolBlock = response.content.find(
        (block): block is Anthropic.ToolUseBlock =>
          block.type === "tool_use" && block.name === "extract_bom_transformers"
      );

      const parsed = (toolBlock?.input ?? { items: [] }) as {
        items?: ExtractedBomItem[];
      };
      items = Array.isArray(parsed.items) ? parsed.items : [];
    }

    // Crowdsourced Lead-Time Loop: deduplicate by PDF SHA-256 hash so repeats never inflate counts
    const leadTimeRecords = items
      .filter(
        (item) =>
          typeof item.kva === "number" &&
          item.kva > 0 &&
          typeof item.quoted_lead_time_weeks === "number" &&
          item.quoted_lead_time_weeks > 0
      )
      .map((item) => ({
        category: "pad_mount_transformer",
        kva_min: item.kva,
        kva_max: item.kva,
        oem: item.quoted_oem ?? null,
        lead_time_weeks: item.quoted_lead_time_weeks,
        source: "user_quote_pdf",
        source_hash: sourceHash,
        observed_at: new Date().toISOString(),
      }));

    let quotes_recorded = 0;
    let already_indexed = false;

    if (leadTimeRecords.length > 0) {
      const db = await getShuntDb();
      const existing = await db
        .collection("lead_times")
        .find({ source_hash: sourceHash })
        .project({ _id: 1 })
        .toArray();

      if (existing.length > 0) {
        already_indexed = true;
      } else {
        await db.collection("lead_times").insertMany(leadTimeRecords);
        quotes_recorded = leadTimeRecords.length;
      }
    }

    return NextResponse.json({ items, quotes_recorded, already_indexed });
  } catch (error) {
    console.error("POST /api/parse-quote error:", error);
    return NextResponse.json(
      { error: "Failed to parse quote PDF" },
      { status: 500 }
    );
  }
}
