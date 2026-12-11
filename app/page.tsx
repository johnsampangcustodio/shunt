"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";

interface StatsResponse {
  inventory_count: number;
  lead_time_count: number;
  inquiry_count: number;
}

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

interface SavedInquiry {
  _id: string;
  dealer: string;
  stock_id: string;
  requested_spec: {
    kva: number;
    primary_kv: number;
    primary_config: string;
    secondary_v: string;
    phase: number;
  };
  buyer_email: string;
  buyer_company: string;
  needed_by_date: string;
  created_at: string;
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

const KVA_OPTIONS = [500, 750, 1000, 1500, 2000, 2500, 3000, 3500, 5000];
const PRIMARY_KV_OPTIONS = [12.47, 13.2, 13.8, 14.4, 34.5];
const SECONDARY_V_OPTIONS = ["480Y/277", "208Y/120", "480", "4160", "4160Y/2400"];

function formatVerifiedAgo(iso?: string): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return null;
  const diffDays = Math.max(0, Math.floor((Date.now() - ts) / (1000 * 60 * 60 * 24)));
  return diffDays === 0 ? "VERIFIED TODAY" : `VERIFIED ${diffDays}D AGO`;
}

export default function ShuntDashboard() {
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [kva, setKva] = useState<number>(2500);
  const [primaryKv, setPrimaryKv] = useState<number>(14.4);
  const [primaryConfig, setPrimaryConfig] = useState<"any" | "delta" | "wye">("any");
  const [secondaryV, setSecondaryV] = useState<string>("480Y/277");
  const [phase, setPhase] = useState<number>(3);

  const [isSearching, setIsSearching] = useState(false);
  const [isParsingPdf, setIsParsingPdf] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pdfStatusNote, setPdfStatusNote] = useState<string | null>(null);

  const [bomItems, setBomItems] = useState<ExtractedBomItem[]>([]);
  const [selectedBomIdx, setSelectedBomIdx] = useState<number | null>(null);

  const [matchResult, setMatchResult] = useState<MatchResponse | null>(null);
  const [allInventory, setAllInventory] = useState<MatchUnit[]>([]);
  const [showAllInventory, setShowAllInventory] = useState(false);
  const [savedInquiries, setSavedInquiries] = useState<SavedInquiry[]>([]);
  const [showInquiries, setShowInquiries] = useState(false);

  // Inquiry Modal state
  const [inquiryUnit, setInquiryUnit] = useState<MatchUnit | null>(null);
  const [buyerEmail, setBuyerEmail] = useState("");
  const [buyerCompany, setBuyerCompany] = useState("");
  const [neededByDate, setNeededByDate] = useState("");
  const [isSubmittingInquiry, setIsSubmittingInquiry] = useState(false);
  const [inquiryFeedback, setInquiryFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const fetchStats = useCallback(async () => {
    try {
      const res = await fetch("/api/stats", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as StatsResponse;
      setStats(data);
    } catch {
      // Ignore stats failure on initial load when DB is not yet configured
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/bootstrap", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            stats?: StatsResponse;
            defaultMatch?: MatchResponse;
            inventory?: MatchUnit[];
            inquiries?: SavedInquiry[];
          } | null
        ) => {
          if (cancelled || !data) return;
          if (data.stats) setStats(data.stats);
          if (data.defaultMatch) setMatchResult(data.defaultMatch);
          if (data.inventory) setAllInventory(data.inventory);
          if (data.inquiries) setSavedInquiries(data.inquiries);
        }
      )
      .catch(() => {
        // Ignore bootstrap failure on initial load when DB is not yet configured
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const runMatch = useCallback(
    async (params?: {
      kva: number;
      primary_kv: number;
      primary_config: "any" | "delta" | "wye";
      secondary_v: string;
      phase: number;
    }) => {
      const payload = params ?? {
        kva,
        primary_kv: primaryKv,
        primary_config: primaryConfig,
        secondary_v: secondaryV,
        phase,
      };

      setIsSearching(true);
      setErrorMsg(null);
      try {
        const res = await fetch("/api/match", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || "Spec match request failed.");
        }
        setMatchResult(data as MatchResponse);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Failed to match units.");
      } finally {
        setIsSearching(false);
      }
    },
    [kva, primaryKv, primaryConfig, secondaryV, phase]
  );

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSelectedBomIdx(null);
    await runMatch();
  };

  const applyBomItemAndSearch = useCallback(
    async (item: ExtractedBomItem, idx: number) => {
      setSelectedBomIdx(idx);
      const nextKva = item.kva ?? kva;
      const nextKv = item.primary_kv ?? primaryKv;
      const nextConfig: "any" | "delta" | "wye" = item.primary_config ?? "any";
      const nextSecondary = item.secondary_v ?? secondaryV;
      const nextPhase = item.phase ?? 3;

      setKva(nextKva);
      setPrimaryKv(nextKv);
      setPrimaryConfig(nextConfig);
      setSecondaryV(nextSecondary);
      setPhase(nextPhase);

      await runMatch({
        kva: nextKva,
        primary_kv: nextKv,
        primary_config: nextConfig,
        secondary_v: nextSecondary,
        phase: nextPhase,
      });
    },
    [kva, primaryKv, secondaryV, runMatch]
  );

  const parseQuoteFile = useCallback(
    async (file: File) => {
      if (file.size === 0 || file.size > 10 * 1024 * 1024) {
        setErrorMsg("PDF file must be between 1 byte and 10 MB.");
        return;
      }

      setIsParsingPdf(true);
      setErrorMsg(null);
      setPdfStatusNote(null);
      setBomItems([]);
      setSelectedBomIdx(null);

      try {
        const formData = new FormData();
        formData.append("file", file);

        const res = await fetch("/api/parse-quote", {
          method: "POST",
          body: formData,
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || "Failed to parse quote PDF.");
        }

        const items = (data.items ?? []) as ExtractedBomItem[];
        setBomItems(items);
        await fetchStats();

        if (data.already_indexed) {
          setPdfStatusNote("PDF PREVIOUSLY INDEXED — DEDUPLICATED AGAINST CROWDSOURCED LEAD-TIME INDEX.");
        } else if (typeof data.quotes_recorded === "number" && data.quotes_recorded > 0) {
          setPdfStatusNote(
            `INDEXED ${data.quotes_recorded} NEW CROWDSOURCED OEM LEAD-TIME ${
              data.quotes_recorded === 1 ? "QUOTE" : "QUOTES"
            }.`
          );
        }

        if (items.length === 0) {
          setErrorMsg("No pad-mount or distribution transformer line items found in PDF.");
        } else {
          await applyBomItemAndSearch(items[0], 0);
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "PDF extraction failed.");
      } finally {
        setIsParsingPdf(false);
        if (fileInputRef.current) {
          fileInputRef.current.value = "";
        }
      }
    },
    [applyBomItemAndSearch, fetchStats]
  );

  const handlePdfUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await parseQuoteFile(file);
  };

  const openInquiryModal = (unit: MatchUnit) => {
    setInquiryUnit(unit);
    setInquiryFeedback(null);
  };

  useEffect(() => {
    if (!inquiryUnit) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setInquiryUnit(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [inquiryUnit]);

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
          requested_spec: {
            kva,
            primary_kv: primaryKv,
            primary_config: primaryConfig,
            secondary_v: secondaryV,
            phase,
          },
          buyer_email: buyerEmail,
          buyer_company: buyerCompany,
          needed_by_date: neededByDate,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to submit inquiry.");
      }

      setInquiryFeedback({
        type: "success",
        text: `SWAP REQUEST RECORDED // REF ${data.inquiry_id}.`,
      });
      if (data.inquiry) {
        setSavedInquiries((prev) => [data.inquiry as SavedInquiry, ...prev]);
      }
      await fetchStats();
      setBuyerEmail("");
      setBuyerCompany("");
      setNeededByDate("");
    } catch (err) {
      setInquiryFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Inquiry submission failed.",
      });
    } finally {
      setIsSubmittingInquiry(false);
    }
  };

  const kvaSelectOptions = KVA_OPTIONS.includes(kva)
    ? KVA_OPTIONS
    : [...KVA_OPTIONS, kva].sort((a, b) => a - b);

  const kvSelectOptions = PRIMARY_KV_OPTIONS.includes(primaryKv)
    ? PRIMARY_KV_OPTIONS
    : [...PRIMARY_KV_OPTIONS, primaryKv].sort((a, b) => a - b);

  const secondarySelectOptions = SECONDARY_V_OPTIONS.includes(secondaryV)
    ? SECONDARY_V_OPTIONS
    : [...SECONDARY_V_OPTIONS, secondaryV];

  return (
    <div className="min-h-screen bg-[#F4F5F7] text-[#0D0F12]">
      {/* TOP HEADER */}
      <header className="bg-[#FFFFFF] border-b-[3px] border-[#0D0F12]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="inline-block w-3 h-3 bg-[#0038FF]" aria-hidden="true" />
            <h1 className="text-lg sm:text-xl font-bold tracking-tight uppercase">
              SHUNT <span className="text-[#0038FF]">{"//"}</span> POWER GEAR SWAP INDEX
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs uppercase tracking-wider">
            <div className="border border-[#0D0F12] bg-[#F4F5F7] px-3 py-1.5">
              INDEXED UNITS:{" "}
              <span className="font-mono font-bold">
                {stats ? stats.inventory_count : "--"}
              </span>
            </div>
            <div className="border border-[#0D0F12] bg-[#F4F5F7] px-3 py-1.5">
              LEAD-TIME QUOTES:{" "}
              <span className="font-mono font-bold">
                {stats ? stats.lead_time_count : "--"}
              </span>
            </div>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* INPUT PANEL */}
        <section className="bg-[#FFFFFF] border border-[#0D0F12] p-5">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-4 mb-4 border-b border-[#0D0F12]">
            <div>
              <h2 className="text-xs font-bold uppercase tracking-widest text-[#0D0F12]">
                THREE-PHASE PAD-MOUNT TRANSFORMER SPEC INPUT
              </h2>
              <p className="text-xs text-[#4A5058] mt-0.5">
                Benchmark OEM factory wait times against verified U.S. ready-to-ship surplus inventory (500 kVA – 5 MVA).
              </p>
            </div>
            <span className="font-mono text-xs uppercase border border-[#0D0F12] px-2 py-0.5 bg-[#F4F5F7] self-start sm:self-auto">
              LIVE DEALER STOCK
            </span>
          </div>

          <form onSubmit={handleFormSubmit} className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
              <label className="block">
                <span className="block text-[11px] font-bold uppercase tracking-wider mb-1">
                  Rating (kVA)
                </span>
                <select
                  value={kva}
                  onChange={(e) => setKva(Number(e.target.value))}
                  className="w-full h-10 px-3 bg-[#FFFFFF] border border-[#0D0F12] font-mono text-sm focus:outline-none focus:ring-2 focus:ring-[#0038FF]"
                >
                  {kvaSelectOptions.map((val) => (
                    <option key={val} value={val}>
                      {val} kVA
                    </option>
                  ))}
                </select>
              </label>

              <label className="block">
                <span className="block text-[11px] font-bold uppercase tracking-wider mb-1">
                  Primary (kV)
                </span>
                <select
                  value={primaryKv}
                  onChange={(e) => setPrimaryKv(Number(e.target.value))}
                  className="w-full h-10 px-3 bg-[#FFFFFF] border border-[#0D0F12] font-mono text-sm focus:outline-none focus:ring-2 focus:ring-[#0038FF]"
                >
                  {kvSelectOptions.map((val) => (
                    <option key={val} value={val}>
                      {val} kV
                    </option>
                  ))}
                </select>
              </label>

              <label className="block">
                <span className="block text-[11px] font-bold uppercase tracking-wider mb-1">
                  Primary Config
                </span>
                <select
                  value={primaryConfig}
                  onChange={(e) =>
                    setPrimaryConfig(e.target.value as "any" | "delta" | "wye")
                  }
                  className="w-full h-10 px-3 bg-[#FFFFFF] border border-[#0D0F12] text-sm uppercase focus:outline-none focus:ring-2 focus:ring-[#0038FF]"
                >
                  <option value="any">Any</option>
                  <option value="delta">Delta</option>
                  <option value="wye">Wye</option>
                </select>
              </label>

              <label className="block">
                <span className="block text-[11px] font-bold uppercase tracking-wider mb-1">
                  Secondary (V)
                </span>
                <select
                  value={secondaryV}
                  onChange={(e) => setSecondaryV(e.target.value)}
                  className="w-full h-10 px-3 bg-[#FFFFFF] border border-[#0D0F12] font-mono text-sm focus:outline-none focus:ring-2 focus:ring-[#0038FF]"
                >
                  {secondarySelectOptions.map((val) => (
                    <option key={val} value={val}>
                      {val}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block">
                <span className="block text-[11px] font-bold uppercase tracking-wider mb-1">
                  Phase
                </span>
                <select
                  value={phase}
                  onChange={(e) => setPhase(Number(e.target.value))}
                  className="w-full h-10 px-3 bg-[#FFFFFF] border border-[#0D0F12] font-mono text-sm focus:outline-none focus:ring-2 focus:ring-[#0038FF]"
                >
                  <option value={3}>3-Phase</option>
                  <option value={1}>1-Phase</option>
                </select>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="submit"
                disabled={isSearching}
                className="chamfer-btn bg-[#0038FF] hover:bg-[#0029C7] disabled:opacity-60 text-[#FFFFFF] font-bold text-xs uppercase tracking-widest px-6 h-11 cursor-pointer transition-colors"
              >
                {isSearching ? "SCANNING INVENTORY..." : "FIND SWAPS"}
              </button>

              <input
                ref={fileInputRef}
                type="file"
                accept="application/pdf,.pdf"
                onChange={handlePdfUpload}
                className="hidden"
              />

              <button
                type="button"
                disabled={isParsingPdf}
                onClick={() => fileInputRef.current?.click()}
                className="bg-[#FFFFFF] hover:bg-[#F4F5F7] disabled:opacity-60 text-[#0D0F12] border border-[#0D0F12] font-bold text-xs uppercase tracking-widest px-5 h-11 cursor-pointer transition-colors"
              >
                {isParsingPdf ? "PARSING PDF..." : "UPLOAD QUOTE / BOM PDF"}
              </button>

              {allInventory.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowAllInventory((prev) => !prev)}
                  className={`font-mono text-xs font-bold uppercase tracking-wider px-4 h-11 border border-[#0D0F12] cursor-pointer transition-colors ${
                    showAllInventory
                      ? "bg-[#0D0F12] text-[#FFFFFF]"
                      : "bg-[#FFFFFF] hover:bg-[#F4F5F7] text-[#0D0F12]"
                  }`}
                >
                  {showAllInventory
                    ? `HIDE FULL INDEX (${allInventory.length})`
                    : `BROWSE ALL IN-STOCK (${allInventory.length})`}
                </button>
              )}

              <button
                type="button"
                onClick={() => setShowInquiries((prev) => !prev)}
                className={`font-mono text-xs font-bold uppercase tracking-wider px-4 h-11 border border-[#0D0F12] cursor-pointer transition-colors ${
                  showInquiries
                    ? "bg-[#0D0F12] text-[#FFFFFF]"
                    : "bg-[#FFFFFF] hover:bg-[#F4F5F7] text-[#0D0F12]"
                }`}
              >
                {showInquiries
                  ? `HIDE INQUIRIES (${savedInquiries.length})`
                  : `SAVED INQUIRIES (${savedInquiries.length})`}
              </button>
            </div>
          </form>

          {pdfStatusNote && (
            <div className="mt-4 border border-[#0D0F12] bg-[#D4FF00] text-[#0D0F12] px-4 py-2 font-mono text-xs font-bold uppercase tracking-wide">
              TELEMETRY // {pdfStatusNote}
            </div>
          )}

          {/* MULTI-ITEM PDF LINE SELECTOR BAR */}
          {bomItems.length > 0 && (
            <div className="mt-5 pt-4 border-t-[3px] border-[#0D0F12]">
              <div className="text-[11px] font-bold uppercase tracking-widest mb-2">
                EXTRACTED BOM TRANSFORMERS ({bomItems.length}) — CLICK TO MATCH:
              </div>
              <div className="flex flex-wrap gap-2">
                {bomItems.map((item, idx) => {
                  const isSelected = selectedBomIdx === idx;
                  return (
                    <button
                      key={`${item.label}-${idx}`}
                      type="button"
                      onClick={() => applyBomItemAndSearch(item, idx)}
                      className={`text-left px-3 py-2 border border-[#0D0F12] text-xs cursor-pointer transition-colors ${
                        isSelected
                          ? "bg-[#0D0F12] text-[#FFFFFF]"
                          : "bg-[#F4F5F7] text-[#0D0F12] hover:bg-[#E6E8EC]"
                      }`}
                    >
                      <div className="font-bold">{item.label}</div>
                      <div className="font-mono text-[11px] opacity-85 mt-0.5">
                        {item.kva ?? "?"} kVA | {item.primary_kv ?? "?"} kV{" "}
                        {item.primary_config ? `(${item.primary_config.toUpperCase()})` : ""} →{" "}
                        {item.secondary_v ?? "?"}
                        {item.quoted_lead_time_weeks
                          ? ` | QUOTED: ${item.quoted_lead_time_weeks} WKS`
                          : ""}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="mt-4 border border-[#E5281B] bg-[#FFF5F5] text-[#E5281B] px-4 py-3 text-xs font-bold uppercase tracking-wide">
              ERROR // {errorMsg}
            </div>
          )}
        </section>

        {/* BUSBAR DIVIDER */}
        {matchResult && <div className="border-t-[3px] border-[#0D0F12]" />}

        {/* DELAY TELEMETRY BAR */}
        {matchResult && (
          <section className="bg-[#FFFFFF] border border-[#0D0F12] px-5 py-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
            <div className="font-mono text-sm sm:text-base font-bold uppercase text-[#E5281B]">
              {matchResult.oem_median_weeks !== null
                ? `OEM BACKLOG BENCHMARK: ${matchResult.oem_median_weeks} WEEKS (N=${matchResult.lead_time_sample_count} QUOTES)`
                : "NO OEM LEAD-TIME BENCHMARK DATA FOR THIS TIER"}
            </div>
            <div className="font-mono text-sm sm:text-base font-bold uppercase text-[#0D0F12]">
              MATCHED IN-STOCK SWAPS: {matchResult.matches.length}{" "}
              {matchResult.matches.length === 1 ? "UNIT" : "UNITS"}
            </div>
          </section>
        )}

        {/* RESULTS TABLE */}
        {matchResult && (
          <section className="bg-[#FFFFFF] border border-[#0D0F12] overflow-x-auto">
            {matchResult.matches.length === 0 ? (
              <div className="p-8 text-center">
                <p className="font-mono text-sm font-bold uppercase">
                  0 IN-STOCK UNITS MATCHED WITHIN 1.0x–1.5x kVA & ±0.1 kV TOLERANCE.
                </p>
                <p className="text-xs text-[#4A5058] mt-1">
                  Try relaxing Primary Config to &ldquo;Any&rdquo; or adjusting Primary kV / Secondary V.
                </p>
                {allInventory.length > 0 && !showAllInventory && (
                  <button
                    type="button"
                    onClick={() => setShowAllInventory(true)}
                    className="mt-4 bg-[#0D0F12] text-[#FFFFFF] font-mono text-xs font-bold uppercase tracking-wider px-4 py-2.5 cursor-pointer"
                  >
                    BROWSE ALL {allInventory.length} VERIFIED IN-STOCK UNITS
                  </button>
                )}
              </div>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b-[3px] border-[#0D0F12] bg-[#F4F5F7] text-[11px] font-bold uppercase tracking-wider">
                    <th className="py-3 px-4 border-r border-[#0D0F12]">Match</th>
                    <th className="py-3 px-4 border-r border-[#0D0F12]">Rating &amp; Voltages</th>
                    <th className="py-3 px-4 border-r border-[#0D0F12]">Engineering Flags</th>
                    <th className="py-3 px-4 border-r border-[#0D0F12]">Condition &amp; Feed</th>
                    <th className="py-3 px-4 border-r border-[#0D0F12]">Dealer</th>
                    <th className="py-3 px-4 border-r border-[#0D0F12]">Availability</th>
                    <th className="py-3 px-4">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#0D0F12] text-sm">
                  {matchResult.matches.map((unit) => (
                    <tr key={unit._id} className="hover:bg-[#F9FAFB] align-top">
                      {/* MATCH BADGE */}
                      <td className="py-3.5 px-4 border-r border-[#0D0F12] whitespace-nowrap">
                        {unit.match_type === "EXACT" ? (
                          <span className="inline-block bg-[#D4FF00] text-[#0D0F12] border border-[#0D0F12] font-mono text-xs font-bold px-2.5 py-1 uppercase">
                            EXACT SWAP
                          </span>
                        ) : (
                          <span className="inline-block bg-[#FFF3CD] text-[#0D0F12] border border-[#0D0F12] font-mono text-xs font-bold px-2.5 py-1 uppercase">
                            OVERSIZE SWAP
                          </span>
                        )}
                      </td>

                      {/* RATING & VOLTAGES */}
                      <td className="py-3.5 px-4 border-r border-[#0D0F12] font-mono">
                        <div className="font-bold text-sm">{unit.kva} kVA</div>
                        <div className="text-xs mt-0.5">
                          PRI: {unit.primary_kv_options.join(" / ")} kV{" "}
                          {unit.primary_config
                            ? `(${unit.primary_config.toUpperCase()})`
                            : "(CONFIG N/A)"}
                        </div>
                        <div className="text-xs text-[#4A5058]">
                          SEC: {unit.secondary_v ?? "N/A"} | {unit.phase ?? 3}-PH
                        </div>
                      </td>

                      {/* ENGINEERING FLAGS */}
                      <td className="py-3.5 px-4 border-r border-[#0D0F12]">
                        {unit.engineering_flags.length === 0 ? (
                          <span className="font-mono text-xs text-[#4A5058] uppercase">
                            NONE // DROP-IN
                          </span>
                        ) : (
                          <div className="flex flex-col gap-1.5">
                            {unit.engineering_flags.map((flag) => (
                              <span
                                key={flag}
                                className="inline-block border border-[#E5281B] bg-[#FFF5F5] text-[#E5281B] text-[11px] font-bold px-2 py-0.5 uppercase"
                              >
                                {flag}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>

                      {/* CONDITION & FEED */}
                      <td className="py-3.5 px-4 border-r border-[#0D0F12] text-xs uppercase">
                        <div className="font-bold">
                          {unit.condition ? unit.condition.replace("_", " ") : "SURPLUS"}
                        </div>
                        <div className="text-[#4A5058] mt-0.5">
                          FEED: {unit.feed_type ?? "N/A"} | FLUID: {unit.fluid ?? "N/A"}
                        </div>
                        {unit.manufacturer && (
                          <div className="text-[#4A5058]">OEM: {unit.manufacturer}</div>
                        )}
                      </td>

                      {/* DEALER */}
                      <td className="py-3.5 px-4 border-r border-[#0D0F12]">
                        <div className="font-bold text-xs uppercase">{unit.dealer}</div>
                        <div className="font-mono text-xs text-[#4A5058] mt-0.5">
                          STOCK: {unit.stock_id}
                        </div>
                        {unit.quantity_available !== null && (
                          <div className="font-mono text-[11px] text-[#4A5058]">
                            QTY: {unit.quantity_available}
                          </div>
                        )}
                        {formatVerifiedAgo(unit.scraped_at) && (
                          <div className="font-mono text-[10px] text-[#0038FF] font-bold mt-0.5">
                            {formatVerifiedAgo(unit.scraped_at)}
                          </div>
                        )}
                      </td>

                      {/* AVAILABILITY */}
                      <td className="py-3.5 px-4 border-r border-[#0D0F12] whitespace-nowrap font-mono">
                        <div className="font-bold text-sm text-[#0038FF]">
                          IN STOCK // READY TO QUOTE
                        </div>
                        {matchResult.oem_median_weeks !== null && (
                          <div className="text-[11px] text-[#E5281B]">
                            VS. ~{matchResult.oem_median_weeks} WK OEM WAIT
                          </div>
                        )}
                      </td>

                      {/* ACTION */}
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="flex flex-col gap-2">
                          <button
                            type="button"
                            onClick={() => openInquiryModal(unit)}
                            className="chamfer-btn bg-[#0038FF] hover:bg-[#0029C7] text-[#FFFFFF] text-[11px] font-bold uppercase tracking-wider px-3.5 py-2 cursor-pointer"
                          >
                            REQUEST SWAP
                          </button>
                          <a
                            href={unit.source_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-center border border-[#0D0F12] bg-[#FFFFFF] hover:bg-[#F4F5F7] text-[#0D0F12] text-[11px] font-bold uppercase tracking-wider px-3.5 py-1.5"
                          >
                            VIEW LISTING
                          </a>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        )}

        {/* FULL VERIFIED IN-STOCK INVENTORY INDEX */}
        {showAllInventory && allInventory.length > 0 && (
          <section className="bg-[#FFFFFF] border border-[#0D0F12] overflow-x-auto">
            <div className="px-5 py-3 bg-[#F4F5F7] border-b-[3px] border-[#0D0F12] flex items-center justify-between">
              <h2 className="font-mono text-xs font-bold uppercase tracking-wider">
                ALL VERIFIED IN-STOCK UNITS ({allInventory.length}) // CLICK SPEC TO RUN MATCH
              </h2>
              <button
                type="button"
                onClick={() => setShowAllInventory(false)}
                className="border border-[#0D0F12] bg-[#FFFFFF] px-2.5 py-1 font-mono text-[11px] font-bold uppercase cursor-pointer"
              >
                CLOSE
              </button>
            </div>
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#0D0F12] bg-[#F4F5F7] text-[11px] font-bold uppercase tracking-wider">
                  <th className="py-2.5 px-4 border-r border-[#0D0F12]">Rating</th>
                  <th className="py-2.5 px-4 border-r border-[#0D0F12]">Primary kV &amp; Config</th>
                  <th className="py-2.5 px-4 border-r border-[#0D0F12]">Secondary V</th>
                  <th className="py-2.5 px-4 border-r border-[#0D0F12]">Condition / OEM</th>
                  <th className="py-2.5 px-4 border-r border-[#0D0F12]">Dealer &amp; Stock ID</th>
                  <th className="py-2.5 px-4">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#0D0F12] text-xs">
                {allInventory.map((unit) => (
                  <tr key={unit._id} className="hover:bg-[#F9FAFB]">
                    <td className="py-3 px-4 border-r border-[#0D0F12] font-mono font-bold">
                      {unit.kva} kVA
                    </td>
                    <td className="py-3 px-4 border-r border-[#0D0F12] font-mono">
                      {unit.primary_kv_options.join(" / ")} kV{" "}
                      {unit.primary_config ? `(${unit.primary_config.toUpperCase()})` : "(N/A)"}
                    </td>
                    <td className="py-3 px-4 border-r border-[#0D0F12] font-mono">
                      {unit.secondary_v ?? "N/A"}
                    </td>
                    <td className="py-3 px-4 border-r border-[#0D0F12] uppercase">
                      {unit.condition ? unit.condition.replace("_", " ") : "SURPLUS"}
                      {unit.manufacturer ? ` · ${unit.manufacturer}` : ""}
                    </td>
                    <td className="py-3 px-4 border-r border-[#0D0F12]">
                      <div className="font-bold uppercase">{unit.dealer}</div>
                      <div className="font-mono text-[#4A5058]">{unit.stock_id}</div>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={async () => {
                            const nextKv = unit.primary_kv_options[0] ?? primaryKv;
                            const nextCfg: "any" | "delta" | "wye" =
                              unit.primary_config ?? "any";
                            const nextSec = unit.secondary_v ?? secondaryV;
                            const nextPhase = unit.phase ?? 3;
                            setKva(unit.kva);
                            setPrimaryKv(nextKv);
                            setPrimaryConfig(nextCfg);
                            setSecondaryV(nextSec);
                            setPhase(nextPhase);
                            setSelectedBomIdx(null);
                            setShowAllInventory(false);
                            await runMatch({
                              kva: unit.kva,
                              primary_kv: nextKv,
                              primary_config: nextCfg,
                              secondary_v: nextSec,
                              phase: nextPhase,
                            });
                            window.scrollTo({ top: 0, behavior: "smooth" });
                          }}
                          className="bg-[#0038FF] hover:bg-[#0029C7] text-[#FFFFFF] font-mono text-[11px] font-bold uppercase px-2.5 py-1.5 cursor-pointer"
                        >
                          MATCH SPEC
                        </button>
                        <button
                          type="button"
                          onClick={() => openInquiryModal(unit)}
                          className="border border-[#0D0F12] bg-[#FFFFFF] hover:bg-[#F4F5F7] font-mono text-[11px] font-bold uppercase px-2.5 py-1.5 cursor-pointer"
                        >
                          INQUIRE
                        </button>
                        <a
                          href={unit.source_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="border border-[#0D0F12] bg-[#F4F5F7] hover:bg-[#E6E8EC] font-mono text-[11px] font-bold uppercase px-2.5 py-1.5"
                        >
                          LISTING
                        </a>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        {/* SAVED SWAP INQUIRIES LEDGER */}
        {showInquiries && (
          <section className="bg-[#FFFFFF] border border-[#0D0F12] overflow-x-auto">
            <div className="px-5 py-3 bg-[#F4F5F7] border-b-[3px] border-[#0D0F12] flex items-center justify-between">
              <h2 className="font-mono text-xs font-bold uppercase tracking-wider">
                SAVED SWAP INQUIRIES ({savedInquiries.length})
              </h2>
              <button
                type="button"
                onClick={() => setShowInquiries(false)}
                className="border border-[#0D0F12] bg-[#FFFFFF] px-2.5 py-1 font-mono text-[11px] font-bold uppercase cursor-pointer"
              >
                CLOSE
              </button>
            </div>
            {savedInquiries.length === 0 ? (
              <div className="p-6 text-center font-mono text-xs text-[#4A5058] uppercase">
                NO SWAP INQUIRIES RECORDED YET. CLICK &ldquo;REQUEST SWAP&rdquo; ON ANY UNIT TO LOG ONE.
              </div>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#0D0F12] bg-[#F4F5F7] text-[11px] font-bold uppercase tracking-wider">
                    <th className="py-2.5 px-4 border-r border-[#0D0F12]">Logged At</th>
                    <th className="py-2.5 px-4 border-r border-[#0D0F12]">Matched Unit</th>
                    <th className="py-2.5 px-4 border-r border-[#0D0F12]">Requested Spec</th>
                    <th className="py-2.5 px-4 border-r border-[#0D0F12]">Buyer</th>
                    <th className="py-2.5 px-4">Needed By</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#0D0F12] text-xs">
                  {savedInquiries.map((inq) => (
                    <tr key={inq._id} className="hover:bg-[#F9FAFB]">
                      <td className="py-3 px-4 border-r border-[#0D0F12] font-mono">
                        {inq.created_at.slice(0, 19).replace("T", " ")} UTC
                      </td>
                      <td className="py-3 px-4 border-r border-[#0D0F12]">
                        <div className="font-bold uppercase">{inq.dealer}</div>
                        <div className="font-mono text-[#4A5058]">{inq.stock_id}</div>
                      </td>
                      <td className="py-3 px-4 border-r border-[#0D0F12] font-mono">
                        {inq.requested_spec.kva} kVA | {inq.requested_spec.primary_kv} kV (
                        {inq.requested_spec.primary_config.toUpperCase()}) →{" "}
                        {inq.requested_spec.secondary_v} | {inq.requested_spec.phase}-PH
                      </td>
                      <td className="py-3 px-4 border-r border-[#0D0F12]">
                        <div className="font-bold">{inq.buyer_company}</div>
                        <div className="font-mono text-[#4A5058]">{inq.buyer_email}</div>
                      </td>
                      <td className="py-3 px-4 font-mono font-bold">
                        {inq.needed_by_date}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        )}
      </main>

      {/* REQUEST SWAP MODAL */}
      {inquiryUnit && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setInquiryUnit(null);
          }}
          className="fixed inset-0 z-50 bg-[#0D0F12]/60 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg bg-[#FFFFFF] border-[2px] border-[#0D0F12] p-6">
            <div className="flex items-start justify-between gap-4 pb-3 mb-4 border-b-[3px] border-[#0D0F12]">
              <div>
                <h3 className="text-sm font-bold uppercase tracking-wider">
                  REQUEST BROKERED SWAP
                </h3>
                <p className="font-mono text-xs text-[#4A5058] mt-1">
                  {inquiryUnit.dealer} {"//"} STOCK {inquiryUnit.stock_id} ({inquiryUnit.kva} kVA)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInquiryUnit(null)}
                className="border border-[#0D0F12] px-2.5 py-1 text-xs font-mono font-bold hover:bg-[#F4F5F7] cursor-pointer"
              >
                ESC
              </button>
            </div>

            <form onSubmit={handleInquirySubmit} className="space-y-3">
              <label className="block">
                <span className="block text-[11px] font-bold uppercase tracking-wider mb-1">
                  Estimator / Buyer Email
                </span>
                <input
                  type="email"
                  required
                  value={buyerEmail}
                  onChange={(e) => setBuyerEmail(e.target.value)}
                  placeholder="estimator@contractor.com"
                  className="w-full h-10 px-3 border border-[#0D0F12] font-mono text-sm focus:outline-none focus:ring-2 focus:ring-[#0038FF]"
                />
              </label>

              <label className="block">
                <span className="block text-[11px] font-bold uppercase tracking-wider mb-1">
                  Company
                </span>
                <input
                  type="text"
                  required
                  value={buyerCompany}
                  onChange={(e) => setBuyerCompany(e.target.value)}
                  placeholder="Acme Electrical"
                  className="w-full h-10 px-3 border border-[#0D0F12] text-sm focus:outline-none focus:ring-2 focus:ring-[#0038FF]"
                />
              </label>

              <label className="block">
                <span className="block text-[11px] font-bold uppercase tracking-wider mb-1">
                  Needed-By Date
                </span>
                <input
                  type="date"
                  required
                  min={new Date().toLocaleDateString("en-CA")}
                  value={neededByDate}
                  onChange={(e) => setNeededByDate(e.target.value)}
                  className="w-full h-10 px-3 border border-[#0D0F12] font-mono text-sm focus:outline-none focus:ring-2 focus:ring-[#0038FF]"
                />
              </label>

              {inquiryFeedback && (
                <div
                  className={`px-3 py-2 border text-xs font-mono font-bold ${
                    inquiryFeedback.type === "success"
                      ? "border-[#0D0F12] bg-[#D4FF00] text-[#0D0F12]"
                      : "border-[#E5281B] bg-[#FFF5F5] text-[#E5281B]"
                  }`}
                >
                  {inquiryFeedback.text}
                </div>
              )}

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setInquiryUnit(null)}
                  className="border border-[#0D0F12] px-4 h-10 text-xs font-bold uppercase tracking-wider hover:bg-[#F4F5F7] cursor-pointer"
                >
                  CLOSE
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingInquiry}
                  className="chamfer-btn bg-[#0038FF] hover:bg-[#0029C7] disabled:opacity-60 text-[#FFFFFF] px-5 h-10 text-xs font-bold uppercase tracking-widest cursor-pointer"
                >
                  {isSubmittingInquiry ? "SENDING..." : "SUBMIT SWAP REQUEST"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
