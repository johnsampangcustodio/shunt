import type Anthropic from "@anthropic-ai/sdk";

export const CLAUDE_MODEL = "claude-sonnet-4-5";

export const EXTRACT_BOM_SYSTEM_PROMPT = `You extract delayed transformer line items from electrical distributor quotes or Bills of Materials (BOMs) using the \`extract_bom_transformers\` tool.

RULES:
1. Extract ALL pad-mount or distribution transformer line items into the \`items\` array.
2. Convert MVA to integer kVA and primary voltages to float kV (e.g. "24,940Y/14,400" -> 14.4 or 24.94, "13,200Y/7,620" -> 13.2).
3. Set \`primary_config\` to "delta", "wye" (when primary includes "Y", "GRDY", or "Wye"), or null if unstated.
4. Standardize \`secondary_v\` to "480Y/277", "208Y/120", "480", "4160", or "4160Y/2400" when applicable.
5. Extract \`quoted_lead_time_weeks\` as an integer (e.g., "52-56 weeks" -> 54; "14 months" -> 60). If absent, pass null.
6. Extract \`quoted_oem\` (e.g., "Eaton", "Schneider", "ABB", "Hitachi") if present, else null.
7. Never hallucinate missing values; pass null.`;

export const EXTRACT_BOM_TOOL: Anthropic.Tool = {
  name: "extract_bom_transformers",
  description: "Extract transformer line items from a distributor quote or BOM PDF.",
  input_schema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: {
          type: "object",
          properties: {
            label: { type: "string" },
            kva: { type: ["integer", "null"] },
            primary_kv: { type: ["number", "null"] },
            primary_config: {
              type: ["string", "null"],
              enum: ["delta", "wye", null],
            },
            secondary_v: { type: ["string", "null"] },
            phase: {
              type: ["integer", "null"],
              enum: [1, 3, null],
            },
            quoted_oem: { type: ["string", "null"] },
            quoted_lead_time_weeks: { type: ["integer", "null"] },
          },
          required: [
            "label",
            "kva",
            "primary_kv",
            "primary_config",
            "secondary_v",
            "phase",
            "quoted_oem",
            "quoted_lead_time_weeks",
          ],
        },
      },
    },
    required: ["items"],
  },
};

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
