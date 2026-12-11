"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { KeywayLockup, KeywayMark } from "@/components/KeywayLogo";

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

type ActiveTab = "search" | "inventory" | "inquiries";

const KVA_OPTIONS = [500, 750, 1000, 1500, 2000, 2500, 3000, 3500, 5000];
const PRIMARY_KV_OPTIONS = [12.47, 13.2, 13.8, 14.4, 34.5];
const SECONDARY_V_OPTIONS = ["480Y/277", "208Y/120", "480", "4160", "4160Y/2400"];

function formatVerifiedAgo(iso?: string): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return null;
  const days = Math.max(0, Math.floor((Date.now() - ts) / 86_400_000));
  return days === 0 ? "Verified today" : `${days}d ago`;
}

function formatCondition(cond: string | null): string {
  if (!cond) return "Surplus";
  if (cond === "new_surplus") return "New surplus";
  if (cond === "remanufactured") return "Remanufactured";
  return cond.charAt(0).toUpperCase() + cond.slice(1);
}

export default function ShuntDashboard() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("search");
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
  const [dealerFilter, setDealerFilter] = useState<string>("all");
  const [savedInquiries, setSavedInquiries] = useState<SavedInquiry[]>([]);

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
      if (res.ok) setStats((await res.json()) as StatsResponse);
    } catch {
      // Ignore transient stats refresh errors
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
      .catch(() => {});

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
        if (!res.ok) throw new Error(data.error || "Match request failed.");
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

  const applySpecAndMatch = useCallback(
    async (spec: {
      kva: number;
      primary_kv: number;
      primary_config: "any" | "delta" | "wye";
      secondary_v: string;
      phase: number;
    }) => {
      setKva(spec.kva);
      setPrimaryKv(spec.primary_kv);
      setPrimaryConfig(spec.primary_config);
      setSecondaryV(spec.secondary_v);
      setPhase(spec.phase);
      setActiveTab("search");
      await runMatch(spec);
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
      setPdfStatusNote(null);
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
        await fetchStats();

        if (data.already_indexed) {
          setPdfStatusNote("Quote already indexed.");
        } else if (typeof data.quotes_recorded === "number" && data.quotes_recorded > 0) {
          setPdfStatusNote(`Logged ${data.quotes_recorded} OEM lead-time benchmark(s).`);
        }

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
    [applyBomItemAndSearch, fetchStats]
  );

  const handlePdfUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) await parseQuoteFile(file);
  };

  const openInquiryModal = (unit: MatchUnit) => {
    setInquiryUnit(unit);
    setInquiryFeedback(null);
  };

  useEffect(() => {
    if (!inquiryUnit) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setInquiryUnit(null);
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
      if (!res.ok) throw new Error(data.error || "Failed to submit inquiry.");

      setInquiryFeedback({
        type: "success",
        text: `Logged · Ref ${data.inquiry_id}`,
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
        text: err instanceof Error ? err.message : "Submission failed.",
      });
    } finally {
      setIsSubmittingInquiry(false);
    }
  };

  const stockedQuickSpecs = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{
      label: string;
      kva: number;
      primary_kv: number;
      primary_config: "any" | "delta" | "wye";
      secondary_v: string;
      phase: number;
    }> = [];

    for (const u of allInventory) {
      if (!u.secondary_v || u.primary_kv_options.length === 0) continue;
      const pkv = u.primary_kv_options[0];
      const cfg = u.primary_config ?? "any";
      const key = `${u.kva}-${pkv}-${cfg}-${u.secondary_v}`;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({
        label: `${u.kva.toLocaleString()} kVA · ${pkv} kV → ${u.secondary_v}`,
        kva: u.kva,
        primary_kv: pkv,
        primary_config: cfg,
        secondary_v: u.secondary_v,
        phase: u.phase ?? 3,
      });
      if (list.length >= 4) break;
    }
    return list;
  }, [allInventory]);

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
    <div className="min-h-screen bg-[#F6F5F0] text-[#342431]">
      {/* SLIM HEADER */}
      <header className="border-b border-[#E4E1DA] bg-[#FBFAF6]">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-2.5 sm:py-0 sm:h-14 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-3">
            <div className="bg-[#342431] px-2.5 py-1.5 rounded-lg inline-flex items-center">
              <KeywayLockup variant="on-dark" />
            </div>
            <span className="hidden md:inline-block font-mono text-[11px] text-[#7E747B]">
              {stats ? `${stats.inventory_count} in stock · ${stats.lead_time_count} quotes` : ""}
            </span>
          </div>

          <nav aria-label="Primary" className="inline-flex items-center gap-1 bg-[#F6F5F0] p-1 rounded-xl border border-[#E4E1DA]">
            <button
              type="button"
              onClick={() => setActiveTab("search")}
              className={`px-2.5 sm:px-3 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                activeTab === "search"
                  ? "bg-[#342431] text-[#DDE9A2]"
                  : "text-[#6E636B] hover:text-[#342431]"
              }`}
            >
              Search
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("inventory")}
              className={`px-2.5 sm:px-3 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                activeTab === "inventory"
                  ? "bg-[#342431] text-[#DDE9A2]"
                  : "text-[#6E636B] hover:text-[#342431]"
              }`}
            >
              Inventory <span className="font-mono opacity-80">({allInventory.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("inquiries")}
              className={`px-2.5 sm:px-3 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                activeTab === "inquiries"
                  ? "bg-[#342431] text-[#DDE9A2]"
                  : "text-[#6E636B] hover:text-[#342431]"
              }`}
            >
              Inquiries <span className="font-mono opacity-80">({savedInquiries.length})</span>
            </button>
          </nav>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 sm:px-6 py-6 space-y-5">
        {/* TAB 1: SEARCH & COMPARE */}
        {activeTab === "search" && (
          <>
            {/* TITLE + PDF UPLOAD LINE */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.025em] text-[#342431]">
                Find the part that fits.
              </h1>

              <div>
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
                  className="bg-[#FFFFFF] hover:bg-[#FBFAF6] disabled:opacity-60 text-[#342431] border border-[#D4CFC5] hover:border-[#342431] rounded-xl text-xs font-medium px-3.5 h-9 cursor-pointer transition-colors inline-flex items-center gap-2"
                >
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M8 10V2.5M8 2.5L5 5.5M8 2.5L11 5.5M2.5 10.5V12.5C2.5 13.05 2.95 13.5 3.5 13.5H12.5C13.05 13.5 13.5 13.05 13.5 12.5V10.5"
                      stroke="currentColor"
                      strokeWidth="1.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  {isParsingPdf ? "Parsing PDF..." : "Upload Quote PDF"}
                </button>
              </div>
            </div>

            {/* UNIFIED HORIZONTAL QUERY BAR */}
            <section className="bg-[#FFFFFF] border border-[#E4E1DA] rounded-2xl p-4 space-y-3">
              <form onSubmit={handleFormSubmit}>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 items-end">
                  <label className="block">
                    <span className="block font-mono text-[10px] tracking-[0.1em] uppercase text-[#7E747B] mb-1">
                      kVA
                    </span>
                    <select
                      aria-label="kVA"
                      value={kva}
                      onChange={(e) => setKva(Number(e.target.value))}
                      className="w-full h-10 px-3 bg-[#FBFAF6] border border-[#D4CFC5] rounded-xl font-mono text-sm text-[#342431] focus:outline-none focus:border-[#342431]"
                    >
                      {kvaSelectOptions.map((val) => (
                        <option key={val} value={val}>
                          {val.toLocaleString()}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block">
                    <span className="block font-mono text-[10px] tracking-[0.1em] uppercase text-[#7E747B] mb-1">
                      Primary kV
                    </span>
                    <select
                      aria-label="Primary kV"
                      value={primaryKv}
                      onChange={(e) => setPrimaryKv(Number(e.target.value))}
                      className="w-full h-10 px-3 bg-[#FBFAF6] border border-[#D4CFC5] rounded-xl font-mono text-sm text-[#342431] focus:outline-none focus:border-[#342431]"
                    >
                      {kvSelectOptions.map((val) => (
                        <option key={val} value={val}>
                          {val}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block">
                    <span className="block font-mono text-[10px] tracking-[0.1em] uppercase text-[#7E747B] mb-1">
                      Config
                    </span>
                    <select
                      aria-label="Config"
                      value={primaryConfig}
                      onChange={(e) =>
                        setPrimaryConfig(e.target.value as "any" | "delta" | "wye")
                      }
                      className="w-full h-10 px-3 bg-[#FBFAF6] border border-[#D4CFC5] rounded-xl text-sm text-[#342431] focus:outline-none focus:border-[#342431]"
                    >
                      <option value="any">Any</option>
                      <option value="delta">Delta</option>
                      <option value="wye">Wye</option>
                    </select>
                  </label>

                  <label className="block">
                    <span className="block font-mono text-[10px] tracking-[0.1em] uppercase text-[#7E747B] mb-1">
                      Secondary V
                    </span>
                    <select
                      aria-label="Secondary V"
                      value={secondaryV}
                      onChange={(e) => setSecondaryV(e.target.value)}
                      className="w-full h-10 px-3 bg-[#FBFAF6] border border-[#D4CFC5] rounded-xl font-mono text-sm text-[#342431] focus:outline-none focus:border-[#342431]"
                    >
                      {secondarySelectOptions.map((val) => (
                        <option key={val} value={val}>
                          {val}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block">
                    <span className="block font-mono text-[10px] tracking-[0.1em] uppercase text-[#7E747B] mb-1">
                      Phase
                    </span>
                    <select
                      aria-label="Phase"
                      value={phase}
                      onChange={(e) => setPhase(Number(e.target.value))}
                      className="w-full h-10 px-3 bg-[#FBFAF6] border border-[#D4CFC5] rounded-xl font-mono text-sm text-[#342431] focus:outline-none focus:border-[#342431]"
                    >
                      <option value={3}>3-Ph</option>
                      <option value={1}>1-Ph</option>
                    </select>
                  </label>

                  <button
                    type="submit"
                    disabled={isSearching}
                    className="h-10 bg-[#342431] hover:bg-[#473343] disabled:opacity-60 text-[#DDE9A2] rounded-xl font-medium text-xs px-4 cursor-pointer transition-colors"
                  >
                    {isSearching ? "Searching..." : "Find"}
                  </button>
                </div>
              </form>

              {pdfStatusNote && (
                <div className="rounded-xl bg-[#DDE9A2]/50 text-[#342431] px-3.5 py-2 text-xs font-medium">
                  {pdfStatusNote}
                </div>
              )}

              {bomItems.length > 0 && (
                <div className="pt-3 border-t border-[#E4E1DA] space-y-2">
                  <div className="font-mono text-[10px] tracking-[0.1em] uppercase text-[#7E747B]">
                    Quote BOM items ({bomItems.length})
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {bomItems.map((item, idx) => (
                      <button
                        key={`${item.label}-${idx}`}
                        type="button"
                        onClick={() => void applyBomItemAndSearch(item, idx)}
                        className={`text-left px-3 py-2 rounded-xl border text-xs cursor-pointer transition-colors ${
                          selectedBomIdx === idx
                            ? "bg-[#342431] border-[#342431] text-[#DDE9A2]"
                            : "bg-[#FBFAF6] border-[#E4E1DA] text-[#342431] hover:border-[#342431]/50"
                        }`}
                      >
                        <div className="font-medium">{item.label}</div>
                        <div className="font-mono text-[11px] opacity-80">
                          {item.kva ?? "?"} kVA · {item.primary_kv ?? "?"} kV →{" "}
                          {item.secondary_v ?? "?"}
                          {item.quoted_lead_time_weeks
                            ? ` · ${item.quoted_lead_time_weeks} wks`
                            : ""}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {errorMsg && (
                <div className="rounded-xl border border-[#E2B8B8] bg-[#FBF2F2] text-[#8F2626] px-3.5 py-2.5 text-xs font-medium">
                  {errorMsg}
                </div>
              )}
            </section>

            {/* SINGLE CONTEXT STRIP + RIGID 4-COLUMN COMPARISON ROWS */}
            {matchResult && (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between px-1 text-xs">
                  <div className="font-medium text-[#342431]">
                    <span className="font-mono">{matchResult.matches.length}</span>{" "}
                    {matchResult.matches.length === 1 ? "match" : "matches"}
                  </div>
                  <div className="text-[#6E636B]">
                    {matchResult.oem_median_weeks !== null ? (
                      <>
                        OEM wait:{" "}
                        <span className="font-mono font-medium text-[#342431]">
                          ~{matchResult.oem_median_weeks} wks
                        </span>{" "}
                        ({matchResult.lead_time_sample_count} quotes)
                      </>
                    ) : (
                      "No OEM benchmark for this rating"
                    )}
                  </div>
                </div>

                {matchResult.matches.length === 0 ? (
                  <div className="bg-[#FFFFFF] border border-[#E4E1DA] rounded-2xl p-6 text-center space-y-3">
                    <p className="text-sm font-medium text-[#342431]">
                      No stock matches {kva.toLocaleString()} kVA · {primaryKv} kV → {secondaryV}.
                    </p>
                    {stockedQuickSpecs.length > 0 && (
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        {stockedQuickSpecs.map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() => void applySpecAndMatch(preset)}
                            className="font-mono text-[11px] px-2.5 py-1 rounded-lg border border-[#E4E1DA] bg-[#FBFAF6] text-[#342431] hover:border-[#342431] cursor-pointer"
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    )}
                    <div>
                      <button
                        type="button"
                        onClick={() => setActiveTab("inventory")}
                        className="text-xs font-medium text-[#342431] underline underline-offset-4 cursor-pointer"
                      >
                        Browse all {allInventory.length} in-stock units →
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="bg-[#FFFFFF] border border-[#E4E1DA] rounded-2xl divide-y divide-[#E4E1DA] overflow-hidden">
                    {matchResult.matches.map((unit) => (
                      <div
                        key={unit._id}
                        className="grid grid-cols-1 lg:grid-cols-[150px_1.35fr_1fr_auto] gap-4 lg:gap-5 items-center px-5 py-4 hover:bg-[#FBFAF6] transition-colors"
                      >
                        {/* COL 1: FIT PILL + FLAGS (ONLY IF FLAGGED) */}
                        <div className="space-y-1.5">
                          {unit.match_type === "EXACT" ? (
                            <span className="inline-flex items-center gap-1.5 bg-[#DDE9A2] text-[#342431] text-xs font-semibold px-2.5 py-1 rounded-lg whitespace-nowrap">
                              <span className="w-1.5 h-1.5 rounded-full bg-[#342431]" />
                              Exact Fit
                            </span>
                          ) : (
                            <span className="inline-flex items-center bg-[#FDF3EC] border border-[#E8C5A5] text-[#9A4A12] text-xs font-semibold px-2.5 py-1 rounded-lg whitespace-nowrap">
                              Oversize +{(unit.kva - kva).toLocaleString()} kVA
                            </span>
                          )}
                          {unit.engineering_flags.length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {unit.engineering_flags.map((flag) => (
                                <span
                                  key={flag}
                                  className="inline-block rounded-md bg-[#FDF3EC] text-[#9A4A12] text-[11px] px-2 py-0.5"
                                >
                                  {flag}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* COL 2: ELECTRICAL SPEC */}
                        <div className="min-w-0">
                          <div className="font-mono text-sm font-semibold text-[#342431]">
                            {unit.kva.toLocaleString()} kVA · {unit.primary_kv_options.join("/")} kV
                            {unit.primary_config ? ` ${unit.primary_config}` : ""} →{" "}
                            {unit.secondary_v ?? "N/A"}
                          </div>
                          <div className="text-xs text-[#6E636B] mt-0.5">
                            {formatCondition(unit.condition)}
                            {unit.feed_type ? ` · ${unit.feed_type} feed` : ""}
                            {unit.manufacturer ? ` · ${unit.manufacturer}` : ""}
                          </div>
                        </div>

                        {/* COL 3: SOURCE & QTY */}
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-[#342431]">{unit.dealer}</div>
                          <div className="font-mono text-xs text-[#6E636B] mt-0.5">
                            {unit.stock_id}
                            {unit.quantity_available !== null
                              ? ` · Qty ${unit.quantity_available}`
                              : ""}
                            {formatVerifiedAgo(unit.scraped_at)
                              ? ` · ${formatVerifiedAgo(unit.scraped_at)}`
                              : ""}
                          </div>
                        </div>

                        {/* COL 4: ACTIONS */}
                        <div className="flex items-center lg:justify-end gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => openInquiryModal(unit)}
                            className="h-9 bg-[#342431] hover:bg-[#473343] text-[#DDE9A2] rounded-xl text-xs font-medium px-3.5 cursor-pointer transition-colors whitespace-nowrap"
                          >
                            Request Swap
                          </button>
                          <a
                            href={unit.source_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="h-9 inline-flex items-center border border-[#D4CFC5] hover:border-[#342431] rounded-xl text-xs font-medium px-3 text-[#342431] whitespace-nowrap"
                          >
                            Listing ↗
                          </a>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}
          </>
        )}

        {/* TAB 2: INVENTORY */}
        {activeTab === "inventory" && (
          <section className="bg-[#FFFFFF] border border-[#E4E1DA] rounded-2xl overflow-hidden">
            <div className="px-5 py-3.5 bg-[#FBFAF6] border-b border-[#E4E1DA] flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-[#342431]">
                In-stock inventory ({filteredInventory.length})
              </h2>
              <div className="flex flex-wrap gap-1.5">
                {["all", ...dealers].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDealerFilter(d)}
                    className={`px-3 py-1 rounded-lg text-xs font-medium border cursor-pointer transition-colors ${
                      dealerFilter === d
                        ? "bg-[#342431] border-[#342431] text-[#DDE9A2]"
                        : "bg-[#FFFFFF] border-[#E4E1DA] text-[#6E636B] hover:text-[#342431]"
                    }`}
                  >
                    {d === "all" ? "All" : d}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E4E1DA] bg-[#FBFAF6] font-mono text-[10px] tracking-[0.1em] uppercase text-[#7E747B]">
                    <th className="py-2.5 px-5">kVA</th>
                    <th className="py-2.5 px-4">Primary</th>
                    <th className="py-2.5 px-4">Secondary</th>
                    <th className="py-2.5 px-4">Condition</th>
                    <th className="py-2.5 px-4">Dealer</th>
                    <th className="py-2.5 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E4E1DA] text-xs">
                  {filteredInventory.map((unit) => (
                    <tr key={unit._id} className="hover:bg-[#FBFAF6]">
                      <td className="py-3 px-5 font-mono font-semibold text-[#342431]">
                        {unit.kva.toLocaleString()}
                      </td>
                      <td className="py-3 px-4 font-mono text-[#342431]">
                        {unit.primary_kv_options.join("/")} kV{" "}
                        <span className="text-[#6E636B]">{unit.primary_config ?? ""}</span>
                      </td>
                      <td className="py-3 px-4 font-mono text-[#342431]">
                        {unit.secondary_v ?? "N/A"}
                      </td>
                      <td className="py-3 px-4 text-[#6E636B]">
                        {formatCondition(unit.condition)}
                        {unit.manufacturer ? ` · ${unit.manufacturer}` : ""}
                      </td>
                      <td className="py-3 px-4">
                        <span className="font-medium text-[#342431]">{unit.dealer}</span>
                        <span className="font-mono text-[#6E636B] ml-2">{unit.stock_id}</span>
                      </td>
                      <td className="py-3 px-5 whitespace-nowrap text-right">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedBomIdx(null);
                              void applySpecAndMatch({
                                kva: unit.kva,
                                primary_kv: unit.primary_kv_options[0] ?? primaryKv,
                                primary_config: unit.primary_config ?? "any",
                                secondary_v: unit.secondary_v ?? secondaryV,
                                phase: unit.phase ?? 3,
                              });
                            }}
                            className="bg-[#342431] hover:bg-[#473343] text-[#DDE9A2] rounded-lg text-xs font-medium px-3 py-1.5 cursor-pointer"
                          >
                            Match
                          </button>
                          <button
                            type="button"
                            onClick={() => openInquiryModal(unit)}
                            className="border border-[#D4CFC5] hover:border-[#342431] bg-[#FFFFFF] rounded-lg text-xs font-medium px-3 py-1.5 cursor-pointer"
                          >
                            Swap
                          </button>
                          <a
                            href={unit.source_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="border border-[#E4E1DA] bg-[#FBFAF6] hover:border-[#342431] rounded-lg text-xs font-medium px-2.5 py-1.5 text-[#6E636B]"
                          >
                            ↗
                          </a>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* TAB 3: INQUIRIES */}
        {activeTab === "inquiries" && (
          <section className="bg-[#FFFFFF] border border-[#E4E1DA] rounded-2xl overflow-hidden">
            <div className="px-5 py-3.5 bg-[#FBFAF6] border-b border-[#E4E1DA] flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#342431]">
                Saved inquiries ({savedInquiries.length})
              </h2>
              <button
                type="button"
                onClick={() => setActiveTab("search")}
                className="border border-[#D4CFC5] hover:border-[#342431] bg-[#FFFFFF] rounded-lg text-xs font-medium px-3 py-1.5 cursor-pointer"
              >
                Back to Search
              </button>
            </div>

            {savedInquiries.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#6E636B]">
                No inquiries logged yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#E4E1DA] bg-[#FBFAF6] font-mono text-[10px] tracking-[0.1em] uppercase text-[#7E747B]">
                      <th className="py-2.5 px-5">Logged</th>
                      <th className="py-2.5 px-4">Unit</th>
                      <th className="py-2.5 px-4">Spec</th>
                      <th className="py-2.5 px-4">Buyer</th>
                      <th className="py-2.5 px-5">Needed By</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E4E1DA] text-xs">
                    {savedInquiries.map((inq) => (
                      <tr key={inq._id} className="hover:bg-[#FBFAF6]">
                        <td className="py-3 px-5 font-mono text-[#6E636B]">
                          {inq.created_at.slice(0, 16).replace("T", " ")}
                        </td>
                        <td className="py-3 px-4">
                          <span className="font-medium text-[#342431]">{inq.dealer}</span>
                          <span className="font-mono text-[#6E636B] ml-2">{inq.stock_id}</span>
                        </td>
                        <td className="py-3 px-4 font-mono text-[#342431]">
                          {inq.requested_spec.kva.toLocaleString()} kVA ·{" "}
                          {inq.requested_spec.primary_kv} kV → {inq.requested_spec.secondary_v}
                        </td>
                        <td className="py-3 px-4">
                          <span className="font-medium text-[#342431]">{inq.buyer_company}</span>
                          <span className="font-mono text-[#6E636B] ml-2">{inq.buyer_email}</span>
                        </td>
                        <td className="py-3 px-5 font-mono font-semibold text-[#342431]">
                          {inq.needed_by_date}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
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
          className="fixed inset-0 z-50 bg-[#342431]/55 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-[#FFFFFF] border border-[#E4E1DA] rounded-2xl overflow-hidden">
            <div className="bg-[#342431] px-5 py-3.5 flex items-center justify-between gap-4">
              <div className="flex items-center gap-2.5">
                <KeywayMark size={24} variant="primary" />
                <div>
                  <h3 className="text-sm font-semibold text-[#DDE9A2]">Request Swap</h3>
                  <p className="font-mono text-[11px] text-[#F6F5F0]/80">
                    {inquiryUnit.dealer} · {inquiryUnit.stock_id} ({inquiryUnit.kva.toLocaleString()} kVA)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInquiryUnit(null)}
                className="border border-[#DDE9A2]/30 text-[#DDE9A2] px-2 py-0.5 rounded-lg text-[11px] font-mono hover:bg-[#473343] cursor-pointer"
              >
                ESC
              </button>
            </div>

            <form onSubmit={handleInquirySubmit} className="p-5 space-y-3.5">
              <label className="block">
                <span className="block font-mono text-[10px] tracking-[0.1em] uppercase text-[#7E747B] mb-1">
                  Email
                </span>
                <input
                  type="email"
                  required
                  value={buyerEmail}
                  onChange={(e) => setBuyerEmail(e.target.value)}
                  placeholder="estimator@contractor.com"
                  className="w-full h-10 px-3 bg-[#FBFAF6] border border-[#D4CFC5] rounded-xl font-mono text-sm text-[#342431] focus:outline-none focus:border-[#342431]"
                />
              </label>

              <label className="block">
                <span className="block font-mono text-[10px] tracking-[0.1em] uppercase text-[#7E747B] mb-1">
                  Company
                </span>
                <input
                  type="text"
                  required
                  value={buyerCompany}
                  onChange={(e) => setBuyerCompany(e.target.value)}
                  placeholder="Acme Electrical"
                  className="w-full h-10 px-3 bg-[#FBFAF6] border border-[#D4CFC5] rounded-xl text-sm text-[#342431] focus:outline-none focus:border-[#342431]"
                />
              </label>

              <label className="block">
                <span className="block font-mono text-[10px] tracking-[0.1em] uppercase text-[#7E747B] mb-1">
                  Needed By
                </span>
                <input
                  type="date"
                  required
                  min={new Date().toLocaleDateString("en-CA")}
                  value={neededByDate}
                  onChange={(e) => setNeededByDate(e.target.value)}
                  className="w-full h-10 px-3 bg-[#FBFAF6] border border-[#D4CFC5] rounded-xl font-mono text-sm text-[#342431] focus:outline-none focus:border-[#342431]"
                />
              </label>

              {inquiryFeedback && (
                <div
                  className={`px-3 py-2 rounded-xl border text-xs font-medium ${
                    inquiryFeedback.type === "success"
                      ? "border-[#342431]/20 bg-[#DDE9A2] text-[#342431]"
                      : "border-[#E2B8B8] bg-[#FBF2F2] text-[#8F2626]"
                  }`}
                >
                  {inquiryFeedback.text}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                {inquiryFeedback?.type === "success" && (
                  <button
                    type="button"
                    onClick={() => {
                      setInquiryUnit(null);
                      setActiveTab("inquiries");
                    }}
                    className="border border-[#342431] bg-[#DDE9A2] text-[#342431] px-3.5 h-9 rounded-xl text-xs font-medium cursor-pointer"
                  >
                    View Inquiries
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setInquiryUnit(null)}
                  className="border border-[#D4CFC5] hover:border-[#342431] px-3.5 h-9 rounded-xl text-xs font-medium text-[#342431] cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingInquiry}
                  className="bg-[#342431] hover:bg-[#473343] disabled:opacity-60 text-[#DDE9A2] px-4 h-9 rounded-xl text-xs font-medium cursor-pointer transition-colors"
                >
                  {isSubmittingInquiry ? "Submitting..." : "Submit"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
