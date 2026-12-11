export const INQUIRY_UPDATE_LABELS = {
  contacted: "Awaiting supplier",
  stock_confirmed: "Stock confirmed",
  delivery_confirmed: "Delivery date confirmed",
  unavailable: "Unavailable",
} as const;

export type InquiryUpdateKind = keyof typeof INQUIRY_UPDATE_LABELS;

export interface InquiryUpdateInput {
  kind: InquiryUpdateKind;
  evidence: string;
  quantity?: number;
  delivery_date?: string;
}

export interface InquiryUpdate extends InquiryUpdateInput {
  recorded_at: string;
}

export function inquiryNextStep(latest: InquiryUpdate | undefined, neededBy: string) {
  switch (latest?.kind) {
    case "contacted": return "Follow up for stock and delivery.";
    case "stock_confirmed": return "Confirm delivery date.";
    case "delivery_confirmed": return latest.delivery_date && latest.delivery_date > neededBy
      ? "Confirmed date is after the need-by date."
      : "Review the confirmed date against the project schedule.";
    case "unavailable": return "Return to search for alternatives.";
    default: return "Contact the supplier and record the reply.";
  }
}
