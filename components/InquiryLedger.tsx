import { useState, type FormEvent } from "react";
import type { PublicInquiryRecord } from "@/lib/db";
import {
  getInquiryMilestones,
  INQUIRY_UPDATE_LABELS,
  inquiryNextStep,
  shortDate,
  type InquiryUpdateKind,
} from "@/lib/inquiry-status";

interface InquiryActions {
  onUpdated: (inquiry: PublicInquiryRecord) => void;
  onFindAlternatives: (inquiry: PublicInquiryRecord) => void;
}

function InquiryItem({ inquiry, onUpdated, onFindAlternatives }: InquiryActions & { inquiry: PublicInquiryRecord }) {
  const [kind, setKind] = useState<InquiryUpdateKind>("contacted");
  const [evidence, setEvidence] = useState("");
  const [quantity, setQuantity] = useState("");
  const [date, setDate] = useState("");
  const [quotedPriceUsd, setQuotedPriceUsd] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const updates = inquiry.updates ?? [];
  const latest = updates.at(-1);
  const milestones = getInquiryMilestones(inquiry);
  const isUnavailable = latest?.kind === "unavailable";

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setFeedback(null);

    try {
      const response = await fetch("/api/inquiries", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: inquiry._id,
          kind,
          evidence,
          ...(kind === "stock_confirmed" ? { quantity: Number(quantity) } : {}),
          ...(kind === "delivery_confirmed" ? { delivery_date: date } : {}),
          ...((kind === "stock_confirmed" || kind === "delivery_confirmed") && quotedPriceUsd.trim()
            ? { quoted_price_usd: Number(quotedPriceUsd) }
            : {}),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw Error(data.error || "Could not save supplier reply.");
      onUpdated(data.inquiry as PublicInquiryRecord);
      setEvidence("");
      setQuantity("");
      setDate("");
      setQuotedPriceUsd("");
      setEditing(false);
      setFeedback({ error: false, text: "Reply saved." });
    } catch (error) {
      setFeedback({ error: true, text: error instanceof Error ? error.message : "Could not save supplier reply." });
    } finally {
      setSaving(false);
    }
  }

  return (
    <details className="inquiry-item">
      <summary>
        <span className="inquiry-item-name">
          <strong>{inquiry.dealer}</strong>
          <span>
            {inquiry.stock_id}, {inquiry.requested_spec.kva.toLocaleString()} kVA
            {inquiry.jobsite_zip ? `, ${inquiry.jobsite_zip}` : ""}
          </span>
        </span>
        <span className="inquiry-item-status">
          <strong>{latest ? INQUIRY_UPDATE_LABELS[latest.kind] : "Quote requested"}</strong>
          <span>{inquiry.needed_by_date ? `Need by ${shortDate(inquiry.needed_by_date)}` : `Logged ${shortDate(inquiry.created_at)}`}</span>
        </span>
      </summary>
      <div className="inquiry-item-body">
        <ol className="quote-milestones" aria-label="Inquiry milestones">
          {milestones.map((step) => (
            <li key={step.step} className="quote-milestone" data-status={step.status}>
              <strong>{step.label}</strong>
              <span>{step.detail}</span>
            </li>
          ))}
        </ol>
        <p className="inquiry-next-step">{inquiryNextStep(latest, inquiry.needed_by_date)}</p>
        {feedback && (
          <p className={feedback.error ? "feedback feedback--error" : "feedback feedback--positive"} role={feedback.error ? "alert" : "status"}>
            {feedback.text}
          </p>
        )}
        {updates.length > 0 && (
          <ol className="inquiry-evidence" aria-label="Supplier reply history">
            {updates.slice().reverse().map((update, index) => (
              <li key={`${update.recorded_at}-${index}`}>
                <div>
                  <strong>{INQUIRY_UPDATE_LABELS[update.kind]}</strong>
                  <time dateTime={update.recorded_at}>{shortDate(update.recorded_at)}</time>
                </div>
                <p>{update.evidence}</p>
                {update.quantity !== undefined && <p>{update.quantity} confirmed</p>}
                {update.delivery_date && <p>Delivery {shortDate(update.delivery_date)}</p>}
                {update.quoted_price_usd !== undefined && (
                  <p className="font-mono">${update.quoted_price_usd.toLocaleString()} USD quoted</p>
                )}
              </li>
            ))}
          </ol>
        )}
        {editing ? (
          <form className="supplier-update" onSubmit={(event) => void save(event)}>
            <label className="form-field">Update
              <select className="form-control" value={kind} onChange={(event) => setKind(event.target.value as InquiryUpdateKind)}>
                <option value="contacted">Supplier contacted</option>
                <option value="stock_confirmed">Stock confirmed</option>
                <option value="delivery_confirmed">Delivery date confirmed</option>
                <option value="unavailable">Unavailable</option>
              </select>
            </label>
            {kind === "stock_confirmed" && (
              <label className="form-field">Confirmed quantity
                <input className="form-control" type="number" min={1} max={10000} step={1} value={quantity} onChange={(event) => setQuantity(event.target.value)} required />
              </label>
            )}
            {kind === "delivery_confirmed" && (
              <label className="form-field">Delivery date
                <input className="form-control" type="date" min={new Date().toLocaleDateString("en-CA")} value={date} onChange={(event) => setDate(event.target.value)} required />
              </label>
            )}
            {(kind === "stock_confirmed" || kind === "delivery_confirmed") && (
              <label className="form-field">Quoted total ($ USD, optional)
                <input
                  className="form-control"
                  type="number"
                  min={100}
                  max={10000000}
                  step={1}
                  placeholder="Optional"
                  value={quotedPriceUsd}
                  onChange={(event) => setQuotedPriceUsd(event.target.value)}
                />
              </label>
            )}
            <label className="form-field">Supplier note or reference
              <textarea className="form-control" value={evidence} onChange={(event) => setEvidence(event.target.value)} maxLength={500} rows={3} required />
            </label>
            <div className="inquiry-footer">
              <button type="button" className="ui-button ui-button--quiet" disabled={saving} onClick={() => setEditing(false)}>Cancel</button>
              <button type="submit" className="ui-button ui-button--primary" disabled={saving}>{saving ? "Saving…" : "Save reply"}</button>
            </div>
          </form>
        ) : (
          <div className="inquiry-item-actions">
            {isUnavailable && (
              <button type="button" className="ui-button ui-button--primary" onClick={() => onFindAlternatives(inquiry)}>
                Find alternatives
              </button>
            )}
            <button
              type="button"
              className={isUnavailable ? "ui-button ui-button--quiet" : "ui-button ui-button--secondary"}
              onClick={() => { setFeedback(null); setEditing(true); }}
            >
              Log supplier reply
            </button>
          </div>
        )}
      </div>
    </details>
  );
}

export function InquiryLedger({ inquiries, onUpdated, onFindAlternatives }: InquiryActions & { inquiries: PublicInquiryRecord[] }) {
  return (
    <section className="workspace-pane inventory-panel" aria-labelledby="inquiries-heading">
      <header className="inventory-header">
        <div className="inventory-title">
          <h1 className="workspace-heading" id="inquiries-heading">Inquiries</h1>
          <span className="inventory-count">{inquiries.length} logged</span>
        </div>
      </header>
      {inquiries.length ? (
        inquiries.map((inquiry) => (
          <InquiryItem key={inquiry._id} inquiry={inquiry} onUpdated={onUpdated} onFindAlternatives={onFindAlternatives} />
        ))
      ) : (
        <p className="inventory-empty">No inquiries yet.</p>
      )}
    </section>
  );
}
