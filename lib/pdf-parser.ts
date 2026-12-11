export interface ExtractedBomItem {
  label: string;
  kva: number | null;
  primary_kv: number | null;
  primary_config: "delta" | "wye" | null;
  secondary_v: string | null;
  phase: 1 | 3 | null;
  quoted_oem: string | null;
  quoted_lead_time_weeks: number | null;
}

const OEMS = ["Eaton", "Schneider", "ABB", "Hitachi", "GE", "Siemens", "Square D"] as const;

function parseKva(text: string): number | null {
  const mva = text.match(/(\d+(?:\.\d+)?)\s*MVA\b/i);
  if (mva) return Math.round(parseFloat(mva[1]) * 1000);
  const kva = text.match(/([\d,]+)\s*kVA\b/i);
  return kva ? parseInt(kva[1].replace(/,/g, ""), 10) : null;
}

function parsePrimaryKv(text: string): number | null {
  const clean = text.replace(/(?:480|208|240|120|4\.?160?)\s*Y\s*\/\s*(?:277|120|2\.?4\d*)\s*k?V?/gi, "");
  const kv = clean.match(/\b(\d{1,2}(?:\.\d{1,2})?)\s*(?:Y|GRDY)?(?:\s*\/\s*[\d.]+)?\s*kV\b/i);
  if (kv) {
    const val = parseFloat(kv[1]);
    if (val >= 1 && val <= 69) return val;
  }
  const v = clean.match(/\b(\d{4,5})\s*(?:Y|GRDY)?\s*V?\b/i);
  if (v) {
    const num = parseInt(v[1], 10);
    if (num >= 1000 && num <= 69000) return Number((num / 1000).toFixed(2));
  }
  return null;
}

function parseSecondaryV(text: string): string | null {
  if (/480\s*Y\s*\/\s*277/i.test(text)) return "480Y/277";
  if (/208\s*Y\s*\/\s*120/i.test(text)) return "208Y/120";
  if (/240\s*\/\s*120/i.test(text)) return "240/120";
  if (/4\.?160?\s*Y\s*\/\s*2\.?4/i.test(text)) return "4160Y/2400";
  return /\b480\s*V?\b/i.test(text) && !/14400/i.test(text) ? "480" : null;
}

function parsePrimaryConfig(text: string): "delta" | "wye" | null {
  if (/\bdelta\b/i.test(text)) return "delta";
  const priText = text.replace(/(?:480|208|4\.?160?)\s*Y\s*\/\s*(?:277|120|2\.?4\d*)/gi, "");
  return /\bwye\b|grdy|\b\d+(?:\.\d+)?\s*y\b/i.test(priText) ? "wye" : null;
}

function parseLeadTimeWeeks(text: string): number | null {
  const range = text.match(/(\d+)\s*[-–to]+\s*(\d+)\s*(?:weeks?|wks?)\b/i);
  if (range) return Math.round((parseInt(range[1], 10) + parseInt(range[2], 10)) / 2);
  const wks = text.match(/(\d+)\s*(?:weeks?|wks?)\b/i);
  if (wks) return parseInt(wks[1], 10);
  const mos = text.match(/(\d+)\s*(?:months?|mos?)\b/i);
  return mos ? Math.round(parseInt(mos[1], 10) * 4.33) : null;
}

function formatBomLabel(line: string, maxLength = 76): string {
  const normalized = line.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) return normalized;
  const clipped = normalized.slice(0, maxLength - 1);
  const lastSpace = clipped.lastIndexOf(" ");
  const boundary = lastSpace > Math.floor(maxLength * 0.6) ? clipped.slice(0, lastSpace) : clipped;
  return `${boundary.replace(/[,:;/-]+$/, "").trimEnd()}…`;
}

export function extractBomItemsFromText(rawText: string): ExtractedBomItem[] {
  const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const seen = new Set<string>();
  const items: ExtractedBomItem[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/(kVA|MVA|pad[-\s]?mount|transformer)/i.test(line)) continue;

    const block = [line];
    for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
      if (/\b\d+(?:\.\d+)?\s*(?:kVA|MVA)\b/i.test(lines[j])) break;
      block.push(lines[j]);
    }
    const text = block.join(" ");
    const kva = parseKva(text);
    if (!kva) continue;

    const item: ExtractedBomItem = {
      label: formatBomLabel(line),
      kva,
      primary_kv: parsePrimaryKv(text),
      primary_config: parsePrimaryConfig(text),
      secondary_v: parseSecondaryV(text),
      phase: /single[-\s]?phase|1[-\s]?ph(?:ase)?|1\s*[ØφP]\b/i.test(text)
        ? 1
        : /three[-\s]?phase|3[-\s]?ph(?:ase)?|3\s*[ØφP]\b|480y\/277|208y\/120|delta/i.test(text)
          ? 3
          : null,
      quoted_oem: OEMS.find((oem) => new RegExp(`\\b${oem}\\b`, "i").test(text)) ?? null,
      quoted_lead_time_weeks: parseLeadTimeWeeks(text),
    };

    const key = `${item.kva}-${item.primary_kv}-${item.secondary_v}-${item.quoted_lead_time_weeks}`;
    if (!seen.has(key)) {
      seen.add(key);
      items.push(item);
    }
  }
  return items;
}
