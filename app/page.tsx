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

type ActiveTab = "match" | "inventory" | "inquiries";

const KVA_OPTIONS = [500, 750, 1000, 1500, 2000, 2500, 3000, 3500, 5000];
const PRIMARY_KV_OPTIONS = [12.47, 13.2, 13.8, 14.4, 34.5];
const SECONDARY_V_OPTIONS = ["480Y/277", "208Y/120", "480", "4160", "4160Y/2400"];

function formatVerifiedAgo(iso?: string): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return null;
  const diffDays = Math.max(0, Math.floor((Date.now() - ts) / (1000 * 60 * 60 * 24)));
  return diffDays === 0 ? "Verified today" : `Verified ${diffDays}d ago`;
}

function formatCondition(cond: string | null): string {
  if (!cond) return "Surplus";
  if (cond === "new_surplus") return "New surplus";
  if (cond === "remanufactured") return "Remanufactured";
  return cond.charAt(0).toUpperCase() + cond.slice(1);
}

function formatFeed(feed: string | null): string {
  if (!feed) return "Feed N/A";
  return `${feed.charAt(0).toUpperCase()}${feed.slice(1)} feed`;
}

export default function ShuntDashboard() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("match");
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
      setStats((await res.json()) as StatsResponse);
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
      .catch(() => {
        // Ignore bootstrap failure on initial render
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
      setActiveTab("match");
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
          setPdfStatusNote(
            "This quote PDF was already indexed — existing lead-time entries preserved without duplication."
          );
        } else if (typeof data.quotes_recorded === "number" && data.quotes_recorded > 0) {
          setPdfStatusNote(
            `Recorded ${data.quotes_recorded} new OEM lead-time ${
              data.quotes_recorded === 1 ? "benchmark" : "benchmarks"
            } from your quote.`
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
        text: `Swap request recorded (Ref ${data.inquiry_id}).`,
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
        label: `${u.kva.toLocaleString()} kVA · ${pkv} kV${
          u.primary_config ? ` ${u.primary_config === "delta" ? "Delta" : "Wye"}` : ""
        } → ${u.secondary_v}`,
        kva: u.kva,
        primary_kv: pkv,
        primary_config: cfg,
        secondary_v: u.secondary_v,
        phase: u.phase ?? 3,
      });
      if (list.length >= 6) break;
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
      {/* TOP NAVIGATION */}
      <header className="border-b border-[#E4E1DA] bg-[#FBFAF6]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3.5 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="flex items-center gap-3.5">
            <div className="bg-[#342431] px-3.5 py-2 rounded-xl inline-flex items-center">
              <KeywayLockup variant="on-dark" />
            </div>
            <div className="hidden sm:block">
              <div className="font-mono text-[10px] tracking-[0.14em] uppercase text-[#7E747B]">
                PAD-MOUNT SUBSTITUTION INDEX
              </div>
              <div className="text-xs text-[#6E636B]">
                Three-phase distribution · 500 kVA to 5 MVA
              </div>
            </div>
          </div>

          {/* 3-TAB WORKSPACE SWITCHER */}
          <nav
            aria-label="Workspace Views"
            className="inline-flex flex-wrap items-center gap-1.5 bg-[#F6F5F0] p-1 rounded-xl border border-[#E4E1DA] self-start md:self-auto"
          >
            <button
              type="button"
              onClick={() => setActiveTab("match")}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                activeTab === "match"
                  ? "bg-[#342431] text-[#DDE9A2]"
                  : "text-[#6E636B] hover:text-[#342431]"
              }`}
            >
              Find Substitutes
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("inventory")}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                activeTab === "inventory"
                  ? "bg-[#342431] text-[#DDE9A2]"
                  : "text-[#6E636B] hover:text-[#342431]"
              }`}
            >
              All In-Stock{" "}
              <span className="font-mono opacity-85">
                ({stats ? stats.inventory_count : allInventory.length})
              </span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("inquiries")}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                activeTab === "inquiries"
                  ? "bg-[#342431] text-[#DDE9A2]"
                  : "text-[#6E636B] hover:text-[#342431]"
              }`}
            >
              Saved Inquiries{" "}
              <span className="font-mono opacity-85">({savedInquiries.length})</span>
            </button>
          </nav>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-7 space-y-6">
        {/* BENTO HERO BRIEF + LIVE BENCHMARK CARD */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-8 bg-[#FFFFFF] border border-[#E4E1DA] rounded-2xl p-6 flex flex-col justify-between">
            <div>
              <div className="font-mono text-[11px] tracking-[0.14em] uppercase text-[#7E747B]">
                COMPATIBILITY &amp; AVAILABILITY
              </div>
              <h1 className="text-2xl sm:text-[30px] font-semibold tracking-[-0.025em] text-[#342431] mt-1.5">
                Find the part that fits.
              </h1>
              <p className="text-sm text-[#6E636B] mt-2 max-w-2xl leading-relaxed">
                Source compatible in-stock substitutes from U.S. surplus dealers when OEM pad-mount
                transformer lead times are holding up the job.
              </p>
            </div>

            <div className="mt-5 pt-4 border-t border-[#E4E1DA] flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-[#6E636B]">
              <span>
                <strong className="font-mono text-[#342431]">1.0×–1.5×</strong> kVA tolerance
              </span>
              <span>
                <strong className="font-mono text-[#342431]">±0.1 kV</strong> primary tap match
              </span>
              <span>Hard Delta/Wye mismatches excluded</span>
            </div>
          </div>

          <div className="lg:col-span-4 bg-[#DDE9A2] rounded-2xl p-6 flex flex-col justify-between text-[#342431]">
            <div className="flex items-start justify-between">
              <span className="font-mono text-[11px] tracking-[0.14em] uppercase text-[#342431]/75">
                LIVE INDEX METRICS
              </span>
              <KeywayMark size={30} variant="reverse" />
            </div>

            <div className="mt-5 pt-4 border-t border-[#342431]/15 grid grid-cols-2 gap-4">
              <div>
                <div className="font-mono text-2xl font-semibold tracking-tight">
                  {matchResult?.oem_median_weeks !== null &&
                  matchResult?.oem_median_weeks !== undefined
                    ? `${matchResult.oem_median_weeks} wks`
                    : "--"}
                </div>
                <div className="text-xs text-[#342431]/80 mt-0.5">
                  OEM wait ({matchResult?.lead_time_sample_count ?? 0} quotes)
                </div>
              </div>
              <div>
                <div className="font-mono text-2xl font-semibold tracking-tight">
                  {stats ? stats.inventory_count : "--"} units
                </div>
                <div className="text-xs text-[#342431]/80 mt-0.5">
                  In stock · {stats ? stats.lead_time_count : "--"} benchmarks
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* TAB 1: FIND SUBSTITUTES */}
        {activeTab === "match" && (
          <>
            {/* SPEC INPUT & PDF QUOTE BENTO */}
            <section className="bg-[#FFFFFF] border border-[#E4E1DA] rounded-2xl p-6">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-5 mb-5 border-b border-[#E4E1DA]">
                <div>
                  <div className="font-mono text-[11px] tracking-[0.14em] uppercase text-[#7E747B]">
                    SPEC MATCHER
                  </div>
                  <h2 className="text-base font-semibold text-[#342431] mt-0.5">
                    Enter required transformer ratings or upload a distributor quote PDF
                  </h2>
                </div>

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
                    className="bg-[#FBFAF6] hover:bg-[#F1EFE7] disabled:opacity-60 text-[#342431] border border-[#D4CFC5] hover:border-[#342431] rounded-xl text-xs font-medium px-4 h-10 cursor-pointer transition-colors inline-flex items-center gap-2"
                  >
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 16 16"
                      fill="none"
                      aria-hidden="true"
                    >
                      <path
                        d="M8 10V2.5M8 2.5L5 5.5M8 2.5L11 5.5M2.5 10.5V12.5C2.5 13.05 2.95 13.5 3.5 13.5H12.5C13.05 13.5 13.5 13.05 13.5 12.5V10.5"
                        stroke="currentColor"
                        strokeWidth="1.4"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    {isParsingPdf ? "Parsing PDF..." : "Upload Quote / BOM PDF"}
                  </button>
                </div>
              </div>

              <form onSubmit={handleFormSubmit} className="space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 items-end">
                  <label className="block">
                    <span className="block font-mono text-[10px] tracking-[0.12em] uppercase text-[#7E747B] mb-1.5">
                      Rating (kVA)
                    </span>
                    <select
                      aria-label="Rating (kVA)"
                      value={kva}
                      onChange={(e) => setKva(Number(e.target.value))}
                      className="w-full h-10 px-3 bg-[#FBFAF6] border border-[#D4CFC5] rounded-xl font-mono text-sm text-[#342431] focus:outline-none focus:border-[#342431]"
                    >
                      {kvaSelectOptions.map((val) => (
                        <option key={val} value={val}>
                          {val.toLocaleString()} kVA
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block">
                    <span className="block font-mono text-[10px] tracking-[0.12em] uppercase text-[#7E747B] mb-1.5">
                      Primary (kV)
                    </span>
                    <select
                      aria-label="Primary (kV)"
                      value={primaryKv}
                      onChange={(e) => setPrimaryKv(Number(e.target.value))}
                      className="w-full h-10 px-3 bg-[#FBFAF6] border border-[#D4CFC5] rounded-xl font-mono text-sm text-[#342431] focus:outline-none focus:border-[#342431]"
                    >
                      {kvSelectOptions.map((val) => (
                        <option key={val} value={val}>
                          {val} kV
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block">
                    <span className="block font-mono text-[10px] tracking-[0.12em] uppercase text-[#7E747B] mb-1.5">
                      Primary Config
                    </span>
                    <select
                      aria-label="Primary Config"
                      value={primaryConfig}
                      onChange={(e) =>
                        setPrimaryConfig(e.target.value as "any" | "delta" | "wye")
                      }
                      className="w-full h-10 px-3 bg-[#FBFAF6] border border-[#D4CFC5] rounded-xl text-sm text-[#342431] focus:outline-none focus:border-[#342431]"
                    >
                      <option value="any">Any config</option>
                      <option value="delta">Delta</option>
                      <option value="wye">Wye</option>
                    </select>
                  </label>

                  <label className="block">
                    <span className="block font-mono text-[10px] tracking-[0.12em] uppercase text-[#7E747B] mb-1.5">
                      Secondary (V)
                    </span>
                    <select
                      aria-label="Secondary (V)"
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
                    <span className="block font-mono text-[10px] tracking-[0.12em] uppercase text-[#7E747B] mb-1.5">
                      Phase
                    </span>
                    <select
                      aria-label="Phase"
                      value={phase}
                      onChange={(e) => setPhase(Number(e.target.value))}
                      className="w-full h-10 px-3 bg-[#FBFAF6] border border-[#D4CFC5] rounded-xl font-mono text-sm text-[#342431] focus:outline-none focus:border-[#342431]"
                    >
                      <option value={3}>3-Phase</option>
                      <option value={1}>1-Phase</option>
                    </select>
                  </label>

                  <button
                    type="submit"
                    disabled={isSearching}
                    className="h-10 bg-[#342431] hover:bg-[#473343] disabled:opacity-60 text-[#DDE9A2] rounded-xl font-medium text-xs px-4 cursor-pointer transition-colors"
                  >
                    {isSearching ? "Matching..." : "Find Substitutes"}
                  </button>
                </div>

                {/* QUICK-CHECK STOCKED SPECS */}
                {stockedQuickSpecs.length > 0 && (
                  <div className="pt-3.5 border-t border-[#E4E1DA] space-y-2">
                    <div className="font-mono text-[10px] tracking-[0.12em] uppercase text-[#7E747B]">
                      In-stock presets (click to check fit)
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {stockedQuickSpecs.map((preset) => {
                        const isActive =
                          kva === preset.kva &&
                          primaryKv === preset.primary_kv &&
                          primaryConfig === preset.primary_config &&
                          secondaryV === preset.secondary_v;
                        return (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() => {
                              setSelectedBomIdx(null);
                              void applySpecAndMatch(preset);
                            }}
                            className={`font-mono text-[11px] px-2.5 py-1 rounded-lg border transition-colors cursor-pointer ${
                              isActive
                                ? "bg-[#DDE9A2] border-[#342431]/30 text-[#342431] font-medium"
                                : "bg-[#FBFAF6] border-[#E4E1DA] text-[#6E636B] hover:border-[#342431]/40 hover:text-[#342431]"
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </form>

              {pdfStatusNote && (
                <div className="mt-4 rounded-xl border border-[#342431]/20 bg-[#DDE9A2]/50 text-[#342431] px-4 py-2.5 text-xs font-medium">
                  {pdfStatusNote}
                </div>
              )}

              {/* MULTI-ITEM PDF LINE SELECTOR */}
              {bomItems.length > 0 && (
                <div className="mt-5 pt-4 border-t border-[#E4E1DA]">
                  <div className="font-mono text-[10px] tracking-[0.12em] uppercase text-[#7E747B] mb-2.5">
                    Extracted BOM line items ({bomItems.length}) — select one to match:
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {bomItems.map((item, idx) => {
                      const isSelected = selectedBomIdx === idx;
                      return (
                        <button
                          key={`${item.label}-${idx}`}
                          type="button"
                          onClick={() => void applyBomItemAndSearch(item, idx)}
                          className={`text-left px-3.5 py-2.5 rounded-xl border text-xs cursor-pointer transition-colors ${
                            isSelected
                              ? "bg-[#342431] border-[#342431] text-[#DDE9A2]"
                              : "bg-[#FBFAF6] border-[#E4E1DA] text-[#342431] hover:border-[#342431]/50"
                          }`}
                        >
                          <div className="font-medium">{item.label}</div>
                          <div className="font-mono text-[11px] opacity-80 mt-0.5">
                            {item.kva ?? "?"} kVA · {item.primary_kv ?? "?"} kV{" "}
                            {item.primary_config ? item.primary_config : ""} →{" "}
                            {item.secondary_v ?? "?"}
                            {item.quoted_lead_time_weeks
                              ? ` · Quoted ${item.quoted_lead_time_weeks} wks`
                              : ""}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {errorMsg && (
                <div className="mt-4 rounded-xl border border-[#E2B8B8] bg-[#FBF2F2] text-[#8F2626] px-4 py-3 text-xs font-medium">
                  {errorMsg}
                </div>
              )}
            </section>

            {/* MATCHED SUBSTITUTES LIST */}
            {matchResult && (
              <section className="space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 px-1">
                  <div className="flex items-center gap-2.5">
                    <span className="font-mono text-[11px] tracking-[0.14em] uppercase text-[#7E747B]">
                      COMPATIBLE SUBSTITUTES
                    </span>
                    <span className="font-mono text-xs px-2 py-0.5 rounded-md bg-[#342431] text-[#DDE9A2]">
                      {matchResult.matches.length}
                    </span>
                  </div>
                  <div className="text-xs text-[#6E636B]">
                    {matchResult.oem_median_weeks !== null ? (
                      <>
                        Factory benchmark:{" "}
                        <span className="font-mono font-medium text-[#342431]">
                          {matchResult.oem_median_weeks} wks
                        </span>{" "}
                        ({matchResult.lead_time_sample_count} quotes)
                      </>
                    ) : (
                      "No OEM benchmark tier recorded for this rating"
                    )}
                  </div>
                </div>

                {matchResult.matches.length === 0 ? (
                  <div className="bg-[#FFFFFF] border border-[#E4E1DA] rounded-2xl p-8 text-center">
                    <p className="text-sm font-semibold text-[#342431]">
                      No in-stock substitutes match {kva.toLocaleString()} kVA · {primaryKv} kV →{" "}
                      {secondaryV}
                    </p>
                    <p className="text-xs text-[#6E636B] mt-1.5 max-w-md mx-auto">
                      Try relaxing Primary Config to Any, picking one of the stocked presets above,
                      or browsing all verified dealer units directly.
                    </p>
                    {allInventory.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setActiveTab("inventory")}
                        className="mt-4 bg-[#342431] hover:bg-[#473343] text-[#DDE9A2] rounded-xl text-xs font-medium px-4 py-2.5 cursor-pointer transition-colors"
                      >
                        Browse all {allInventory.length} in-stock units
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {matchResult.matches.map((unit) => (
                      <article
                        key={unit._id}
                        className="bg-[#FFFFFF] border border-[#E4E1DA] hover:border-[#342431]/40 rounded-2xl p-5 transition-colors"
                      >
                        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
                          {/* ZONE 1: COMPATIBILITY & AVAILABILITY (LEAD FIRST) */}
                          <div className="lg:col-span-4 space-y-2">
                            <div className="flex flex-wrap items-center gap-2">
                              {unit.match_type === "EXACT" ? (
                                <span className="inline-flex items-center gap-1.5 bg-[#DDE9A2] text-[#342431] text-xs font-semibold px-2.5 py-1 rounded-lg">
                                  <span className="w-1.5 h-1.5 rounded-full bg-[#342431]" />
                                  Exact Fit
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1.5 bg-[#FDF3EC] border border-[#E8C5A5] text-[#9A4A12] text-xs font-semibold px-2.5 py-1 rounded-lg">
                                  Oversize Fit (+{(unit.kva - kva).toLocaleString()} kVA)
                                </span>
                              )}
                              {formatVerifiedAgo(unit.scraped_at) && (
                                <span className="font-mono text-[11px] text-[#6E636B]">
                                  {formatVerifiedAgo(unit.scraped_at)}
                                </span>
                              )}
                            </div>

                            <div>
                              <div className="text-sm font-semibold text-[#342431]">
                                {unit.dealer}
                              </div>
                              <div className="font-mono text-xs text-[#6E636B] mt-0.5">
                                Stock {unit.stock_id}
                                {unit.quantity_available !== null
                                  ? ` · Qty ${unit.quantity_available} in stock`
                                  : " · In stock"}
                              </div>
                            </div>

                            <div className="text-xs text-[#342431] font-medium">
                              Ready to quote{" "}
                              {matchResult.oem_median_weeks !== null && (
                                <span className="text-[#6E636B] font-normal">
                                  (vs. ~{matchResult.oem_median_weeks} wk OEM wait)
                                </span>
                              )}
                            </div>
                          </div>

                          {/* ZONE 2: ELECTRICAL SPECS & ENGINEERING FLAGS */}
                          <div className="lg:col-span-5 space-y-2 lg:border-l lg:border-[#E4E1DA] lg:pl-5">
                            <div className="font-mono text-base font-semibold text-[#342431]">
                              {unit.kva.toLocaleString()} kVA{" "}
                              <span className="text-xs font-normal text-[#6E636B]">
                                · {unit.phase ?? 3}-Phase
                              </span>
                            </div>

                            <div className="font-mono text-xs text-[#342431]">
                              Primary {unit.primary_kv_options.join(" / ")} kV{" "}
                              {unit.primary_config
                                ? `(${unit.primary_config === "delta" ? "Delta" : "Wye"})`
                                : "(Config unstated)"}{" "}
                              → Secondary {unit.secondary_v ?? "N/A"}
                            </div>

                            <div className="text-xs text-[#6E636B]">
                              {formatCondition(unit.condition)} · {formatFeed(unit.feed_type)}
                              {unit.fluid ? ` · ${unit.fluid}` : ""}
                              {unit.manufacturer ? ` · ${unit.manufacturer}` : ""}
                            </div>

                            {unit.engineering_flags.length === 0 ? (
                              <div className="text-xs text-[#6E636B]">
                                Drop-in compatible — no oversize or winding mismatch flags.
                              </div>
                            ) : (
                              <div className="flex flex-wrap gap-1.5 pt-0.5">
                                {unit.engineering_flags.map((flag) => (
                                  <span
                                    key={flag}
                                    className="inline-block rounded-md border border-[#E8C5A5] bg-[#FDF3EC] text-[#9A4A12] text-[11px] font-medium px-2 py-0.5"
                                  >
                                    {flag}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>

                          {/* ZONE 3: ACTIONS */}
                          <div className="lg:col-span-3 flex flex-row lg:flex-col gap-2 lg:items-end justify-start">
                            <button
                              type="button"
                              onClick={() => openInquiryModal(unit)}
                              className="w-full lg:w-40 h-10 bg-[#342431] hover:bg-[#473343] text-[#DDE9A2] rounded-xl text-xs font-medium px-4 cursor-pointer transition-colors"
                            >
                              Request Swap
                            </button>
                            <a
                              href={unit.source_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="w-full lg:w-40 h-9 inline-flex items-center justify-center border border-[#D4CFC5] hover:border-[#342431] bg-[#FBFAF6] rounded-xl text-xs font-medium text-[#342431] transition-colors"
                            >
                              View Listing ↗
                            </a>
                          </div>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </section>
            )}
          </>
        )}

        {/* TAB 2: ALL IN-STOCK INVENTORY */}
        {activeTab === "inventory" && (
          <section className="bg-[#FFFFFF] border border-[#E4E1DA] rounded-2xl overflow-hidden">
            <div className="px-6 py-4 bg-[#FBFAF6] border-b border-[#E4E1DA] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <div className="font-mono text-[10px] tracking-[0.12em] uppercase text-[#7E747B]">
                  VERIFIED DEALER CATALOG
                </div>
                <h2 className="text-base font-semibold text-[#342431]">
                  All in-stock 3-phase pad-mount units ({filteredInventory.length})
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {["all", ...dealers].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDealerFilter(d)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer transition-colors ${
                      dealerFilter === d
                        ? "bg-[#342431] border-[#342431] text-[#DDE9A2]"
                        : "bg-[#FFFFFF] border-[#E4E1DA] text-[#6E636B] hover:text-[#342431]"
                    }`}
                  >
                    {d === "all" ? "All dealers" : d}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E4E1DA] bg-[#FBFAF6] font-mono text-[10px] tracking-[0.1em] uppercase text-[#7E747B]">
                    <th className="py-3 px-5">Rating</th>
                    <th className="py-3 px-4">Primary kV</th>
                    <th className="py-3 px-4">Secondary V</th>
                    <th className="py-3 px-4">Condition &amp; OEM</th>
                    <th className="py-3 px-4">Dealer &amp; Stock</th>
                    <th className="py-3 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E4E1DA] text-xs">
                  {filteredInventory.map((unit) => (
                    <tr key={unit._id} className="hover:bg-[#FBFAF6]">
                      <td className="py-3.5 px-5 font-mono font-semibold text-sm text-[#342431]">
                        {unit.kva.toLocaleString()} kVA
                      </td>
                      <td className="py-3.5 px-4 font-mono text-[#342431]">
                        {unit.primary_kv_options.join(" / ")} kV{" "}
                        <span className="text-[#6E636B]">
                          {unit.primary_config ? `(${unit.primary_config})` : ""}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-[#342431]">
                        {unit.secondary_v ?? "N/A"}
                      </td>
                      <td className="py-3.5 px-4 text-[#6E636B]">
                        {formatCondition(unit.condition)}
                        {unit.manufacturer ? ` · ${unit.manufacturer}` : ""}
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="font-medium text-[#342431]">{unit.dealer}</div>
                        <div className="font-mono text-[#6E636B]">{unit.stock_id}</div>
                      </td>
                      <td className="py-3.5 px-5 whitespace-nowrap text-right">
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
                            className="bg-[#342431] hover:bg-[#473343] text-[#DDE9A2] rounded-lg text-xs font-medium px-3 py-1.5 cursor-pointer transition-colors"
                          >
                            Match Spec
                          </button>
                          <button
                            type="button"
                            onClick={() => openInquiryModal(unit)}
                            className="border border-[#D4CFC5] hover:border-[#342431] bg-[#FFFFFF] rounded-lg text-xs font-medium px-3 py-1.5 cursor-pointer transition-colors"
                          >
                            Request Swap
                          </button>
                          <a
                            href={unit.source_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="border border-[#E4E1DA] bg-[#FBFAF6] hover:border-[#342431] rounded-lg text-xs font-medium px-3 py-1.5 text-[#6E636B] hover:text-[#342431]"
                          >
                            Listing ↗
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

        {/* TAB 3: SAVED INQUIRIES LEDGER */}
        {activeTab === "inquiries" && (
          <section className="bg-[#FFFFFF] border border-[#E4E1DA] rounded-2xl overflow-hidden">
            <div className="px-6 py-4 bg-[#FBFAF6] border-b border-[#E4E1DA] flex items-center justify-between">
              <div>
                <div className="font-mono text-[10px] tracking-[0.12em] uppercase text-[#7E747B]">
                  INQUIRY LEDGER
                </div>
                <h2 className="text-base font-semibold text-[#342431]">
                  Saved swap requests ({savedInquiries.length})
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab("match")}
                className="border border-[#D4CFC5] hover:border-[#342431] bg-[#FFFFFF] rounded-lg text-xs font-medium px-3 py-1.5 cursor-pointer"
              >
                Back to Matcher
              </button>
            </div>

            {savedInquiries.length === 0 ? (
              <div className="p-10 text-center">
                <p className="text-sm font-medium text-[#342431]">No swap inquiries recorded yet.</p>
                <p className="text-xs text-[#6E636B] mt-1">
                  Select Request Swap on any matched unit to log a request here.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#E4E1DA] bg-[#FBFAF6] font-mono text-[10px] tracking-[0.1em] uppercase text-[#7E747B]">
                      <th className="py-3 px-5">Logged At</th>
                      <th className="py-3 px-4">Matched Unit</th>
                      <th className="py-3 px-4">Requested Spec</th>
                      <th className="py-3 px-4">Buyer</th>
                      <th className="py-3 px-5">Needed By</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E4E1DA] text-xs">
                    {savedInquiries.map((inq) => (
                      <tr key={inq._id} className="hover:bg-[#FBFAF6]">
                        <td className="py-3.5 px-5 font-mono text-[#6E636B]">
                          {inq.created_at.slice(0, 19).replace("T", " ")} UTC
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="font-medium text-[#342431]">{inq.dealer}</div>
                          <div className="font-mono text-[#6E636B]">{inq.stock_id}</div>
                        </td>
                        <td className="py-3.5 px-4 font-mono text-[#342431]">
                          {inq.requested_spec.kva.toLocaleString()} kVA ·{" "}
                          {inq.requested_spec.primary_kv} kV ({inq.requested_spec.primary_config}) →{" "}
                          {inq.requested_spec.secondary_v} · {inq.requested_spec.phase}-PH
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="font-medium text-[#342431]">{inq.buyer_company}</div>
                          <div className="font-mono text-[#6E636B]">{inq.buyer_email}</div>
                        </td>
                        <td className="py-3.5 px-5 font-mono font-semibold text-[#342431]">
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
          <div className="w-full max-w-lg bg-[#FFFFFF] border border-[#E4E1DA] rounded-2xl overflow-hidden">
            <div className="bg-[#342431] px-6 py-4 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <KeywayMark size={28} variant="primary" />
                <div>
                  <h3 className="text-sm font-semibold text-[#DDE9A2]">Request Swap</h3>
                  <p className="font-mono text-xs text-[#F6F5F0]/80 mt-0.5">
                    {inquiryUnit.dealer} · Stock {inquiryUnit.stock_id} ({inquiryUnit.kva.toLocaleString()} kVA)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInquiryUnit(null)}
                className="border border-[#DDE9A2]/30 text-[#DDE9A2] px-2.5 py-1 rounded-lg text-xs font-mono hover:bg-[#473343] cursor-pointer"
              >
                ESC
              </button>
            </div>

            <form onSubmit={handleInquirySubmit} className="p-6 space-y-4">
              <label className="block">
                <span className="block font-mono text-[10px] tracking-[0.12em] uppercase text-[#7E747B] mb-1.5">
                  Estimator / Buyer Email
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
                <span className="block font-mono text-[10px] tracking-[0.12em] uppercase text-[#7E747B] mb-1.5">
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
                <span className="block font-mono text-[10px] tracking-[0.12em] uppercase text-[#7E747B] mb-1.5">
                  Needed-By Date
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
                  className={`px-3.5 py-2.5 rounded-xl border text-xs font-medium ${
                    inquiryFeedback.type === "success"
                      ? "border-[#342431]/20 bg-[#DDE9A2] text-[#342431]"
                      : "border-[#E2B8B8] bg-[#FBF2F2] text-[#8F2626]"
                  }`}
                >
                  {inquiryFeedback.text}
                </div>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-2">
                {inquiryFeedback?.type === "success" && (
                  <button
                    type="button"
                    onClick={() => {
                      setInquiryUnit(null);
                      setActiveTab("inquiries");
                    }}
                    className="border border-[#342431] bg-[#DDE9A2] text-[#342431] px-4 h-10 rounded-xl text-xs font-medium cursor-pointer"
                  >
                    View Saved Inquiries
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setInquiryUnit(null)}
                  className="border border-[#D4CFC5] hover:border-[#342431] px-4 h-10 rounded-xl text-xs font-medium text-[#342431] cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingInquiry}
                  className="bg-[#342431] hover:bg-[#473343] disabled:opacity-60 text-[#DDE9A2] px-5 h-10 rounded-xl text-xs font-medium cursor-pointer transition-colors"
                >
                  {isSubmittingInquiry ? "Submitting..." : "Submit Swap Request"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
