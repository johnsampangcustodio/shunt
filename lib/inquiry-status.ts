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
  quoted_price_usd?: number;
}

export interface InquiryUpdate extends InquiryUpdateInput {
  recorded_at: string;
}

export interface InquiryMilestone {
  step: "logged" | "stock" | "schedule";
  label: string;
  detail: string;
  status: "done" | "active" | "pending" | "warning" | "failed";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export function shortDate(value: string): string {
  const calendarMatch = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (calendarMatch) {
    const year = parseInt(calendarMatch[1], 10);
    const month = parseInt(calendarMatch[2], 10);
    const day = parseInt(calendarMatch[3], 10);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${MONTHS[month - 1]} ${day}, ${year}`;
    }
  }
  const ts = Date.parse(value);
  if (Number.isNaN(ts)) return value;
  const d = new Date(ts);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

export function inquiryNextStep(latest: InquiryUpdate | undefined, neededBy?: string) {
  switch (latest?.kind) {
    case "contacted": return "Follow up for stock and delivery.";
    case "stock_confirmed": return "Confirm delivery date.";
    case "delivery_confirmed": return neededBy && latest.delivery_date && latest.delivery_date > neededBy
      ? "Confirmed date is after the need-by date."
      : "Review the confirmed date against the project schedule.";
    case "unavailable": return "Return to search for alternatives.";
    default: return "Awaiting Shunt availability check with the dealer.";
  }
}

export function getInquiryMilestones(inquiry: {
  needed_by_date?: string;
  created_at?: string;
  updates?: InquiryUpdate[];
}): InquiryMilestone[] {
  const updates = inquiry.updates ?? [];
  const logged: InquiryMilestone = {
    step: "logged",
    label: "Inquiry logged",
    detail: inquiry.needed_by_date
      ? `Need by ${shortDate(inquiry.needed_by_date)}`
      : inquiry.created_at
        ? `Logged ${shortDate(inquiry.created_at)}`
        : "Submitted",
    status: "done",
  };

  if (updates.at(-1)?.kind === "unavailable") {
    return [
      logged,
      { step: "stock", label: "Stock check", detail: "Unavailable", status: "failed" },
      { step: "schedule", label: "Schedule", detail: "Re-match needed", status: "pending" },
    ];
  }

  let lastUnavailableIdx = -1;
  for (let i = updates.length - 1; i >= 0; i--) {
    if (updates[i].kind === "unavailable") {
      lastUnavailableIdx = i;
      break;
    }
  }
  const activeUpdates = lastUnavailableIdx >= 0 ? updates.slice(lastUnavailableIdx + 1) : updates;

  const latestStock = [...activeUpdates].reverse().find((u) => u.kind === "stock_confirmed");
  const latestDelivery = [...activeUpdates].reverse().find((u) => u.kind === "delivery_confirmed");
  const latestPrice = [...activeUpdates].reverse().find((u) => typeof u.quoted_price_usd === "number")?.quoted_price_usd;
  const hasContacted = activeUpdates.some((u) => u.kind === "contacted");

  let stock: InquiryMilestone;
  if (latestStock && typeof latestStock.quantity === "number") {
    const priceSuffix = typeof latestPrice === "number" ? ` - $${latestPrice.toLocaleString()}` : "";
    stock = { step: "stock", label: "Stock check", detail: `${latestStock.quantity} confirmed${priceSuffix}`, status: "done" };
  } else if (latestDelivery) {
    const priceSuffix = typeof latestPrice === "number" ? ` - $${latestPrice.toLocaleString()}` : "";
    stock = { step: "stock", label: "Stock check", detail: `With delivery date${priceSuffix}`, status: "done" };
  } else if (hasContacted) {
    stock = { step: "stock", label: "Stock check", detail: "Awaiting supplier", status: "active" };
  } else {
    stock = { step: "stock", label: "Stock check", detail: "Not contacted", status: "pending" };
  }

  let schedule: InquiryMilestone;
  if (latestDelivery && latestDelivery.delivery_date) {
    const isLate = Boolean(inquiry.needed_by_date && latestDelivery.delivery_date > inquiry.needed_by_date);
    schedule = {
      step: "schedule",
      label: "Schedule",
      detail: isLate
        ? `${shortDate(latestDelivery.delivery_date)} after need-by`
        : inquiry.needed_by_date
          ? `${shortDate(latestDelivery.delivery_date)} fits schedule`
          : shortDate(latestDelivery.delivery_date),
      status: isLate ? "warning" : "done",
    };
  } else {
    schedule = { step: "schedule", label: "Schedule", detail: "Date unconfirmed", status: "pending" };
  }

  return [logged, stock, schedule];
}
