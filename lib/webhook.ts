const ALLOWED_WEBHOOK_HOSTS = new Set(["hooks.slack.com", "discord.com", "discordapp.com"]);

export function escapeSlackText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function isAllowedWebhookUrl(raw: string, allowLocalTestHttp = false): boolean {
  try {
    const parsed = new URL(raw.trim());
    if (allowLocalTestHttp && parsed.protocol === "http:" && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")) {
      return true;
    }
    if (parsed.protocol !== "https:") return false;
    return ALLOWED_WEBHOOK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function safeSlackLink(url: string, label: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return escapeSlackText(url);
    return `<${escapeSlackText(parsed.toString())}|${escapeSlackText(label)}>`;
  } catch {
    return escapeSlackText(label);
  }
}

export function buildSlackInquiryMessage(input: {
  inquiryId: string;
  dealer: string;
  stockId: string;
  sourceUrl: string;
  requestedSpec: {
    kva: number;
    primary_kv: number;
    primary_config: string;
    secondary_v: string;
    phase: number;
  };
  buyerCompany: string;
  buyerEmail: string;
  neededByDate?: string;
  jobsiteZip?: string;
}): string {
  const cfg = input.requestedSpec.primary_config !== "any" ? ` ${input.requestedSpec.primary_config}` : "";
  const timingParts = [
    input.neededByDate ? `Need by: *${escapeSlackText(input.neededByDate)}*` : "Need by: Flexible / ASAP check",
    input.jobsiteZip ? `Jobsite: ${escapeSlackText(input.jobsiteZip)}` : null,
  ].filter(Boolean);
  const lines = [
    `*SHUNT SWAP LEAD* (${escapeSlackText(input.inquiryId)})`,
    `Buyer: *${escapeSlackText(input.buyerCompany)}* (${escapeSlackText(input.buyerEmail)})`,
    `Requested spec: ${input.requestedSpec.kva.toLocaleString()} kVA, ${input.requestedSpec.primary_kv} kV${escapeSlackText(cfg)} to ${escapeSlackText(input.requestedSpec.secondary_v)} V, ${input.requestedSpec.phase}-phase`,
    timingParts.join(" | "),
    `Matched unit: *${escapeSlackText(input.dealer)}* - Stock ${escapeSlackText(input.stockId)} (${safeSlackLink(input.sourceUrl, "Dealer yard listing")})`,
  ];
  return lines.join("\n");
}

export function buildSlackSurplusMessage(input: {
  submissionId: string;
  sellerCompany: string;
  sellerEmail: string;
  kva: number;
  primaryKv: number;
  secondaryV: string;
  phase: number;
  condition: string;
  location: string;
  askingPriceUsd?: number;
  notes?: string;
}): string {
  const lines = [
    `*SHUNT SURPLUS LISTING* (${escapeSlackText(input.submissionId)})`,
    `Seller: *${escapeSlackText(input.sellerCompany)}* (${escapeSlackText(input.sellerEmail)})`,
    `Unit: ${input.kva.toLocaleString()} kVA, ${input.primaryKv} kV to ${escapeSlackText(input.secondaryV)} V, ${input.phase}-phase (${escapeSlackText(input.condition)})`,
    `Location: ${escapeSlackText(input.location)}${typeof input.askingPriceUsd === "number" ? ` | Asking: $${input.askingPriceUsd.toLocaleString()} USD` : ""}`,
  ];
  if (input.notes) lines.push(`Notes: ${escapeSlackText(input.notes)}`);
  return lines.join("\n");
}

export async function postWebhookAlert(
  webhookUrl: string | undefined,
  text: string,
  options?: { allowLocalTestHttp?: boolean }
): Promise<boolean> {
  if (!webhookUrl) return false;
  const trimmed = webhookUrl.trim();
  if (!isAllowedWebhookUrl(trimmed, options?.allowLocalTestHttp)) return false;

  const isDiscord = new URL(trimmed).hostname.toLowerCase().includes("discord");
  const body = isDiscord ? JSON.stringify({ content: text }) : JSON.stringify({ text });

  try {
    const res = await fetch(trimmed, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      signal: AbortSignal.timeout(3500),
    });
    return res.ok;
  } catch {
    return false;
  }
}
