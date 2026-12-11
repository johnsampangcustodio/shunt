import { useState, type RefObject } from "react";
import type { InventoryRecord } from "@/lib/db";
import type { MatchSpec } from "@/lib/match";

export type ComparisonUnit = Pick<InventoryRecord,
  "_id" | "stock_id" | "dealer" | "kva" | "primary_kv_options" |
  "secondary_v" | "primary_config" | "phase" | "quantity_available"
>;

interface ComparisonProps {
  units: ComparisonUnit[];
  baseline: MatchSpec | null;
  dialogRef: RefObject<HTMLDialogElement | null>;
  onRemove: (id: string) => void;
  onRequest: (id: string) => void;
  canRequest: (id: string) => boolean;
}

interface ComparisonField {
  label: string;
  value: (unit: ComparisonUnit) => string | null;
  target: (spec: MatchSpec) => string | null;
}

const engineeringFields: ComparisonField[] = [
  { label: "Capacity", value: (u) => `${u.kva.toLocaleString()} kVA`, target: (s) => `${s.kva.toLocaleString()} kVA` },
  { label: "Primary voltage", value: (u) => u.primary_kv_options.length ? `${u.primary_kv_options.join(", ")} kV` : null, target: (s) => `${s.primary_kv} kV` },
  { label: "Secondary voltage", value: (u) => u.secondary_v ? `${u.secondary_v} V` : null, target: (s) => `${s.secondary_v} V` },
  { label: "Phase", value: (u) => u.phase == null ? null : String(u.phase), target: (s) => String(s.phase) },
  { label: "Primary configuration", value: (u) => u.primary_config, target: (s) => s.primary_config === "any" ? null : s.primary_config },
];

export function ComparisonPanel({ units, baseline, dialogRef, onRemove, onRequest, canRequest }: ComparisonProps) {
  const [showAll, setShowAll] = useState(false);
  const rows = engineeringFields.map(({ label, value, target }) => {
    const candidates = units.map(value);
    const requested = baseline ? target(baseline) : null;
    const values = requested === null ? candidates : [requested, ...candidates];
    return { label, requested, candidates, differs: candidates.some((v) => v === null) || new Set(values).size > 1 };
  });
  const visibleRows = rows.filter((row) => showAll || row.differs);

  return (
    <dialog ref={dialogRef} className="inquiry-sheet comparison-dialog" aria-labelledby="comparison-heading"
      onClick={(event) => { if (event.target === event.currentTarget) dialogRef.current?.close(); }}>
      <header className="inquiry-header">
        <div>
          <h2 id="comparison-heading">Compare transformers</h2>
        </div>
        <button autoFocus type="button" className="ui-button ui-button--secondary" aria-label="Close comparison" onClick={() => dialogRef.current?.close()}>×</button>
      </header>
      {units.length > 0 && (
        <div className="comparison-body">
          <label className="comparison-filter">
            <input type="checkbox" checked={!showAll} onChange={(event) => setShowAll(!event.target.checked)} />
            Show differences and unlisted specs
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
                      <button type="button" className="ui-button ui-button--quiet comparison-remove" aria-label={`Remove ${unit.stock_id} from comparison`} onClick={() => onRemove(unit._id)}>Remove</button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visibleRows.map(({ label, requested, candidates, differs }) => (
                  <tr key={label} className={differs ? "comparison-difference" : undefined}>
                    <th scope="row">{label}</th>
                    {baseline && <td className="comparison-baseline">{requested ?? "Any"}</td>}
                    {units.map((unit, index) => (
                      <td key={unit._id}>
                        {candidates[index] ?? "Unlisted"}
                        {baseline && label === "Capacity" && unit.kva < baseline.kva && <span className="comparison-review">Below requested capacity</span>}
                      </td>
                    ))}
                  </tr>
                ))}
                <tr>
                  <th scope="row">Availability</th>
                  {baseline && <td className="comparison-baseline">—</td>}
                  {units.map((unit) => <td key={unit._id}>{unit.quantity_available === null ? "Quantity unconfirmed" : `${unit.quantity_available} listed`}</td>)}
                </tr>
                <tr>
                  <th scope="row">Inquiry</th>
                  {baseline && <td className="comparison-baseline">—</td>}
                  {units.map((unit) => (
                    <td key={unit._id}>
                      {canRequest(unit._id)
                        ? <button type="button" className="ui-button ui-button--secondary" aria-label={`Log swap inquiry for ${unit.stock_id}`} onClick={() => onRequest(unit._id)}>Log inquiry</button>
                        : "Unavailable for inquiry"}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
          {visibleRows.length === 0 && <p className="comparison-note">The listed electrical specs match across these columns.</p>}
        </div>
      )}
    </dialog>
  );
}
