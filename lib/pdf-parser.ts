export interface ExtractedBomItem {
  label: string;
  kva: number | null;
  primary_kv: number | null;
  primary_kv_options?: number[];
  primary_config: "delta" | "wye" | null;
  secondary_v: string | null;
  phase: 1 | 3 | null;
  quoted_oem: string | null;
  quoted_lead_time_weeks: number | null;
}

const OEMS = ["Eaton", "Schneider", "ABB", "Hitachi", "GE", "Siemens", "Square D"] as const;
const OEM_ALIASES: Record<string, string> = {
  "General Electric": "GE",
};
const STANDARD_PRIMARY_TAPS_DESC = [34.5, 24.94, 14.4, 13.8, 13.2, 12.47] as const;
const NEUTRAL_PAIRS: ReadonlyArray<[number, number]> = [
  [7.62, 13.2],
  [7.97, 13.8],
  [8.32, 14.4],
  [19.92, 34.5],
  [7.2, 12.47],
  [2.4, 4.16],
];
const CAPACITY_RE = /\b[\d,]+(?:\.\d+)?\s*(?:kVA|MVA)\b/i;

function splitVoltageTransition(text: string): { primaryPart: string; secondaryPart: string } | null {
  const match = text.match(/((?:\d+(?:\.\d+)?|\d{1,2},?\d{3})(?:\s*(?:Y|GRDY)?(?:\s*\/\s*[\d,.]+)?)?\s*(?:Y|GRDY)?\s*(?:kV|V))\s*(?:to|->|[-–])\s*(.+)$/i);
  if (!match || match.index === undefined) return null;
  return {
    primaryPart: text.slice(0, match.index + match[1].length),
    secondaryPart: match[2],
  };
}

function stripHighVoltageTokens(text: string): string {
  return text
    .replace(/\b(?:[5-9]|[1-6]\d)(?:\.\d+)?\s*(?:Y|GRDY)?(?:\s*\/\s*[\d.]+)?\s*kV\b/gi, " ")
    .replace(/\b(?:[5-9],?\d{3}|[1-6]\d,?\d{3})(?:\s*(?:Y|GRDY)?(?:\s*\/\s*\d{1,2},?\d{3})?)?\s*(?:Y|GRDY)?\s*V\b/gi, " ");
}

function parseKva(text: string): number | null {
  const mva = text.match(/(\d+(?:\.\d+)?)\s*MVA\b/i);
  if (mva) return Math.round(parseFloat(mva[1]) * 1000);
  const kva = text.match(/([\d,]+)\s*kVA\b/i);
  return kva ? parseInt(kva[1].replace(/,/g, ""), 10) : null;
}

function parsePrimaryKvDetails(text: string): { primary_kv: number | null; primary_kv_options: number[] } {
  const split = splitVoltageTransition(text);
  const source = split ? split.primaryPart : text;
  const clean = source
    .replace(/(?:480|208|240|120)\s*Y?\s*\/\s*(?:277|120)\s*V?/gi, " ")
    .replace(/4[,.]?160?\s*Y\s*\/\s*2[,.]?4(?:00)?\s*k?V?/gi, " ");

  const found: number[] = [];
  const addTap = (val: number) => {
    if (Number.isFinite(val) && val >= 1 && val <= 69 && !found.some((x) => Math.abs(x - val) < 0.005)) {
      found.push(Number(val.toFixed(2)));
    }
  };

  for (const m of clean.matchAll(/\b(\d{1,2}(?:\.\d{1,2})?)\s*(?:Y|GRDY)?(?:\s*\/\s*(\d{1,2}(?:\.\d{1,2})?))?\s*kV\b/gi)) {
    addTap(parseFloat(m[1]));
    if (m[2]) addTap(parseFloat(m[2]));
  }

  for (const m of clean.matchAll(/\b(\d{1,2},?\d{3})(?:\s*(?:Y|GRDY)?\s*\/\s*(\d{1,2},?\d{3}))?\s*(?:Y|GRDY)?\s*V\b/gi)) {
    addTap(parseInt(m[1].replace(/,/g, ""), 10) / 1000);
    if (m[2]) addTap(parseInt(m[2].replace(/,/g, ""), 10) / 1000);
  }

  const options = found.filter(
    (v) => !NEUTRAL_PAIRS.some(([ln, ll]) => Math.abs(v - ln) < 0.02 && found.some((x) => Math.abs(x - ll) < 0.02))
  );
  if (options.length === 0) return { primary_kv: null, primary_kv_options: [] };

  const stdMatch = STANDARD_PRIMARY_TAPS_DESC.find((std) => options.some((opt) => Math.abs(opt - std) <= 0.02));
  const selected = stdMatch
    ? options.find((opt) => Math.abs(opt - stdMatch) <= 0.02) ?? stdMatch
    : Math.max(...options);

  return { primary_kv: selected, primary_kv_options: options };
}

