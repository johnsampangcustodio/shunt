"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { KeywayLockup } from "@/components/KeywayLogo";
import { ComparisonPanel } from "@/components/ComparisonPanel";
import { InquiryLedger } from "@/components/InquiryLedger";
import type { InquiryRecord } from "@/lib/db";

interface MatchUnit {
  _id: string;
  dealer: string;
  source_url: string;
  stock_id: string;
  title: string | null;
  kva: number;
  primary_kv_options: number[];
  primary_config: "delta" | "wye" | null;
  secondary_v: string | null;
  phase: number | null;
  feed_type: string | null;
  fluid: string | null;
  condition: string | null;
  manufacturer: string | null;
  quantity_available: number | null;
  scraped_at?: string;
  match_type: "EXACT" | "OVERSIZE";
  engineering_flags: string[];
}

interface MatchResponse {
  oem_median_weeks: number | null;
  lead_time_sample_count: number;
  matches: MatchUnit[];
}

interface ExtractedBomItem {
  label: string;
  kva: number | null;
  primary_kv: number | null;
  primary_config: "delta" | "wye" | null;
  secondary_v: string | null;
  phase: 1 | 3 | null;
  quoted_oem: string | null;
  quoted_lead_time_weeks: number | null;
}


type ActiveTab = "search" | "inventory" | "inquiries";

interface SearchSpec {
  kva: number;
  primary_kv: number;
  primary_config: "any" | "delta" | "wye";
  secondary_v: string;
  phase: number;
}

const DEFAULT_SPEC: SearchSpec = { kva: 2500, primary_kv: 14.4, primary_config: "any", secondary_v: "480Y/277", phase: 3 };

const KVA_OPTIONS = [500, 750, 1000, 1500, 2000, 2500, 3000, 3500, 5000];
const PRIMARY_KV_OPTIONS = [12.47, 13.2, 13.8, 14.4, 34.5];
const SECONDARY_V_OPTIONS = ["480Y/277", "208Y/120", "480", "4160", "4160Y/2400"];

function formatVerifiedAgo(iso?: string): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return null;
  const days = Math.max(0, Math.floor((Date.now() - ts) / 86_400_000));
  return days === 0 ? "checked today" : `checked ${days}d ago`;
}

function formatCondition(cond: string | null): string {
  if (!cond) return "Condition unconfirmed";
  if (cond === "new_surplus") return "New surplus";
  if (cond === "remanufactured") return "Remanufactured";
  return cond.charAt(0).toUpperCase() + cond.slice(1);
}


function getInventorySpec(unit: MatchUnit): SearchSpec | null {
  const primaryKv = unit.primary_kv_options[0];
  if (!primaryKv || !unit.secondary_v || !unit.phase) return null;
  return {
    kva: unit.kva,
    primary_kv: primaryKv,
    primary_config: unit.primary_config ?? "any",
    secondary_v: unit.secondary_v,
    phase: unit.phase,
  };
}

