import { useState, type RefObject } from "react";
import {
  formatConditionLabel,
  formatVerifiedAgo,
  type BriefSpec,
  type CandidateUnit,
} from "@/lib/swap-brief";

export type ComparisonUnit = CandidateUnit;

interface ComparisonProps {
  units: ComparisonUnit[];
  baseline: BriefSpec | null;
  copied: boolean;
  dialogRef: RefObject<HTMLDialogElement | null>;
  onRemove: (id: string) => void;
  onRequest: (id: string) => void;
  onCopyBrief: () => void;
  onPrintBrief: () => void;
  canRequest: (id: string) => boolean;
}

interface ComparisonField {
  label: string;
  value: (unit: ComparisonUnit) => string | null;
  target: (spec: BriefSpec) => string | null;
}

const engineeringFields: ComparisonField[] = [
  { label: "Capacity", value: (u) => `${u.kva.toLocaleString()} kVA`, target: (s) => `${s.kva.toLocaleString()} kVA` },
  { label: "Primary voltage", value: (u) => u.primary_kv_options.length ? `${u.primary_kv_options.join(", ")} kV` : null, target: (s) => `${s.primary_kv} kV` },
  { label: "Secondary voltage", value: (u) => u.secondary_v ? `${u.secondary_v} V` : null, target: (s) => `${s.secondary_v} V` },
  { label: "Phase", value: (u) => u.phase == null ? null : String(u.phase), target: (s) => String(s.phase) },
  { label: "Primary config", value: (u) => u.primary_config, target: (s) => s.primary_config === "any" ? "Any" : s.primary_config },
];

interface MetadataField {
  label: string;
  alwaysShowWhenPresent?: boolean;
  value: (unit: ComparisonUnit) => string | null;
}

const metadataFields: MetadataField[] = [
  { label: "Condition", value: (u) => formatConditionLabel(u.condition) },
  { label: "Manufacturer", value: (u) => u.manufacturer },
  { label: "Feed type", value: (u) => u.feed_type ? `${u.feed_type} feed` : null },
  { label: "Checked", value: (u) => formatVerifiedAgo(u.scraped_at) },
  {
    label: "Engineering checks",
    alwaysShowWhenPresent: true,
    value: (u) => (u.engineering_flags && u.engineering_flags.length > 0 ? u.engineering_flags.join("; ") : null),
  },
];

export function ComparisonPanel({
  units,
  baseline,
  copied,
  dialogRef,
  onRemove,
  onRequest,
  onCopyBrief,
  onPrintBrief,
  canRequest,
}: ComparisonProps) {
  const [showAll, setShowAll] = useState(false);

  const rows = engineeringFields.map(({ label, value, target }) => {
    const candidates = units.map(value);
    const requested = baseline ? target(baseline) : null;
    const comparableRequested = requested === "Any" ? null : requested;
    const values = comparableRequested === null ? candidates : [comparableRequested, ...candidates];
    return {
      label,
      requested,
      candidates,
      differs: candidates.some((v) => v === null) || new Set(values).size > 1,
    };
  });
  const visibleRows = rows.filter((row) => showAll || row.differs);

  const metaRows = metadataFields
    .map(({ label, alwaysShowWhenPresent, value }) => {
      const candidates = units.map(value);
      const hasAny = candidates.some((v) => v !== null);
      const differs = new Set(candidates).size > 1;
      return {
        label,
        candidates,
        hasAny,
        visible: hasAny && (alwaysShowWhenPresent || showAll || differs),
        differs,
      };
    })
    .filter((row) => row.visible);

  return (
    <dialog
      ref={dialogRef}
      className="inquiry-sheet comparison-dialog"
      aria-labelledby="comparison-heading"
      onClick={(event) => {
        if (event.target === event.currentTarget) dialogRef.current?.close();
      }}
    >
      <header className="inquiry-header">
        <div>
          <h2 id="comparison-heading">Compare transformers</h2>
        </div>
        <button
          autoFocus
          type="button"
          className="ui-button ui-button--secondary"
          aria-label="Close comparison"
          onClick={() => dialogRef.current?.close()}
        >
          ×
        </button>
      </header>
      {units.length > 0 && (
        <div className="comparison-body">
          <label className="comparison-filter">
            <input type="checkbox" checked={!showAll} onChange={(event) => setShowAll(!event.target.checked)} />
            Differences only
          </label>
          <div className="comparison-scroll" tabIndex={0} role="region" aria-label="Transformer spec comparison">
            <table className="comparison-table">
              <thead>
                <tr>
                  <th scope="col">Spec</th>
                  {baseline && <th className="comparison-baseline" scope="col">Requested spec</th>}
                  {units.map((unit) => (
                    <th key={unit._id} scope="col">
                      <strong>{unit.dealer}</strong>
                      <span className="comparison-stock">{unit.stock_id}</span>
                      <button
                        type="button"
                        className="ui-button ui-button--quiet comparison-remove"
                        aria-label={`Remove ${unit.stock_id} from comparison`}
                        onClick={() => onRemove(unit._id)}
                      >
                        Remove
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visibleRows.map(({ label, requested, candidates, differs }) => (
                  <tr key={label} className={differs ? "comparison-difference" : undefined}>
                    <th scope="row">{label}</th>
                    {baseline && <td className="comparison-baseline">{requested ?? "—"}</td>}
                    {units.map((unit, index) => (
                      <td key={unit._id}>
                        {candidates[index] ?? "—"}
                        {baseline && label === "Capacity" && unit.kva < baseline.kva && (
                          <span className="comparison-review">Below requested capacity</span>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
                {metaRows.map(({ label, candidates, differs }, rowIdx) => (
                  <tr
                    key={label}
                    className={[
                      rowIdx === 0 ? "comparison-section-start" : "",
                      differs ? "comparison-difference" : "",
                    ]
                      .filter(Boolean)
                      .join(" ") || undefined}
                  >
                    <th scope="row">{label}</th>
                    {baseline && <td className="comparison-baseline">—</td>}
                    {units.map((unit, index) => (
                      <td key={unit._id}>{candidates[index] ?? "—"}</td>
                    ))}
                  </tr>
                ))}
                <tr className={metaRows.length === 0 ? "comparison-section-start" : undefined}>
                  <th scope="row">Availability</th>
                  {baseline && <td className="comparison-baseline">—</td>}
                  {units.map((unit) => (
                    <td key={unit._id}>{unit.quantity_available === null ? "—" : `${unit.quantity_available} listed`}</td>
                  ))}
                </tr>
                <tr>
                  <th scope="row">Quote</th>
                  {baseline && <td className="comparison-baseline">—</td>}
                  {units.map((unit) => (
                    <td key={unit._id}>
                      {canRequest(unit._id) ? (
                        <button
                          type="button"
                          className="ui-button ui-button--secondary"
                          aria-label={`Check price and stock for ${unit.stock_id}`}
                          onClick={() => onRequest(unit._id)}
                        >
                          Check price & stock
                        </button>
                      ) : (
                        "Unavailable"
                      )}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
          {visibleRows.length === 0 && (
            <p className="comparison-note">Electrical specs match across these columns.</p>
          )}
          <footer className="inquiry-footer comparison-footer">
            <button type="button" className="ui-button ui-button--quiet" onClick={onCopyBrief}>
              {copied ? "Copied" : "Copy brief"}
            </button>
            <button type="button" className="ui-button ui-button--secondary" onClick={onPrintBrief}>
              Print brief
            </button>
          </footer>
        </div>
      )}
    </dialog>
  );
}
