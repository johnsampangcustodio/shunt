import type { PublicInventoryRecord } from "./db.ts";
import { shortDate } from "./inquiry-status.ts";

export interface BriefSpec {
  kva: number;
  primary_kv: number;
  primary_config: "any" | "delta" | "wye";
  secondary_v: string;
  phase: number;
}

export type CandidateUnit = PublicInventoryRecord & {
  match_type?: "EXACT" | "OVERSIZE";
  engineering_flags?: string[];
};

export interface PrintBriefData {
  kind: "single" | "comparison";
  spec: BriefSpec | null;
  units: CandidateUnit[];
  oemMedianWeeks: number | null;
  leadTimeSampleCount: number;
  quotedOem: string | null;
  quotedLeadTimeWeeks: number | null;
}

export function formatConditionLabel(cond: string | null): string | null {
  if (!cond) return null;
  if (cond === "new_surplus") return "New surplus";
  if (cond === "remanufactured") return "Remanufactured";
  return cond.charAt(0).toUpperCase() + cond.slice(1);
}

export function formatVerifiedAgo(iso?: string): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return null;
  const days = Math.max(0, Math.floor((Date.now() - ts) / 86_400_000));
  return days === 0 ? "checked today" : `checked ${days}d ago`;
}

export function formatSpecLine(spec: BriefSpec): string {
  const config = spec.primary_config !== "any" ? ` ${spec.primary_config}` : "";
  return `${spec.kva.toLocaleString()} kVA, ${spec.primary_kv} kV${config} to ${spec.secondary_v} V, ${spec.phase}-phase`;
}

export function formatUnitHighlights(unit: PublicInventoryRecord): string[] {
  const condition = formatConditionLabel(unit.condition);
  const items: Array<string | null> = [
    condition,
    unit.manufacturer,
    unit.feed_type ? `${unit.feed_type} feed` : null,
    unit.stock_id ? `Stock ${unit.stock_id}` : null,
  ];
  return items.filter((item): item is string => Boolean(item));
}

function benchmarkSummaryLines(input: {
  oemMedianWeeks: number | null;
  leadTimeSampleCount: number;
  quotedOem: string | null;
  quotedLeadTimeWeeks: number | null;
}): string[] {
  const lines: string[] = [];
  if (input.oemMedianWeeks !== null) {
    lines.push(
      `OEM benchmark: ${input.oemMedianWeeks} wks (${input.leadTimeSampleCount} ${input.leadTimeSampleCount === 1 ? "sample" : "samples"})`
    );
  }
  if (input.quotedLeadTimeWeeks !== null) {
    lines.push(`Your quote: ${input.quotedLeadTimeWeeks} wks${input.quotedOem ? ` (${input.quotedOem})` : ""}`);
  }
  return lines;
}

function unitLines(unit: CandidateUnit, labelPrefix = ""): string[] {
  const primary = unit.primary_kv_options.length
    ? `${unit.primary_kv_options.join(", ")} kV${unit.primary_config ? ` ${unit.primary_config}` : ""}`
    : "—";
  const secondary = unit.secondary_v ? `${unit.secondary_v} V` : "—";
  const checked = formatVerifiedAgo(unit.scraped_at);
  const details = formatUnitHighlights(unit);
  const out = [
    `${labelPrefix}${unit.dealer} (${unit.stock_id})`,
    `Ratings: ${unit.kva.toLocaleString()} kVA, ${primary} to ${secondary}, ${unit.phase ? `${unit.phase}-phase` : "phase —"}`,
  ];
  if (details.length > 0) out.push(`Details: ${details.join(", ")}`);
  out.push(
    `Availability: ${unit.quantity_available === null ? "—" : `${unit.quantity_available} listed`}${checked ? `, ${checked}` : ""}`
  );
  if (unit.engineering_flags && unit.engineering_flags.length > 0) {
    out.push(`Checks: ${unit.engineering_flags.join("; ")}`);
  }
  return out;
}

export function buildSingleSwapBriefText(input: {
  spec: BriefSpec | null;
  unit: CandidateUnit;
  oemMedianWeeks: number | null;
  leadTimeSampleCount: number;
  quotedOem: string | null;
  quotedLeadTimeWeeks: number | null;
}): string {
  const lines: string[] = [
    `SHUNT ENGINEERING SWAP BRIEF (${shortDate(new Date().toISOString())})`,
  ];
  if (input.spec) lines.push(`Requested: ${formatSpecLine(input.spec)}`);
  lines.push(...benchmarkSummaryLines(input));
  lines.push("", ...unitLines(input.unit, "Candidate: "));
  return lines.join("\n");
}

export function buildComparisonBriefText(input: {
  baseline: BriefSpec | null;
  units: CandidateUnit[];
  oemMedianWeeks: number | null;
  leadTimeSampleCount: number;
  quotedOem: string | null;
  quotedLeadTimeWeeks: number | null;
}): string {
  const lines: string[] = [
    `SHUNT COMPARISON BRIEF (${shortDate(new Date().toISOString())})`,
  ];
  if (input.baseline) {
    lines.push(`Requested: ${formatSpecLine(input.baseline)}`);
    lines.push(...benchmarkSummaryLines(input));
  }
  input.units.forEach((unit, idx) => {
    lines.push("", ...unitLines(unit, `Option ${idx + 1}: `));
  });
  return lines.join("\n");
}