function inventoryRowSignature(unit: MatchUnit) {
  return JSON.stringify([unit.kva, unit.primary_kv_options, unit.secondary_v, unit.dealer, unit.condition, unit.quantity_available]);
}
export default function ShuntDashboard() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("search");
  const [bootstrapState, setBootstrapState] = useState<"loading" | "ready" | "failed">("loading");

  const [kva, setKva] = useState<number>(DEFAULT_SPEC.kva);
  const [primaryKv, setPrimaryKv] = useState<number>(DEFAULT_SPEC.primary_kv);
  const [primaryConfig, setPrimaryConfig] = useState<"any" | "delta" | "wye">(DEFAULT_SPEC.primary_config);
  const [secondaryV, setSecondaryV] = useState<string>(DEFAULT_SPEC.secondary_v);
  const [phase, setPhase] = useState<number>(DEFAULT_SPEC.phase);

  const [isSearching, setIsSearching] = useState(false);
  const [isParsingPdf, setIsParsingPdf] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [bomItems, setBomItems] = useState<ExtractedBomItem[]>([]);
  const [selectedBomIdx, setSelectedBomIdx] = useState<number | null>(null);

  const [searchedSpec, setSearchedSpec] = useState<SearchSpec>(DEFAULT_SPEC);
  const [matchResult, setMatchResult] = useState<MatchResponse | null>(null);
  const [allInventory, setAllInventory] = useState<MatchUnit[]>([]);
  const [inventoryUnit, setInventoryUnit] = useState<MatchUnit | null>(null);
  const [dealerFilter, setDealerFilter] = useState<string>("all");
  const [savedInquiries, setSavedInquiries] = useState<InquiryRecord[]>([]);

  const [comparison, setComparison] = useState<{ units: MatchUnit[]; baseline: SearchSpec | null }>({ units: [], baseline: null });

  const [inquirySpec, setInquirySpec] = useState<SearchSpec>(DEFAULT_SPEC);
  const [inquiryUnit, setInquiryUnit] = useState<MatchUnit | null>(null);
  const [buyerEmail, setBuyerEmail] = useState("");
  const [buyerCompany, setBuyerCompany] = useState("");
  const [neededByDate, setNeededByDate] = useState("");
  const [isSubmittingInquiry, setIsSubmittingInquiry] = useState(false);
  const [inquiryFeedback, setInquiryFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const comparisonDialogRef = useRef<HTMLDialogElement | null>(null);
  const inventoryDialogRef = useRef<HTMLDialogElement | null>(null);
  const inquiryDialogRef = useRef<HTMLDialogElement | null>(null);
  const searchVersion = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/bootstrap", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            defaultMatch?: MatchResponse;
            inventory?: MatchUnit[];
            inquiries?: InquiryRecord[];
          } | null
        ) => {
          if (cancelled) return;
          if (!data) {
            setBootstrapState("failed");
            return;
          }
          setBootstrapState(data.defaultMatch ? "ready" : "failed");
          if (data.defaultMatch && searchVersion.current === 0) setMatchResult(data.defaultMatch);
          if (data.inventory) setAllInventory(data.inventory);
          if (data.inquiries) setSavedInquiries(data.inquiries);
        }
      )
      .catch(() => { if (!cancelled) setBootstrapState("failed"); });

    return () => {
      cancelled = true;
    };
  }, []);

  const runMatch = useCallback(
    async (params?: SearchSpec, excludeUnitId?: string) => {
      const payload = params ?? {
        kva,
        primary_kv: primaryKv,
        primary_config: primaryConfig,
        secondary_v: secondaryV,
        phase,
      };

      const version = ++searchVersion.current;
      setIsSearching(true);
      setErrorMsg(null);
      try {
        const res = await fetch("/api/match", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Match request failed.");
        if (searchVersion.current === version) {
          setSearchedSpec(payload);
          const result = data as MatchResponse;
          setMatchResult(excludeUnitId ? {
            ...result,
            matches: result.matches.filter((unit) => unit._id !== excludeUnitId),
          } : result);
        }
      } catch (err) {
        if (searchVersion.current === version) setErrorMsg(err instanceof Error ? err.message : "Failed to match units.");
      } finally {
        if (searchVersion.current === version) setIsSearching(false);
      }
    },
    [kva, primaryKv, primaryConfig, secondaryV, phase]
  );

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSelectedBomIdx(null);
    await runMatch();
  };

  const applySpecAndMatch = useCallback(
    async (spec: SearchSpec, excludeUnitId?: string) => {
      setKva(spec.kva);
      setPrimaryKv(spec.primary_kv);
      setPrimaryConfig(spec.primary_config);
      setSecondaryV(spec.secondary_v);
      setPhase(spec.phase);
      setActiveTab("search");
      await runMatch(spec, excludeUnitId);
    },
    [runMatch]
  );

  const applyBomItemAndSearch = useCallback(
    async (item: ExtractedBomItem, idx: number) => {
      setSelectedBomIdx(idx);
      await applySpecAndMatch({
        kva: item.kva ?? kva,
        primary_kv: item.primary_kv ?? primaryKv,
        primary_config: item.primary_config ?? "any",
        secondary_v: item.secondary_v ?? secondaryV,
        phase: item.phase ?? 3,
      });
    },
    [applySpecAndMatch, kva, primaryKv, secondaryV]
  );

  const parseQuoteFile = useCallback(
    async (file: File) => {
      if (file.size === 0 || file.size > 10 * 1024 * 1024) {
        setErrorMsg("PDF must be under 10 MB.");
        return;
      }

      setIsParsingPdf(true);
      setErrorMsg(null);
      setBomItems([]);
      setSelectedBomIdx(null);

      try {
        const formData = new FormData();
        formData.append("file", file);

        const res = await fetch("/api/parse-quote", { method: "POST", body: formData });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to parse PDF.");

        const items = (data.items ?? []) as ExtractedBomItem[];
        setBomItems(items);

        if (items.length === 0) {
          setErrorMsg("No transformer items found in PDF.");
        } else {
          await applyBomItemAndSearch(items[0], 0);
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "PDF extraction failed.");
      } finally {
        setIsParsingPdf(false);
        if (fileInputRef.current) fileInputRef.current.value = "";
      }
    },
    [applyBomItemAndSearch]
  );

  const handlePdfUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) await parseQuoteFile(file);
  };

  useEffect(() => {
    const dialog = inventoryDialogRef.current;
    if (inventoryUnit && dialog && !dialog.open) dialog.showModal();
  }, [inventoryUnit]);

  const openInquiryModal = (unit: MatchUnit, spec: SearchSpec) => {
    setInquirySpec(spec);
    setInquiryUnit(unit);
    setInquiryFeedback(null);
  };

  useEffect(() => {
    const dialog = inquiryDialogRef.current;
    if (inquiryUnit && dialog && !dialog.open) dialog.showModal();
  }, [inquiryUnit]);


  const closeInquiry = () => {
    const dialog = inquiryDialogRef.current;
    if (!dialog?.open || dialog.dataset.closing === "true") return;

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      dialog.close();
      return;
    }

    dialog.dataset.closing = "true";
    const exit = dialog.animate(
      [
        { transform: "translateY(0)", opacity: 1 },
        { transform: "translateY(18px)", opacity: 0 },
      ],
      { duration: 180, easing: "cubic-bezier(.4, 0, .6, 1)", fill: "forwards" },
    );
    void exit.finished.then(
      () => {
        if (dialog.open) dialog.close();
        exit.cancel();
      },
      () => {
        if (dialog.open) dialog.close();
      },
    );
  };

  const handleInquirySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inquiryUnit) return;

    setIsSubmittingInquiry(true);
    setInquiryFeedback(null);

    try {
      const res = await fetch("/api/inquiries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          unit_id: inquiryUnit._id,
          dealer: inquiryUnit.dealer,
          stock_id: inquiryUnit.stock_id,
          requested_spec: inquirySpec,
          buyer_email: buyerEmail,
          buyer_company: buyerCompany,
          needed_by_date: neededByDate,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to submit inquiry.");

      setInquiryFeedback({
        type: "success",
        text: "Inquiry saved.",
      });
      if (data.inquiry) {
        setSavedInquiries((prev) => [data.inquiry as InquiryRecord, ...prev]);
      }
      setBuyerEmail("");
      setBuyerCompany("");
      setNeededByDate("");
    } catch (err) {
      setInquiryFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Submission failed.",
      });
    } finally {
      setIsSubmittingInquiry(false);
    }
  };

  const dealers = useMemo(
    () => Array.from(new Set(allInventory.map((u) => u.dealer))).sort(),
    [allInventory]
  );

  const filteredInventory = useMemo(
    () =>
      dealerFilter === "all"
        ? allInventory
        : allInventory.filter((u) => u.dealer === dealerFilter),
    [allInventory, dealerFilter]
  );

  const inventoryIndex = filteredInventory.findIndex((unit) => unit._id === inventoryUnit?._id);

  function toggleComparison(unit: MatchUnit, baseline: SearchSpec | null) {
    setComparison((previous) => {
      if (previous.units.some((candidate) => candidate._id === unit._id)) {
        const units = previous.units.filter((candidate) => candidate._id !== unit._id);
        return { units, baseline: units.length > 0 ? previous.baseline : null };
      }
      if (previous.units.length >= 2) return previous;
      return { units: [...previous.units, unit], baseline: previous.baseline ?? baseline };
    });
  }

  function compareControl(unit: MatchUnit, baseline: SearchSpec | null) {
    const selected = comparison.units.some((candidate) => candidate._id === unit._id);
    return (
      <button type="button" className="ui-button ui-button--quiet compare-toggle" aria-pressed={selected}
        disabled={!selected && comparison.units.length >= 2} onClick={() => toggleComparison(unit, baseline)}>
        {selected ? "Added to comparison" : "Add to compare"}
      </button>
    );
  }

  const repeatedInventoryRows = new Map<string, number>();
  for (const unit of filteredInventory) {
    const signature = inventoryRowSignature(unit);
    repeatedInventoryRows.set(signature, (repeatedInventoryRows.get(signature) ?? 0) + 1);
  }
  const kvaSelectOptions = KVA_OPTIONS.includes(kva)
    ? KVA_OPTIONS
    : [...KVA_OPTIONS, kva].sort((a, b) => a - b);

  const kvSelectOptions = PRIMARY_KV_OPTIONS.includes(primaryKv)
    ? PRIMARY_KV_OPTIONS
    : [...PRIMARY_KV_OPTIONS, primaryKv].sort((a, b) => a - b);

  const secondarySelectOptions = SECONDARY_V_OPTIONS.includes(secondaryV)
    ? SECONDARY_V_OPTIONS
    : [...SECONDARY_V_OPTIONS, secondaryV];


  const visibleMatch = !isSearching && !errorMsg ? matchResult : null;
  const waitingForMatches = isSearching || (!matchResult && bootstrapState === "loading");
  const tabs: { id: ActiveTab; label: string }[] = [
    { id: "search", label: "Search" },
    { id: "inventory", label: "Inventory" },
    { id: "inquiries", label: "Inquiries" },
  ];

  return (
    <div className={comparison.units.length ? "app-shell app-shell--comparing" : "app-shell"}>
      <a className="skip-link" href="#main-content">Skip to content</a>
      <header className="site-header">
        <div className="site-wrap header-inner">
          <button type="button" className="brand-home" aria-label="Shunt home" onClick={() => setActiveTab("search")}>
            <KeywayLockup />
          </button>
          <nav aria-label="Workspace" className="workspace-nav" data-active={activeTab}>
            {tabs.map(({ id, label }) => (
              <button key={id} type="button" aria-current={activeTab === id ? "page" : undefined} onClick={() => setActiveTab(id)}>
                {label}
              </button>
            ))}
          </nav>
        </div>
      </header>
      <main id="main-content" className="site-wrap app-main" tabIndex={-1}>
        {activeTab === "search" && (
          <>

            <section className="search-panel" aria-labelledby="search-title">
              <h1 id="search-title">Find a transformer</h1>
              <form className="search-form" onSubmit={handleFormSubmit} aria-busy={isSearching}>
                <div className="search-fields">
                  <label className="form-field">Capacity (kVA)
                    <select className="form-control" value={kva} onChange={(e) => setKva(Number(e.target.value))}>
                      {kvaSelectOptions.map((value) => <option key={value} value={value}>{value.toLocaleString()}</option>)}
                    </select>
                  </label>
                  <label className="form-field">Primary (kV)
                    <select className="form-control" value={primaryKv} onChange={(e) => setPrimaryKv(Number(e.target.value))}>
                      {kvSelectOptions.map((value) => <option key={value} value={value}>{value}</option>)}
                    </select>
                  </label>
                  <label className="form-field">Secondary (V)
                    <select className="form-control" value={secondaryV} onChange={(e) => setSecondaryV(e.target.value)}>
                      {secondarySelectOptions.map((value) => <option key={value} value={value}>{value}</option>)}
                    </select>
                  </label>
                </div>

                <button type="submit" className="ui-button ui-button--primary search-submit" disabled={isSearching || isParsingPdf} data-searching={isSearching}>
                  <span>{isSearching ? "Searching…" : "Find matches"}</span>
                  <span className="search-button-icon" aria-hidden="true">
                    {isSearching ? <span className="search-spinner" /> : <span className="search-arrow">→</span>}
                  </span>
                </button>
              </form>

              <div className="search-tools">
                <details className="advanced-fields" name="search-options">
                  <summary>Advanced specs</summary>
                  <div className="advanced-grid">
                    <label className="form-field">Primary configuration
                      <select className="form-control" value={primaryConfig} onChange={(e) => setPrimaryConfig(e.target.value as "any" | "delta" | "wye")}>
                        <option value="any">Any</option><option value="delta">Delta</option><option value="wye">Wye</option>
                      </select>
                    </label>
                    <label className="form-field">Phase
                      <select className="form-control" value={phase} onChange={(e) => setPhase(Number(e.target.value))}>
                        <option value={3}>Three-phase</option><option value={1}>Single-phase</option>
                      </select>
                    </label>
                  </div>
                </details>
                <input ref={fileInputRef} type="file" accept="application/pdf,.pdf" onChange={handlePdfUpload} hidden />
                <button type="button" className="ui-button ui-button--quiet quote-upload state-progress" aria-busy={isParsingPdf} disabled={isParsingPdf || isSearching} onClick={() => fileInputRef.current?.click()}>
                  {isParsingPdf ? "Reading PDF…" : "Upload quote PDF"}
                </button>
              </div>

              {bomItems.length > 0 && (
                <div className="quote-items">
                  <h3>Quote items</h3>
                  <div className="flex flex-wrap gap-2">
                    {bomItems.map((item, idx) => (
                      <button key={idx} type="button" disabled={isSearching} aria-pressed={selectedBomIdx === idx} className="ui-button ui-button--secondary quote-item" onClick={() => void applyBomItemAndSearch(item, idx)}>
                        <span>{item.label}</span><small>{item.kva ?? "Unknown"} kVA, {item.primary_kv ?? "unknown"} kV to {item.secondary_v ?? "unknown"} V</small>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {errorMsg && <p className="feedback feedback--error" role="alert">{errorMsg}</p>}
            </section>

            <section className="match-section" aria-labelledby="matches-heading">
              <div className="match-heading">
                <h2 id="matches-heading">Matches</h2>
                {visibleMatch && <span className="match-count" aria-hidden="true">{visibleMatch.matches.length}</span>}
              </div>
              <p className="sr-only" role="status">{isSearching ? "Searching supplier listings." : visibleMatch ? `${visibleMatch.matches.length} ${visibleMatch.matches.length === 1 ? "match" : "matches"} found.` : " "}</p>
              <div aria-busy={isSearching}>
                {waitingForMatches && <div className="result-skeleton" aria-hidden="true"><span /><span /><span /></div>}
                {visibleMatch && visibleMatch.matches.length === 0 && (
                  <div className="empty-state">
                    <h3>No matches for these specs</h3>
                    <button type="button" className="ui-button ui-button--secondary" onClick={() => setActiveTab("inventory")}>Browse inventory</button>
                  </div>
                )}
                {!visibleMatch && !waitingForMatches && !errorMsg && <p className="match-fallback">Run a search to see matches.</p>}
                <div className="result-list">
                  {visibleMatch?.matches.map((unit, index) => {
                    const needsReview = unit.match_type !== "EXACT" || unit.engineering_flags.length > 0;
                    const checked = formatVerifiedAgo(unit.scraped_at);
                    return (
                      <article key={unit._id} className="result-card" style={{ "--match-order": Math.min(index, 4) } as React.CSSProperties}>
                        <div className="result-main">
                          <span className={needsReview ? "fit-pill fit-pill--review result-fit-enter" : "fit-pill result-fit-enter"}>
                            {needsReview ? "Engineering review" : "Rating match"}
                          </span>
                          <h3>{unit.kva.toLocaleString()} kVA pad-mount transformer</h3>
                          <p className="result-spec">{unit.primary_kv_options.join(", ")} kV{unit.primary_config ? ` ${unit.primary_config}` : ""} to {unit.secondary_v ? `${unit.secondary_v} V` : "unlisted secondary voltage"}</p>
                          <p>{unit.dealer}{unit.condition ? `, ${formatCondition(unit.condition).toLowerCase()}` : ""}</p>
                          {needsReview && <p className="review-notes">{unit.engineering_flags.join(". ") || "Confirm engineering fit."}</p>}
                        </div>
                        <div className="result-source">
                          <strong>{unit.quantity_available === null ? "Quantity unconfirmed" : `${unit.quantity_available} listed`}</strong>
                          {checked && <span>{checked[0].toUpperCase() + checked.slice(1)}</span>}
                        </div>
                        <div className="result-actions">
                          <button type="button" className="ui-button ui-button--secondary result-request" onClick={() => openInquiryModal(unit, searchedSpec)}>Log inquiry</button>
                          <a className="ui-button ui-button--quiet result-listing" href={unit.source_url} target="_blank" rel="noopener noreferrer">View listing</a>
                          {compareControl(unit, searchedSpec)}
                        </div>
                      </article>
                    );
                  })}
                </div>
                {visibleMatch?.oem_median_weeks != null && (
                  <details className="advanced-fields benchmark">
                    <summary>OEM benchmark</summary>
                    <p>{visibleMatch.oem_median_weeks} weeks median, {visibleMatch.lead_time_sample_count} {visibleMatch.lead_time_sample_count === 1 ? "quote" : "quotes"}</p>
                  </details>
                )}
              </div>
            </section>

          </>
        )}


        {activeTab === "inventory" && (
          <section className="workspace-pane inventory-panel" aria-labelledby="inventory-heading">
            <header className="inventory-header">
              <div className="inventory-title">
                <h1 className="workspace-heading" id="inventory-heading">Transformers</h1>
                <span className="inventory-count" role="status">{filteredInventory.length} listed</span>
              </div>
              <label className="inventory-filter">
                <span>Supplier</span>
                <select className="form-control" value={dealerFilter} onChange={(event) => setDealerFilter(event.target.value)}>
                  <option value="all">All suppliers</option>
                  {dealers.map((dealer) => <option key={dealer} value={dealer}>{dealer}</option>)}
                </select>
              </label>
            </header>
            {filteredInventory.length ? (
              <ul className="inventory-list" aria-label="Transformer listings">
                {filteredInventory.map((unit) => {
                  const spec = getInventorySpec(unit);
                  const supplierDetail = [unit.condition && formatCondition(unit.condition), unit.quantity_available != null && `${unit.quantity_available} listed`].filter(Boolean).join(", ");
                  const showStockId = (repeatedInventoryRows.get(inventoryRowSignature(unit)) ?? 0) > 1;
                  return (
                    <li key={unit._id} className="inventory-row">
                      <div className="inventory-equipment">
                        <button type="button" className="inventory-part" aria-haspopup="dialog" aria-label={`Details for ${unit.kva.toLocaleString()} kVA transformer, stock ${unit.stock_id}`} onClick={() => setInventoryUnit(unit)}>
                          <span className="font-mono">{unit.kva.toLocaleString()} kVA</span>
                        </button>
                        <p className="inventory-voltages">{unit.primary_kv_options.join(", ") || "Unlisted"} kV to {unit.secondary_v ? `${unit.secondary_v} V` : "unlisted secondary"}</p>
                      </div>
                      <div className="inventory-supplier">
                        <span>{unit.dealer}</span>
                        {supplierDetail && <small>{supplierDetail}</small>}
                        {showStockId && <small className="font-mono">{unit.stock_id}</small>}
                      </div>
                      <button type="button" className="ui-button ui-button--secondary inventory-action" disabled={!spec} aria-label={`Find alternatives for ${unit.kva.toLocaleString()} kVA transformer, stock ${unit.stock_id}`} onClick={() => {
                        if (!spec) return;
                        setSelectedBomIdx(null);
                        void applySpecAndMatch(spec, unit._id);
                      }}>
                        Find alternatives
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="inventory-empty">{bootstrapState === "loading" ? "Loading inventory…" : bootstrapState === "failed" ? "Inventory unavailable." : "No inventory for this supplier."}</p>
            )}
          </section>
        )}

        {activeTab === "inquiries" && (
          <InquiryLedger inquiries={savedInquiries} onUpdated={(updated) => {
            setSavedInquiries((previous) => previous.map((item) => item._id === updated._id ? updated : item));
          }} onFindAlternatives={(inquiry) => {
            const spec = inquiry.requested_spec;
            const config = spec.primary_config;
            setSelectedBomIdx(null);
            void applySpecAndMatch({ ...spec, primary_config: config === "delta" || config === "wye" ? config : "any" }, inquiry.unit_id);
          }} />
        )}
      </main>

      {comparison.units.length > 0 && (
        <aside className="comparison-tray" aria-label="Selected transformers">
          <span role="status">{comparison.units.length} of 2 selected</span>
          <button type="button" className="ui-button ui-button--quiet" onClick={() => setComparison({ units: [], baseline: null })}>Clear</button>
          <button type="button" className="ui-button ui-button--primary" disabled={comparison.units.length < 2}
            onClick={() => comparisonDialogRef.current?.showModal()}>Compare</button>
        </aside>
      )}
      <ComparisonPanel units={comparison.units} baseline={comparison.baseline} dialogRef={comparisonDialogRef} onRemove={(id) => {
        const unit = comparison.units.find((candidate) => candidate._id === id);
        if (!unit) return;
        comparisonDialogRef.current?.close();
        toggleComparison(unit, null);
      }} onRequest={(id) => {
        const unit = comparison.units.find((candidate) => candidate._id === id);
        if (!unit) return;
        const spec = comparison.baseline ?? getInventorySpec(unit);
        if (!spec) return;
        comparisonDialogRef.current?.close();
        openInquiryModal(unit, spec);
      }} canRequest={(id) => {
        const unit = comparison.units.find((candidate) => candidate._id === id);
        return Boolean(unit && (comparison.baseline || getInventorySpec(unit)) && unit.quantity_available !== 0);
      }} />
      <dialog ref={inventoryDialogRef} className="inquiry-sheet inventory-detail" aria-labelledby="inventory-detail-heading"
        onClick={(event) => { if (event.target === event.currentTarget) inventoryDialogRef.current?.close(); }}
        onClose={() => setInventoryUnit(null)}>
        {inventoryUnit && (
          <>
            <header className="inquiry-header">
              <div>
                <h2 id="inventory-detail-heading">{inventoryUnit.kva.toLocaleString()} kVA transformer</h2>
                <p>{inventoryUnit.dealer}</p>
              </div>
              <button type="button" autoFocus className="ui-button ui-button--secondary" aria-label="Close part details" onClick={() => inventoryDialogRef.current?.close()}>×</button>
            </header>
            <div className="inventory-detail-body">
              <nav className="inventory-inspector-nav" aria-label="Browse supplier inventory">
                <button type="button" className="ui-button ui-button--quiet" disabled={inventoryIndex <= 0}
                  onClick={() => setInventoryUnit(filteredInventory[inventoryIndex - 1])}>Previous</button>
                <span role="status">{inventoryIndex + 1} of {filteredInventory.length}</span>
                <button type="button" className="ui-button ui-button--quiet" disabled={inventoryIndex < 0 || inventoryIndex >= filteredInventory.length - 1}
                  onClick={() => setInventoryUnit(filteredInventory[inventoryIndex + 1])}>Next</button>
              </nav>
              <dl className="inventory-detail-specs">
                <div><dt>Stock ID</dt><dd className="font-mono">{inventoryUnit.stock_id}</dd></div>
                <div><dt>Primary</dt><dd className="font-mono">{inventoryUnit.primary_kv_options.length ? `${inventoryUnit.primary_kv_options.join(", ")} kV${inventoryUnit.primary_config ? ` ${inventoryUnit.primary_config}` : ""}` : "Unlisted"}</dd></div>
                <div><dt>Secondary</dt><dd className="font-mono">{inventoryUnit.secondary_v ? `${inventoryUnit.secondary_v} V` : "Unlisted"}</dd></div>
                <div><dt>Phase</dt><dd>{inventoryUnit.phase ?? "Unlisted"}</dd></div>
                <div><dt>Condition</dt><dd>{formatCondition(inventoryUnit.condition)}</dd></div>
                {inventoryUnit.manufacturer && <div><dt>Manufacturer</dt><dd>{inventoryUnit.manufacturer}</dd></div>}
                {inventoryUnit.feed_type && <div><dt>Feed type</dt><dd>{inventoryUnit.feed_type}</dd></div>}
                <div><dt>Availability</dt><dd>{inventoryUnit.quantity_available === null ? "Quantity unconfirmed" : `${inventoryUnit.quantity_available} listed`}{formatVerifiedAgo(inventoryUnit.scraped_at) ? `, ${formatVerifiedAgo(inventoryUnit.scraped_at)}` : ""}</dd></div>
              </dl>
              {!getInventorySpec(inventoryUnit) && <p className="inventory-detail-note">Check the supplier listing for the missing electrical specs.</p>}
              <footer className="inquiry-footer">
                <a className="ui-button ui-button--quiet result-listing" href={inventoryUnit.source_url} target="_blank" rel="noopener noreferrer">View supplier listing</a>
                {compareControl(inventoryUnit, null)}
                <button type="button" className="ui-button ui-button--primary" disabled={!getInventorySpec(inventoryUnit)} onClick={() => {
                  const spec = getInventorySpec(inventoryUnit);
                  if (!spec) return;
                  inventoryDialogRef.current?.close();
                  openInquiryModal(inventoryUnit, spec);
                }}>Log inquiry</button>
              </footer>
            </div>
          </>
        )}
      </dialog>

      <dialog ref={inquiryDialogRef} className="inquiry-sheet" aria-labelledby="inquiry-title"
        onClick={(event) => { if (event.target === event.currentTarget) closeInquiry(); }}
        onCancel={(event) => { event.preventDefault(); closeInquiry(); }}
        onClose={(event) => { delete event.currentTarget.dataset.closing; setInquiryUnit(null); }}>
        {inquiryUnit && (
          <>
            <header className="inquiry-header">
              <div>
                <h2 id="inquiry-title">Log a swap inquiry</h2>
                <p>{inquiryUnit.dealer}, stock {inquiryUnit.stock_id}</p>
              </div>
              <button type="button" autoFocus className="ui-button ui-button--secondary" aria-label="Close inquiry" onClick={closeInquiry}>×</button>
            </header>
            <form className="inquiry-form" onSubmit={handleInquirySubmit}>
              <label className="form-field">Work email
                <input className="form-control" type="email" required value={buyerEmail} onChange={(e) => setBuyerEmail(e.target.value)} autoComplete="email" />
              </label>
              <label className="form-field">Company
                <input className="form-control" required value={buyerCompany} onChange={(e) => setBuyerCompany(e.target.value)} autoComplete="organization" />
              </label>
              <label className="form-field">Needed by
                <input className="form-control" type="date" required min={new Date().toLocaleDateString("en-CA")} value={neededByDate} onChange={(e) => setNeededByDate(e.target.value)} />
              </label>
              {inquiryFeedback && <p className={inquiryFeedback.type === "success" ? "feedback feedback--positive result-feedback" : "feedback feedback--error"} role={inquiryFeedback.type === "success" ? "status" : "alert"}>{inquiryFeedback.text}</p>}
              <div className="inquiry-footer">
                {inquiryFeedback?.type === "success" ? (
                  <button type="button" className="ui-button ui-button--secondary" onClick={() => { inquiryDialogRef.current?.close(); setActiveTab("inquiries"); }}>View inquiries</button>
                ) : (
                  <button type="submit" className="ui-button ui-button--primary state-progress" aria-busy={isSubmittingInquiry} disabled={isSubmittingInquiry}>{isSubmittingInquiry ? "Saving inquiry…" : "Save inquiry"}</button>
                )}
              </div>
            </form>
          </>
        )}
      </dialog>

    </div>
  );
}