function parseSecondaryV(text: string): string | null {
  const split = splitVoltageTransition(text);
  const candidates = split ? [split.secondaryPart, text] : [text];

  for (const candidate of candidates) {
    if (/480\s*Y\s*\/\s*277/i.test(candidate)) return "480Y/277";
    if (/208\s*Y\s*\/\s*120/i.test(candidate)) return "208Y/120";
    if (/240\s*\/\s*120|120\s*\/\s*240/i.test(candidate)) return "240/120";
    if (/4[,.]?160?\s*Y\s*\/\s*2[,.]?4(?:00)?/i.test(candidate)) return "4160Y/2400";
  }

  const cleanFull = stripHighVoltageTokens(text);
  if (
    /\b480\s*V\b/i.test(cleanFull) ||
    (split && /\b480(?:\s*V)?(?!\s*(?:to|[-–]|\d|kVA|MVA|kV|wks?|weeks?|months?|mos?|lbs?))\b/i.test(split.secondaryPart)) ||
    /\b480(?![\d.])\b(?!\s*(?:to|[-–])\s*\d|\s*(?:kVA|MVA|kV|wks?|weeks?|months?|mos?|lbs?)\b)/i.test(cleanFull)
  ) {
    return "480";
  }

  if (split && /\b(?:4,?160\s*V?|4\.16\s*kV)\b(?!\s*(?:kVA|MVA|wks?|weeks?|months?|mos?|lbs?))/i.test(split.secondaryPart)) {
    return "4160";
  }

  const hasHigherPrimary = /\b(?:[5-9]|[1-6]\d)(?:\.\d+)?\s*(?:Y|GRDY)?\s*kV\b|\b(?:[5-9],?\d{3}|[1-6]\d,?\d{3})\s*(?:Y|GRDY)?\s*V\b/i.test(text);
  if (hasHigherPrimary && /\b(?:4,?160\s*V|4\.16\s*kV)\b/i.test(cleanFull)) {
    return "4160";
  }

  return null;
}

function parsePrimaryConfig(text: string): "delta" | "wye" | null {
  const split = splitVoltageTransition(text);
  const primaryText = split ? split.primaryPart : text;
  if (/\bdelta\b/i.test(primaryText)) return "delta";
  const cleaned = primaryText
    .replace(/(?:480|208)\s*Y\s*\/\s*(?:277|120)/gi, " ")
    .replace(/4[,.]?160?\s*Y\s*\/\s*2[,.]?4(?:00)?/gi, " ");
  if (/\bwye\b|\bgrdy\b|\b\d+(?:\.\d+)?\s*y\b/i.test(cleaned)) return "wye";
  if (/\bdelta\b/i.test(text) && !/\b(?:secondary|sec)\s+delta\b/i.test(text)) return "delta";
  return null;
}

function parseLeadTimeWeeks(text: string): number | null {
  for (const m of text.matchAll(/\b(\d{1,3})\s*(?:-|–|\bto\b)\s*(\d{1,3})\s*(?:weeks?|wks?)\b/gi)) {
    const lo = parseInt(m[1], 10);
    const hi = parseInt(m[2], 10);
    if (lo >= 1 && lo <= hi && hi <= 260) {
      return Math.round((lo + hi) / 2);
    }
  }
  for (const m of text.matchAll(/\b(\d{1,3})\s*(?:weeks?|wks?)\b/gi)) {
    const wks = parseInt(m[1], 10);
    if (wks >= 1 && wks <= 260) return wks;
  }
  for (const m of text.matchAll(/\b(\d{1,2})\s*(?:months?|mos?)\b/gi)) {
    const wks = Math.round(parseInt(m[1], 10) * 4.33);
    if (wks >= 1 && wks <= 260) return wks;
  }
  return null;
}

function parseOem(text: string): string | null {
  for (const [alias, normalized] of Object.entries(OEM_ALIASES)) {
    if (new RegExp(`\\b${alias}\\b`, "i").test(text)) return normalized;
  }
  return OEMS.find((oem) => new RegExp(`\\b${oem}\\b`, "i").test(text)) ?? null;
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
    let hasCapacity = CAPACITY_RE.test(line);
    let lastConsumedIdx = i;

    for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
      const nextLine = lines[j];
      const nextHasCapacity = CAPACITY_RE.test(nextLine);
      const nextLooksHeader = /(?:pad[-\s]?mount|transformer|^item\s+\d|^line\s+\d)/i.test(nextLine);
      const lineAfterNextHasCapacity = j + 1 < lines.length && CAPACITY_RE.test(lines[j + 1]);

      if (hasCapacity && (nextHasCapacity || (nextLooksHeader && lineAfterNextHasCapacity))) break;

      block.push(nextLine);
      lastConsumedIdx = j;
      if (nextHasCapacity) hasCapacity = true;
    }

    const text = block.join(" ");
    const kva = parseKva(text);
    if (!kva) continue;

    i = lastConsumedIdx;
    const { primary_kv, primary_kv_options } = parsePrimaryKvDetails(text);
    const labelSource = block.find((entry) => entry.length > 0) ?? line;

    const item: ExtractedBomItem = {
      label: formatBomLabel(labelSource),
      kva,
      primary_kv,
      ...(primary_kv_options.length > 1 ? { primary_kv_options } : {}),
      primary_config: parsePrimaryConfig(text),
      secondary_v: parseSecondaryV(text),
      phase: /single[-\s]?phase|1[-\s]?ph(?:ase)?|1\s*[ØφP]\b/i.test(text)
        ? 1
        : /three[-\s]?phase|3[-\s]?ph(?:ase)?|3\s*[ØφP]\b|480y\/277|208y\/120|delta/i.test(text)
          ? 3
          : null,
      quoted_oem: parseOem(text),
      quoted_lead_time_weeks: parseLeadTimeWeeks(text),
    };

    const key = [
      item.kva,
      item.primary_kv,
      item.primary_config,
      item.secondary_v,
      item.phase,
      item.quoted_oem,
      item.quoted_lead_time_weeks,
    ].join("|");
    if (!seen.has(key)) {
      seen.add(key);
      items.push(item);
    }
  }
  return items;
}
