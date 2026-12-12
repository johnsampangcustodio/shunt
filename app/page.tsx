"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { KeywayLockup } from "@/components/KeywayLogo";
import { ComparisonPanel, type ComparisonUnit } from "@/components/ComparisonPanel";
import { InquiryLedger } from "@/components/InquiryLedger";
import type { PublicInquiryRecord, PublicInventoryRecord } from "@/lib/db";
import { shortDate } from "@/lib/inquiry-status";
import {
  buildComparisonBriefText,
  buildSingleSwapBriefText,
  formatConditionLabel,
  formatSpecLine,
  formatUnitHighlights,
  formatVerifiedAgo,
  type BriefSpec,
  type PrintBriefData,
} from "@/lib/swap-brief";

interface MatchUnit extends PublicInventoryRecord {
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
  primary_kv_options?: number[];
  primary_config: "delta" | "wye" | null;
  secondary_v: string | null;
  phase: 1 | 3 | null;
  quoted_oem: string | null;
  quoted_lead_time_weeks: number | null;
}

type ActiveTab = "search" | "inventory" | "inquiries";
type SearchSpec = BriefSpec;

interface InquiryContext {
  origin: "search" | "comparison" | "inventory";
  bomIdx: number | null;
  oemMedianWeeks: number | null;
  leadTimeSampleCount: number;
  quotedOem: string | null;
  quotedLeadTimeWeeks: number | null;
}

interface ComparisonState {
  units: ComparisonUnit[];
  baseline: SearchSpec | null;
  oemMedianWeeks: number | null;
  leadTimeSampleCount: number;
  quotedOem: string | null;
  quotedLeadTimeWeeks: number | null;
}

const EMPTY_COMPARISON: ComparisonState = {
  units: [],
  baseline: null,
  oemMedianWeeks: null,
  leadTimeSampleCount: 0,
  quotedOem: null,
  quotedLeadTimeWeeks: null,
};

const DEFAULT_SPEC: SearchSpec = {
  kva: 2500,
  primary_kv: 14.4,
  primary_config: "any",
  secondary_v: "480Y/277",
  phase: 3,
};

const KVA_OPTIONS = [500, 750, 1000, 1500, 2000, 2500, 3000, 3500, 5000];
const PRIMARY_KV_OPTIONS = [12.47, 13.2, 13.8, 14.4, 34.5];
const SECONDARY_V_OPTIONS = ["480Y/277", "208Y/120", "480", "4160", "4160Y/2400"];

function getInventorySpec(unit: PublicInventoryRecord): SearchSpec | null {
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

function inventoryRowSignature(unit: PublicInventoryRecord) {
  return JSON.stringify([
    unit.kva,
    unit.primary_kv_options,
    unit.secondary_v,
    unit.dealer,
    unit.condition,
    unit.quantity_available,
  ]);
}

function formatBomItemMeta(item: ExtractedBomItem): string {
  const kvaPart = item.kva ? `${item.kva.toLocaleString()} kVA` : "kVA unlisted";
  const kvPart = item.primary_kv !== null ? `${item.primary_kv} kV` : "kV unlisted";
  const secPart = item.secondary_v ? `${item.secondary_v} V` : "V unlisted";
  const extras = [
    item.quoted_oem,
    item.quoted_lead_time_weeks !== null ? `${item.quoted_lead_time_weeks} wks` : null,
  ].filter(Boolean);
  return `${kvaPart}, ${kvPart} to ${secPart}${extras.length ? `, ${extras.join(" ")}` : ""}`;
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
  const [quoteIndexNotice, setQuoteIndexNotice] = useState<string | null>(null);

  const [bomItems, setBomItems] = useState<ExtractedBomItem[]>([]);
  const [selectedBomIdx, setSelectedBomIdx] = useState<number | null>(null);
  const [matchedBomItem, setMatchedBomItem] = useState<{ idx: number; item: ExtractedBomItem } | null>(null);
  const [loggedBomIdxs, setLoggedBomIdxs] = useState<Set<number>>(() => new Set());

  const [searchedSpec, setSearchedSpec] = useState<SearchSpec>(DEFAULT_SPEC);
  const [matchResult, setMatchResult] = useState<MatchResponse | null>(null);
  const [allInventory, setAllInventory] = useState<PublicInventoryRecord[]>([]);
  const [inventoryUnit, setInventoryUnit] = useState<PublicInventoryRecord | null>(null);
  const [dealerFilter, setDealerFilter] = useState<string>("all");
  const [savedInquiries, setSavedInquiries] = useState<PublicInquiryRecord[]>([]);

  const [comparison, setComparison] = useState<ComparisonState>(EMPTY_COMPARISON);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [printBriefData, setPrintBriefData] = useState<PrintBriefData | null>(null);

  const [inquirySpec, setInquirySpec] = useState<SearchSpec>(DEFAULT_SPEC);
  const [inquiryUnit, setInquiryUnit] = useState<ComparisonUnit | null>(null);
  const [inquiryContext, setInquiryContext] = useState<InquiryContext | null>(null);
  const [buyerEmail, setBuyerEmail] = useState("");
  const [buyerCompany, setBuyerCompany] = useState("");
  const [neededByDate, setNeededByDate] = useState("");
  const [jobsiteZip, setJobsiteZip] = useState("");
  const [isSubmittingInquiry, setIsSubmittingInquiry] = useState(false);
  const [inquiryFeedback, setInquiryFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const [surplusKva, setSurplusKva] = useState<number>(2500);
  const [surplusPrimaryKv, setSurplusPrimaryKv] = useState<number>(14.4);
  const [surplusSecondaryV, setSurplusSecondaryV] = useState<string>("480Y/277");
  const [surplusPhase, setSurplusPhase] = useState<number>(3);
  const [surplusCondition, setSurplusCondition] = useState<"new_surplus" | "remanufactured" | "used">("new_surplus");
  const [surplusLocation, setSurplusLocation] = useState("");
  const [surplusPriceUsd, setSurplusPriceUsd] = useState("");
  const [surplusNotes, setSurplusNotes] = useState("");
  const [sellerEmail, setSellerEmail] = useState("");
  const [sellerCompany, setSellerCompany] = useState("");
  const [isSubmittingSurplus, setIsSubmittingSurplus] = useState(false);
  const [surplusFeedback, setSurplusFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const comparisonDialogRef = useRef<HTMLDialogElement | null>(null);
  const inventoryDialogRef = useRef<HTMLDialogElement | null>(null);
  const inquiryDialogRef = useRef<HTMLDialogElement | null>(null);
  const surplusDialogRef = useRef<HTMLDialogElement | null>(null);
  const searchVersion = useRef(0);
  const copyTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/bootstrap", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            defaultMatch?: MatchResponse;
            inventory?: PublicInventoryRecord[];
            inquiries?: PublicInquiryRecord[];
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
      .catch(() => {
        if (!cancelled) setBootstrapState("failed");
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!printBriefData) return;
    let cancelled = false;
    let raf1 = 0;
    let raf2 = 0;
    const onAfterPrint = () => {
      if (!cancelled) setPrintBriefData(null);
    };
    window.addEventListener("afterprint", onAfterPrint);
    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        if (!cancelled) window.print();
      });
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
      window.removeEventListener("afterprint", onAfterPrint);
    };
  }, [printBriefData]);

  const copyBriefText = useCallback(async (key: string, text: string) => {
    setCopyError(null);
    if (!navigator.clipboard?.writeText) {
      setCopyError("Clipboard access unavailable in this browser.");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
      }, 1800);
    } catch {
      setCopyError("Could not copy brief to clipboard.");
    }
  }, []);

  const requestPrintBrief = useCallback((data: PrintBriefData) => {
    for (const ref of [comparisonDialogRef, inventoryDialogRef, inquiryDialogRef]) {
      const dialog = ref.current;
      if (!dialog) continue;
      dialog.getAnimations().forEach((anim) => anim.cancel());
      delete dialog.dataset.closing;
      if (dialog.open) dialog.close();
    }
    setPrintBriefData(data);
  }, []);

  const runMatch = useCallback(
    async (
      params?: SearchSpec,
      excludeUnitId?: string,
      bomSnapshot?: { idx: number; item: ExtractedBomItem } | null
    ) => {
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
          setMatchedBomItem(bomSnapshot ?? null);
          const result = data as MatchResponse;
          setMatchResult(
            excludeUnitId
              ? {
                  ...result,
                  matches: result.matches.filter((unit) => unit._id !== excludeUnitId),
                }
              : result
          );
        }
      } catch (err) {
        if (searchVersion.current === version) {
          setErrorMsg(err instanceof Error ? err.message : "Failed to match units.");
        }
      } finally {
        if (searchVersion.current === version) setIsSearching(false);
      }
    },
    [kva, primaryKv, primaryConfig, secondaryV, phase]
  );

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSelectedBomIdx(null);
    await runMatch(undefined, undefined, null);
  };

  const applySpecAndMatch = useCallback(
    async (
      spec: SearchSpec,
      excludeUnitId?: string,
      bomSnapshot?: { idx: number; item: ExtractedBomItem } | null
    ) => {
      setKva(spec.kva);
      setPrimaryKv(spec.primary_kv);
      setPrimaryConfig(spec.primary_config);
      setSecondaryV(spec.secondary_v);
      setPhase(spec.phase);
      setActiveTab("search");
      await runMatch(spec, excludeUnitId, bomSnapshot);
    },
    [runMatch]
  );

  const applyBomItemAndSearch = useCallback(
    async (item: ExtractedBomItem, idx: number) => {
      setSelectedBomIdx(idx);
      await applySpecAndMatch(
        {
          kva: item.kva ?? kva,
          primary_kv: item.primary_kv ?? primaryKv,
          primary_config: item.primary_config ?? "any",
          secondary_v: item.secondary_v ?? secondaryV,
          phase: item.phase ?? 3,
        },
        undefined,
        { idx, item }
      );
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
      setQuoteIndexNotice(null);
      setBomItems([]);
      setSelectedBomIdx(null);
      setMatchedBomItem(null);
      setLoggedBomIdxs(new Set());

      try {
        const formData = new FormData();
        formData.append("file", file);

        const res = await fetch("/api/parse-quote", { method: "POST", body: formData });
        const data = (await res.json()) as {
          items?: ExtractedBomItem[];
          quotes_recorded?: number;
          already_indexed?: boolean;
          error?: string;
        };
        if (!res.ok) throw new Error(data.error || "Failed to parse PDF.");

        const items = data.items ?? [];
        setBomItems(items);

        const recorded = data.quotes_recorded ?? 0;
        if (recorded > 0) {
          setQuoteIndexNotice(`Added ${recorded} lead ${recorded === 1 ? "time" : "times"} to OEM benchmark.`);
        } else if (data.already_indexed) {
          setQuoteIndexNotice("PDF lead times already in benchmark.");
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

  const openInquiryModal = (unit: ComparisonUnit, spec: SearchSpec, context: InquiryContext) => {
    setInquirySpec(spec);
    setInquiryUnit(unit);
    setInquiryContext(context);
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
      { duration: 180, easing: "cubic-bezier(.4, 0, .6, 1)", fill: "forwards" }
    );
    void exit.finished.then(
      () => {
        if (dialog.open) dialog.close();
        exit.cancel();
      },
      () => {
        if (dialog.open) dialog.close();
      }
    );
  };

  const handleInquirySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inquiryUnit || isSubmittingInquiry) return;

    const unitSnapshot = inquiryUnit;
    const specSnapshot = inquirySpec;
    const contextSnapshot = inquiryContext;

    setIsSubmittingInquiry(true);
    setInquiryFeedback(null);

    try {
      const res = await fetch("/api/inquiries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          unit_id: unitSnapshot._id,
          dealer: unitSnapshot.dealer,
          stock_id: unitSnapshot.stock_id,
          requested_spec: specSnapshot,
          buyer_email: buyerEmail,
          buyer_company: buyerCompany,
          ...(neededByDate ? { needed_by_date: neededByDate } : {}),
          ...(jobsiteZip.trim() ? { jobsite_zip: jobsiteZip.trim() } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to send quote request.");

      setInquiryFeedback({
        type: "success",
        text: data.alert_sent
          ? "Sent to Shunt desk. Confirming price and stock now."
          : "Saved in Inquiries. Track dealer updates there.",
      });
      if (data.inquiry) {
        setSavedInquiries((prev) => [data.inquiry as PublicInquiryRecord, ...prev]);
      }
      if (contextSnapshot?.origin === "search" && contextSnapshot.bomIdx !== null) {
        const bomIdx = contextSnapshot.bomIdx;
        setLoggedBomIdxs((prev) => {
          const next = new Set(prev);
          next.add(bomIdx);
          return next;
        });
      }
      setBuyerEmail("");
      setBuyerCompany("");
      setNeededByDate("");
      setJobsiteZip("");
    } catch (err) {
      setInquiryFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Submission failed.",
      });
    } finally {
      setIsSubmittingInquiry(false);
    }
  };

  const openSurplusModal = () => {
    setSurplusFeedback(null);
    const dialog = surplusDialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  };

  const closeSurplus = () => {
    surplusDialogRef.current?.close();
  };

  const handleSurplusSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingSurplus) return;

    setIsSubmittingSurplus(true);
    setSurplusFeedback(null);

    try {
      const parsedPrice = surplusPriceUsd.trim() ? Number(surplusPriceUsd) : undefined;
      const res = await fetch("/api/surplus", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kva: surplusKva,
          primary_kv: surplusPrimaryKv,
          secondary_v: surplusSecondaryV,
          phase: surplusPhase,
          condition: surplusCondition,
          location: surplusLocation.trim(),
          ...(parsedPrice !== undefined && Number.isFinite(parsedPrice)
            ? { asking_price_usd: parsedPrice }
            : {}),
          ...(surplusNotes.trim() ? { notes: surplusNotes.trim() } : {}),
          seller_email: sellerEmail.trim(),
          seller_company: sellerCompany.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to submit surplus unit.");

      setSurplusFeedback({
        type: "success",
        text: data.alert_sent
          ? "Surplus unit sent to Shunt sourcing desk."
          : "Surplus unit recorded for Shunt sourcing review.",
      });
      setSurplusLocation("");
      setSurplusPriceUsd("");
      setSurplusNotes("");
      setSellerEmail("");
      setSellerCompany("");
    } catch (err) {
      setSurplusFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Submission failed.",
      });
    } finally {
      setIsSubmittingSurplus(false);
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

  function toggleComparison(unit: ComparisonUnit, baseline: SearchSpec | null) {
    setComparison((previous) => {
      if (previous.units.some((candidate) => candidate._id === unit._id)) {
        const units = previous.units.filter((candidate) => candidate._id !== unit._id);
        return units.length > 0 ? { ...previous, units } : EMPTY_COMPARISON;
      }
      if (previous.units.length >= 2) return previous;
      if (previous.units.length === 0) {
        const fromActiveSearch = Boolean(baseline && visibleMatch && searchedSpec === baseline);
        return {
          units: [unit],
          baseline,
          oemMedianWeeks: fromActiveSearch ? (visibleMatch?.oem_median_weeks ?? null) : null,
          leadTimeSampleCount: fromActiveSearch ? (visibleMatch?.lead_time_sample_count ?? 0) : 0,
          quotedOem: fromActiveSearch ? (matchedBomItem?.item.quoted_oem ?? null) : null,
          quotedLeadTimeWeeks: fromActiveSearch ? (matchedBomItem?.item.quoted_lead_time_weeks ?? null) : null,
        };
      }
      return {
        ...previous,
        units: [...previous.units, unit],
      };
    });
  }

  function compareControl(unit: ComparisonUnit, baseline: SearchSpec | null) {
    const selected = comparison.units.some((candidate) => candidate._id === unit._id);
    return (
      <button
        type="button"
        className="ui-button ui-button--quiet compare-toggle"
        aria-pressed={selected}
        aria-label={selected ? `Remove ${unit.stock_id} from comparison` : `Compare ${unit.stock_id}`}
        disabled={!selected && comparison.units.length >= 2}
        onClick={() => toggleComparison(unit, baseline)}
      >
        {selected ? "Comparing" : "Compare"}
      </button>
    );
  }

  const repeatedInventoryRows = new Map<string, number>();
  for (const unit of filteredInventory) {
    const signature = inventoryRowSignature(unit);
    repeatedInventoryRows.set(signature, (repeatedInventoryRows.get(signature) ?? 0) + 1);
  }

  const kvaSelectOptions = KVA_OPTIONS.includes(kva) ? KVA_OPTIONS : [...KVA_OPTIONS, kva].sort((a, b) => a - b);
  const kvSelectOptions = PRIMARY_KV_OPTIONS.includes(primaryKv)
    ? PRIMARY_KV_OPTIONS
    : [...PRIMARY_KV_OPTIONS, primaryKv].sort((a, b) => a - b);
  const secondarySelectOptions = SECONDARY_V_OPTIONS.includes(secondaryV)
    ? SECONDARY_V_OPTIONS
    : [...SECONDARY_V_OPTIONS, secondaryV];

  const visibleMatch = !isSearching && !errorMsg ? matchResult : null;
  const waitingForMatches = isSearching || (!matchResult && bootstrapState === "loading");
  const tabs: { id: ActiveTab; label: string; count?: number }[] = [
    { id: "search", label: "Search" },
    { id: "inventory", label: "Inventory" },
    { id: "inquiries", label: "Inquiries", count: savedInquiries.length },
  ];

  const inquiryChecks = inquiryUnit
    ? [
        inquiryUnit.kva > inquirySpec.kva ? "Verify pad footprint & upstream breaker" : null,
        inquirySpec.primary_config !== "any" && inquiryUnit.primary_config !== inquirySpec.primary_config
          ? "Verify Delta/Wye configuration"
          : null,
        ...(inquiryUnit.engineering_flags ?? []),
      ].filter((flag, index, list): flag is string => Boolean(flag) && list.indexOf(flag) === index)
    : [];

  return (
    <div className={comparison.units.length ? "app-shell app-shell--comparing" : "app-shell"}>
      <div className="app-screen">
        <a className="skip-link" href="#main-content">Skip to content</a>
        <header className="site-header">
          <div className="site-wrap header-inner">
            <button type="button" className="brand-home" aria-label="Shunt home" onClick={() => setActiveTab("search")}>
              <KeywayLockup />
            </button>
            <nav aria-label="Workspace" className="workspace-nav" data-active={activeTab}>
              {tabs.map(({ id, label, count }) => (
                <button
                  key={id}
                  type="button"
                  aria-current={activeTab === id ? "page" : undefined}
                  onClick={() => setActiveTab(id)}
                >
                  <span>{label}</span>
                  {typeof count === "number" && count > 0 && (
                    <span className="nav-count" aria-label={`${count} logged`}>
                      {count > 99 ? "99+" : count}
                    </span>
                  )}
                </button>
              ))}
            </nav>
          </div>
        </header>

        <main id="main-content" className="site-wrap app-main" tabIndex={-1}>
          {activeTab === "search" && (
            <>
              <section className="search-panel" aria-labelledby="search-title">
                <h1 id="search-title">Skip the factory transformer wait</h1>
                <p className="search-subtitle">
                  Match in-stock U.S. surplus units and get delivered pricing fast.
                </p>
                <form className="search-form" onSubmit={handleFormSubmit} aria-busy={isSearching}>
                  <div className="search-fields">
                    <label className="form-field">Capacity (kVA)
                      <select className="form-control" value={kva} onChange={(e) => setKva(Number(e.target.value))}>
                        {kvaSelectOptions.map((value) => (
                          <option key={value} value={value}>{value.toLocaleString()}</option>
                        ))}
                      </select>
                    </label>
                    <label className="form-field">Primary (kV)
                      <select className="form-control" value={primaryKv} onChange={(e) => setPrimaryKv(Number(e.target.value))}>
                        {kvSelectOptions.map((value) => (
                          <option key={value} value={value}>{value}</option>
                        ))}
                      </select>
                    </label>
                    <label className="form-field">Secondary (V)
                      <select className="form-control" value={secondaryV} onChange={(e) => setSecondaryV(e.target.value)}>
                        {secondarySelectOptions.map((value) => (
                          <option key={value} value={value}>{value}</option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <button
                    type="submit"
                    className="ui-button ui-button--primary search-submit"
                    disabled={isSearching || isParsingPdf}
                    data-searching={isSearching}
                  >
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
                      <label className="form-field">Primary config
                        <select
                          className="form-control"
                          value={primaryConfig}
                          onChange={(e) => setPrimaryConfig(e.target.value as "any" | "delta" | "wye")}
                        >
                          <option value="any">Any</option>
                          <option value="delta">Delta</option>
                          <option value="wye">Wye</option>
                        </select>
                      </label>
                      <label className="form-field">Phase
                        <select className="form-control" value={phase} onChange={(e) => setPhase(Number(e.target.value))}>
                          <option value={3}>Three-phase</option>
                          <option value={1}>Single-phase</option>
                        </select>
                      </label>
                    </div>
                  </details>
                  <div className="search-tools-links">
                    <input ref={fileInputRef} type="file" accept="application/pdf,.pdf" onChange={handlePdfUpload} hidden />
                    <button
                      type="button"
                      className="ui-button ui-button--quiet quote-upload state-progress"
                      aria-busy={isParsingPdf}
                      disabled={isParsingPdf || isSearching}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      {isParsingPdf ? "Reading PDF…" : "Upload quote PDF"}
                    </button>
                    <button
                      type="button"
                      className="ui-button ui-button--quiet surplus-trigger"
                      onClick={openSurplusModal}
                    >
                      List surplus
                    </button>
                  </div>
                </div>

                {quoteIndexNotice && (
                  <p className="feedback feedback--positive" role="status">{quoteIndexNotice}</p>
                )}

                {bomItems.length > 0 && (
                  <div className="quote-items">
                    <h3>Quote items</h3>
                    <div className="flex flex-wrap gap-2">
                      {bomItems.map((item, idx) => (
                        <button
                          key={idx}
                          type="button"
                          disabled={isSearching}
                          aria-pressed={selectedBomIdx === idx}
                          className="ui-button ui-button--secondary quote-item"
                          onClick={() => void applyBomItemAndSearch(item, idx)}
                        >
                          <span className="quote-item-head">
                            <span>{item.label}</span>
                            {loggedBomIdxs.has(idx) && <span className="fit-pill quote-item-status">Logged</span>}
                          </span>
                          <small className="quote-item-meta">{formatBomItemMeta(item)}</small>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {errorMsg && <p className="feedback feedback--error" role="alert">{errorMsg}</p>}
                {copyError && <p className="feedback feedback--error" role="alert">{copyError}</p>}
              </section>

              <section className="match-section" aria-labelledby="matches-heading">
                <div className="match-heading">
                  <h2 id="matches-heading">Matches</h2>
                </div>
                <p className="sr-only" role="status">
                  {isSearching
                    ? "Searching supplier listings."
                    : visibleMatch
                      ? `${visibleMatch.matches.length} ${visibleMatch.matches.length === 1 ? "dealer listing" : "dealer listings"} found.`
                      : " "}
                </p>

                {visibleMatch && (
                  <div className="match-telemetry">
                    <div className="match-telemetry-benchmarks">
                      {visibleMatch.oem_median_weeks !== null && (
                        <span>
                          OEM benchmark: <strong>{visibleMatch.oem_median_weeks} wks</strong> ({visibleMatch.lead_time_sample_count}{" "}
                          {visibleMatch.lead_time_sample_count === 1 ? "sample" : "samples"})
                        </span>
                      )}
                      {matchedBomItem?.item.quoted_lead_time_weeks != null && (
                        <span>
                          Your quote: <strong>{matchedBomItem.item.quoted_lead_time_weeks} wks</strong>
                          {matchedBomItem.item.quoted_oem ? ` (${matchedBomItem.item.quoted_oem})` : ""}
                        </span>
                      )}
                    </div>
                    <span>
                      {visibleMatch.matches.length} {visibleMatch.matches.length === 1 ? "dealer listing" : "dealer listings"}
                    </span>
                  </div>
                )}

                <div aria-busy={isSearching}>
                  {waitingForMatches && (
                    <div className="result-skeleton" aria-hidden="true">
                      <span />
                      <span />
                      <span />
                    </div>
                  )}
                  {visibleMatch && visibleMatch.matches.length === 0 && (
                    <div className="empty-state">
                      <h3>No matches for these specs</h3>
                      <button type="button" className="ui-button ui-button--secondary" onClick={() => setActiveTab("inventory")}>
                        Browse inventory
                      </button>
                    </div>
                  )}
                  {!visibleMatch && !waitingForMatches && !errorMsg && (
                    <p className="match-fallback">Run a search to see matches.</p>
                  )}
                  <div className="result-list">
                    {visibleMatch?.matches.map((unit, index) => {
                      const needsReview = unit.match_type !== "EXACT" || unit.engineering_flags.length > 0;
                      const fitLabel =
                        unit.match_type === "OVERSIZE"
                          ? "Oversize - Check fit"
                          : unit.engineering_flags.length > 0
                            ? "Exact kVA - Check config"
                            : "Exact match";
                      const checked = formatVerifiedAgo(unit.scraped_at);
                      const highlights = formatUnitHighlights(unit);
                      const copyKey = `card:${unit._id}`;

                      return (
                        <article
                          key={unit._id}
                          className="result-card"
                          style={{ "--match-order": Math.min(index, 4) } as React.CSSProperties}
                        >
                          <div className="result-main">
                            <span className={needsReview ? "fit-pill fit-pill--review result-fit-enter" : "fit-pill result-fit-enter"}>
                              {fitLabel}
                            </span>
                            <h3>{unit.kva.toLocaleString()} kVA pad-mount transformer</h3>
                            <p className="result-spec">
                              {unit.primary_kv_options.join(", ")} kV{unit.primary_config ? ` ${unit.primary_config}` : ""} to{" "}
                              {unit.secondary_v ? `${unit.secondary_v} V` : "unlisted secondary voltage"}
                            </p>
                            <p className="result-meta">
                              {unit.dealer}
                              {highlights.map((part) => (
                                <React.Fragment key={part}>
                                  {", "}
                                  <span className={part.startsWith("Stock ") ? "font-mono" : undefined}>{part}</span>
                                </React.Fragment>
                              ))}
                            </p>
                            {needsReview && (
                              <ul className="review-checklist">
                                {(unit.engineering_flags.length ? unit.engineering_flags : ["Confirm engineering fit"]).map((flag) => (
                                  <li key={flag}>{flag}</li>
                                ))}
                              </ul>
                            )}
                          </div>
                          <div className="result-source">
                            <strong>{unit.quantity_available === null ? "Check stock" : `${unit.quantity_available} in stock`}</strong>
                            {checked && <span>{checked[0].toUpperCase() + checked.slice(1)}</span>}
                          </div>
                          <div className="result-actions">
                            <button
                              type="button"
                              className="ui-button result-request result-request--primary"
                              onClick={() =>
                                openInquiryModal(unit, searchedSpec, {
                                  origin: "search",
                                  bomIdx: matchedBomItem?.idx ?? null,
                                  oemMedianWeeks: visibleMatch.oem_median_weeks,
                                  leadTimeSampleCount: visibleMatch.lead_time_sample_count,
                                  quotedOem: matchedBomItem?.item.quoted_oem ?? null,
                                  quotedLeadTimeWeeks: matchedBomItem?.item.quoted_lead_time_weeks ?? null,
                                })
                              }
                            >
                              Check price & stock
                            </button>
                            <div className="result-utility-actions">
                              <button
                                type="button"
                                className="ui-button ui-button--quiet"
                                onClick={() =>
                                  void copyBriefText(
                                    copyKey,
                                    buildSingleSwapBriefText({
                                      spec: searchedSpec,
                                      unit,
                                      oemMedianWeeks: visibleMatch.oem_median_weeks,
                                      leadTimeSampleCount: visibleMatch.lead_time_sample_count,
                                      quotedOem: matchedBomItem?.item.quoted_oem ?? null,
                                      quotedLeadTimeWeeks: matchedBomItem?.item.quoted_lead_time_weeks ?? null,
                                    })
                                  )
                                }
                              >
                                {copiedKey === copyKey ? "Copied" : "Copy brief"}
                              </button>
                              {compareControl(unit, searchedSpec)}
                              <button
                                type="button"
                                className="ui-button ui-button--quiet result-listing"
                                aria-haspopup="dialog"
                                aria-label={`Details for ${unit.kva.toLocaleString()} kVA transformer, stock ${unit.stock_id}`}
                                onClick={() => setInventoryUnit(unit)}
                              >
                                Details
                              </button>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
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
                <div className="inventory-header-actions">
                  <button
                    type="button"
                    className="ui-button ui-button--secondary"
                    onClick={openSurplusModal}
                  >
                    List surplus
                  </button>
                  <label className="inventory-filter">
                    <span>Supplier</span>
                    <select className="form-control" value={dealerFilter} onChange={(event) => setDealerFilter(event.target.value)}>
                      <option value="all">All suppliers</option>
                      {dealers.map((dealer) => (
                        <option key={dealer} value={dealer}>{dealer}</option>
                      ))}
                    </select>
                  </label>
                </div>
              </header>
              {filteredInventory.length ? (
                <ul className="inventory-list" aria-label="Transformer listings">
                  {filteredInventory.map((unit) => {
                    const spec = getInventorySpec(unit);
                    const condLabel = formatConditionLabel(unit.condition);
                    const supplierDetail = [condLabel, unit.quantity_available != null && `${unit.quantity_available} listed`]
                      .filter(Boolean)
                      .join(", ");
                    const showStockId = (repeatedInventoryRows.get(inventoryRowSignature(unit)) ?? 0) > 1;
                    return (
                      <li key={unit._id} className="inventory-row">
                        <div className="inventory-equipment">
                          <button
                            type="button"
                            className="inventory-part"
                            aria-haspopup="dialog"
                            aria-label={`Details for ${unit.kva.toLocaleString()} kVA transformer, stock ${unit.stock_id}`}
                            onClick={() => setInventoryUnit(unit)}
                          >
                            <span className="font-mono">{unit.kva.toLocaleString()} kVA</span>
                          </button>
                          <p className="inventory-voltages">
                            {unit.primary_kv_options.join(", ") || "Unlisted"} kV to {unit.secondary_v ? `${unit.secondary_v} V` : "unlisted secondary"}
                          </p>
                        </div>
                        <div className="inventory-supplier">
                          <span>{unit.dealer}</span>
                          {supplierDetail && <small>{supplierDetail}</small>}
                          {showStockId && <small className="font-mono">{unit.stock_id}</small>}
                        </div>
                        <button
                          type="button"
                          className="ui-button ui-button--secondary inventory-action"
                          disabled={!spec}
                          aria-label={`Find alternatives for ${unit.kva.toLocaleString()} kVA transformer, stock ${unit.stock_id}`}
                          onClick={() => {
                            if (!spec) return;
                            setSelectedBomIdx(null);
                            void applySpecAndMatch(spec, unit._id, null);
                          }}
                        >
                          Find alternatives
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="inventory-empty">
                  {bootstrapState === "loading" ? "Loading inventory…" : bootstrapState === "failed" ? "Inventory unavailable." : "No inventory for this supplier."}
                </p>
              )}
            </section>
          )}

          {activeTab === "inquiries" && (
            <InquiryLedger
              inquiries={savedInquiries}
              onUpdated={(updated) => {
                setSavedInquiries((previous) => previous.map((item) => (item._id === updated._id ? updated : item)));
              }}
              onFindAlternatives={(inquiry) => {
                const spec = inquiry.requested_spec;
                const config = spec.primary_config;
                setSelectedBomIdx(null);
                void applySpecAndMatch(
                  { ...spec, primary_config: config === "delta" || config === "wye" ? config : "any" },
                  inquiry.unit_id,
                  null
                );
              }}
            />
          )}
        </main>

        {comparison.units.length > 0 && (
          <aside className="comparison-tray" aria-label="Selected transformers">
            <span role="status">{comparison.units.length} of 2 selected</span>
            <button type="button" className="ui-button ui-button--quiet" onClick={() => setComparison(EMPTY_COMPARISON)}>
              Clear
            </button>
            <button
              type="button"
              className="ui-button ui-button--primary"
              disabled={comparison.units.length < 2}
              onClick={() => comparisonDialogRef.current?.showModal()}
            >
              Compare
            </button>
          </aside>
        )}

        <ComparisonPanel
          units={comparison.units}
          baseline={comparison.baseline}
          copied={copiedKey === "comparison"}
          dialogRef={comparisonDialogRef}
          onRemove={(id) => {
            const unit = comparison.units.find((candidate) => candidate._id === id);
            if (!unit) return;
            comparisonDialogRef.current?.close();
            toggleComparison(unit, null);
          }}
          onRequest={(id) => {
            const unit = comparison.units.find((candidate) => candidate._id === id);
            if (!unit) return;
            const spec = comparison.baseline ?? getInventorySpec(unit);
            if (!spec) return;
            const fromSearchBaseline = Boolean(comparison.baseline);
            comparisonDialogRef.current?.close();
            openInquiryModal(unit, spec, {
              origin: "comparison",
              bomIdx: null,
              oemMedianWeeks: fromSearchBaseline ? comparison.oemMedianWeeks : null,
              leadTimeSampleCount: fromSearchBaseline ? comparison.leadTimeSampleCount : 0,
              quotedOem: fromSearchBaseline ? comparison.quotedOem : null,
              quotedLeadTimeWeeks: fromSearchBaseline ? comparison.quotedLeadTimeWeeks : null,
            });
          }}
          onCopyBrief={() =>
            void copyBriefText(
              "comparison",
              buildComparisonBriefText({
                baseline: comparison.baseline,
                units: comparison.units,
                oemMedianWeeks: comparison.oemMedianWeeks,
                leadTimeSampleCount: comparison.leadTimeSampleCount,
                quotedOem: comparison.quotedOem,
                quotedLeadTimeWeeks: comparison.quotedLeadTimeWeeks,
              })
            )
          }
          onPrintBrief={() =>
            requestPrintBrief({
              kind: "comparison",
              spec: comparison.baseline,
              units: comparison.units,
              oemMedianWeeks: comparison.oemMedianWeeks,
              leadTimeSampleCount: comparison.leadTimeSampleCount,
              quotedOem: comparison.quotedOem,
              quotedLeadTimeWeeks: comparison.quotedLeadTimeWeeks,
            })
          }
          canRequest={(id) => {
            const unit = comparison.units.find((candidate) => candidate._id === id);
            return Boolean(unit && (comparison.baseline || getInventorySpec(unit)) && unit.quantity_available !== 0);
          }}
        />

        <dialog
          ref={inventoryDialogRef}
          className="inquiry-sheet inventory-detail"
          aria-labelledby="inventory-detail-heading"
          onClick={(event) => {
            if (event.target === event.currentTarget) inventoryDialogRef.current?.close();
          }}
          onClose={() => setInventoryUnit(null)}
        >
          {inventoryUnit && (
            <>
              <header className="inquiry-header">
                <div>
                  <h2 id="inventory-detail-heading">{inventoryUnit.kva.toLocaleString()} kVA transformer</h2>
                  <p>{inventoryUnit.dealer}</p>
                </div>
                <button
                  type="button"
                  autoFocus
                  className="ui-button ui-button--secondary"
                  aria-label="Close part details"
                  onClick={() => inventoryDialogRef.current?.close()}
                >
                  ×
                </button>
              </header>
              <div className="inventory-detail-body">
                {inventoryIndex >= 0 && (
                  <nav className="inventory-inspector-nav" aria-label="Browse supplier inventory">
                    <button
                      type="button"
                      className="ui-button ui-button--quiet"
                      disabled={inventoryIndex <= 0}
                      onClick={() => setInventoryUnit(filteredInventory[inventoryIndex - 1])}
                    >
                      Previous
                    </button>
                    <span role="status">{inventoryIndex + 1} of {filteredInventory.length}</span>
                    <button
                      type="button"
                      className="ui-button ui-button--quiet"
                      disabled={inventoryIndex < 0 || inventoryIndex >= filteredInventory.length - 1}
                      onClick={() => setInventoryUnit(filteredInventory[inventoryIndex + 1])}
                    >
                      Next
                    </button>
                  </nav>
                )}
                <dl className="inventory-detail-specs">
                  <div><dt>Stock ID</dt><dd className="font-mono">{inventoryUnit.stock_id}</dd></div>
                  <div>
                    <dt>Primary</dt>
                    <dd className="font-mono">
                      {inventoryUnit.primary_kv_options.length
                        ? `${inventoryUnit.primary_kv_options.join(", ")} kV${inventoryUnit.primary_config ? ` ${inventoryUnit.primary_config}` : ""}`
                        : "—"}
                    </dd>
                  </div>
                  <div><dt>Secondary</dt><dd className="font-mono">{inventoryUnit.secondary_v ? `${inventoryUnit.secondary_v} V` : "—"}</dd></div>
                  <div><dt>Phase</dt><dd>{inventoryUnit.phase ?? "—"}</dd></div>
                  {inventoryUnit.condition && (
                    <div><dt>Condition</dt><dd>{formatConditionLabel(inventoryUnit.condition)}</dd></div>
                  )}
                  {inventoryUnit.manufacturer && <div><dt>Manufacturer</dt><dd>{inventoryUnit.manufacturer}</dd></div>}
                  {inventoryUnit.feed_type && <div><dt>Feed type</dt><dd>{inventoryUnit.feed_type}</dd></div>}
                  <div>
                    <dt>Availability</dt>
                    <dd>
                      {inventoryUnit.quantity_available === null ? "Quantity unconfirmed" : `${inventoryUnit.quantity_available} listed`}
                      {formatVerifiedAgo(inventoryUnit.scraped_at) ? `, ${formatVerifiedAgo(inventoryUnit.scraped_at)}` : ""}
                    </dd>
                  </div>
                </dl>
                {!getInventorySpec(inventoryUnit) && (
                  <p className="inventory-detail-note">Confirm missing electrical specs with Shunt before quoting.</p>
                )}
                <footer className="inquiry-footer">
                  {compareControl(inventoryUnit, null)}
                  <button
                    type="button"
                    className="ui-button ui-button--primary"
                    disabled={!getInventorySpec(inventoryUnit)}
                    onClick={() => {
                      const spec = getInventorySpec(inventoryUnit);
                      if (!spec) return;
                      inventoryDialogRef.current?.close();
                      openInquiryModal(inventoryUnit, spec, {
                        origin: "inventory",
                        bomIdx: null,
                        oemMedianWeeks: null,
                        leadTimeSampleCount: 0,
                        quotedOem: null,
                        quotedLeadTimeWeeks: null,
                      });
                    }}
                  >
                    Check price & stock
                  </button>
                </footer>
              </div>
            </>
          )}
        </dialog>

        <dialog
          ref={inquiryDialogRef}
          className="inquiry-sheet"
          aria-labelledby="inquiry-title"
          onClick={(event) => {
            if (event.target === event.currentTarget) closeInquiry();
          }}
          onCancel={(event) => {
            event.preventDefault();
            closeInquiry();
          }}
          onClose={(event) => {
            delete event.currentTarget.dataset.closing;
            setInquiryUnit(null);
            setInquiryContext(null);
            setInquiryFeedback(null);
          }}
        >
          {inquiryUnit && (
            <>
              <header className="inquiry-header">
                <div>
                  <h2 id="inquiry-title">Check price & stock</h2>
                  <p>{inquiryUnit.dealer}, stock {inquiryUnit.stock_id}</p>
                </div>
                <button type="button" autoFocus className="ui-button ui-button--secondary" aria-label="Close quote request" onClick={closeInquiry}>
                  ×
                </button>
              </header>
              <form className="inquiry-form" onSubmit={handleInquirySubmit}>
                <div className="inquiry-summary">
                  <p>
                    <strong>Requested:</strong> <span className="font-mono">{formatSpecLine(inquirySpec)}</span>
                  </p>
                  {inquiryContext?.oemMedianWeeks !== null && inquiryContext?.oemMedianWeeks !== undefined && (
                    <p>
                      <strong>OEM benchmark:</strong> {inquiryContext.oemMedianWeeks} wks ({inquiryContext.leadTimeSampleCount}{" "}
                      {inquiryContext.leadTimeSampleCount === 1 ? "sample" : "samples"})
                    </p>
                  )}
                  {inquiryChecks.length > 0 && <p className="inquiry-summary-flag">{inquiryChecks.join("; ")}</p>}
                </div>

                <label className="form-field">Work email
                  <input className="form-control" type="email" required value={buyerEmail} onChange={(e) => setBuyerEmail(e.target.value)} autoComplete="email" />
                </label>
                <label className="form-field">Company
                  <input className="form-control" required value={buyerCompany} onChange={(e) => setBuyerCompany(e.target.value)} autoComplete="organization" />
                </label>
                <div className="surplus-grid">
                  <label className="form-field">Jobsite ZIP or city (optional)
                    <input
                      className="form-control"
                      placeholder="e.g. 98837"
                      maxLength={80}
                      value={jobsiteZip}
                      onChange={(e) => setJobsiteZip(e.target.value)}
                      autoComplete="postal-code"
                    />
                  </label>
                  <label className="form-field">Needed by (optional)
                    <input
                      className="form-control"
                      type="date"
                      min={new Date().toLocaleDateString("en-CA")}
                      value={neededByDate}
                      onChange={(e) => setNeededByDate(e.target.value)}
                    />
                  </label>
                </div>

                {inquiryFeedback && (
                  <p
                    className={inquiryFeedback.type === "success" ? "feedback feedback--positive result-feedback" : "feedback feedback--error"}
                    role={inquiryFeedback.type === "success" ? "status" : "alert"}
                  >
                    {inquiryFeedback.text}
                  </p>
                )}

                {inquiryFeedback?.type !== "success" && (
                  <p className="inquiry-honesty-note">Shunt confirms live availability, unit price, and freight with the dealer.</p>
                )}

                <div className="inquiry-footer">
                  {inquiryFeedback?.type === "success" ? (
                    <>
                      <button
                        type="button"
                        className="ui-button ui-button--secondary"
                        onClick={() => {
                          const text = buildSingleSwapBriefText({
                            spec: inquirySpec,
                            unit: inquiryUnit,
                            oemMedianWeeks: inquiryContext?.oemMedianWeeks ?? null,
                            leadTimeSampleCount: inquiryContext?.leadTimeSampleCount ?? 0,
                            quotedOem: inquiryContext?.quotedOem ?? null,
                            quotedLeadTimeWeeks: inquiryContext?.quotedLeadTimeWeeks ?? null,
                          });
                          void copyBriefText("inquiry", text);
                        }}
                      >
                        {copiedKey === "inquiry" ? "Copied" : "Copy brief"}
                      </button>
                      <button
                        type="button"
                        className="ui-button ui-button--primary"
                        onClick={() => {
                          inquiryDialogRef.current?.close();
                          setActiveTab("inquiries");
                        }}
                      >
                        View inquiries
                      </button>
                    </>
                  ) : (
                    <button type="submit" className="ui-button ui-button--primary state-progress" aria-busy={isSubmittingInquiry} disabled={isSubmittingInquiry}>
                      {isSubmittingInquiry ? "Sending…" : "Get price & stock"}
                    </button>
                  )}
                </div>
              </form>
            </>
          )}
        </dialog>

        <dialog
          ref={surplusDialogRef}
          className="inquiry-sheet surplus-sheet"
          aria-labelledby="surplus-title"
          onClick={(event) => {
            if (event.target === event.currentTarget) closeSurplus();
          }}
        >
          <header className="inquiry-header">
            <div>
              <h2 id="surplus-title">List surplus unit</h2>
              <p>Get buyer inquiries for idle transformers.</p>
            </div>
            <button type="button" autoFocus className="ui-button ui-button--secondary" aria-label="Close surplus form" onClick={closeSurplus}>
              ×
            </button>
          </header>
          <form className="inquiry-form" onSubmit={handleSurplusSubmit}>
            {surplusFeedback?.type === "success" ? (
              <>
                <p className="feedback feedback--positive result-feedback" role="status">
                  {surplusFeedback.text}
                </p>
                <div className="inquiry-footer">
                  <button type="button" className="ui-button ui-button--secondary" onClick={() => setSurplusFeedback(null)}>
                    List another
                  </button>
                  <button type="button" className="ui-button ui-button--primary" onClick={closeSurplus}>
                    Done
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="surplus-grid">
                  <label className="form-field">Capacity (kVA)
                    <select className="form-control" value={surplusKva} onChange={(e) => setSurplusKva(Number(e.target.value))}>
                      {KVA_OPTIONS.map((value) => (
                        <option key={value} value={value}>{value.toLocaleString()}</option>
                      ))}
                    </select>
                  </label>
                  <label className="form-field">Primary (kV)
                    <select className="form-control" value={surplusPrimaryKv} onChange={(e) => setSurplusPrimaryKv(Number(e.target.value))}>
                      {PRIMARY_KV_OPTIONS.map((value) => (
                        <option key={value} value={value}>{value}</option>
                      ))}
                    </select>
                  </label>
                  <label className="form-field">Secondary (V)
                    <select className="form-control" value={surplusSecondaryV} onChange={(e) => setSurplusSecondaryV(e.target.value)}>
                      {SECONDARY_V_OPTIONS.map((value) => (
                        <option key={value} value={value}>{value}</option>
                      ))}
                    </select>
                  </label>
                  <label className="form-field">Phase
                    <select className="form-control" value={surplusPhase} onChange={(e) => setSurplusPhase(Number(e.target.value))}>
                      <option value={3}>Three-phase</option>
                      <option value={1}>Single-phase</option>
                    </select>
                  </label>
                  <label className="form-field">Condition
                    <select
                      className="form-control"
                      value={surplusCondition}
                      onChange={(e) => setSurplusCondition(e.target.value as "new_surplus" | "remanufactured" | "used")}
                    >
                      <option value="new_surplus">New surplus</option>
                      <option value="remanufactured">Remanufactured</option>
                      <option value="used">Used</option>
                    </select>
                  </label>
                  <label className="form-field">Asking price ($ USD, optional)
                    <input
                      className="form-control"
                      type="number"
                      min={100}
                      max={10000000}
                      step={1}
                      placeholder="Optional"
                      value={surplusPriceUsd}
                      onChange={(e) => setSurplusPriceUsd(e.target.value)}
                    />
                  </label>
                </div>
                <label className="form-field">City & state (or ZIP)
                  <input
                    className="form-control"
                    required
                    minLength={2}
                    maxLength={80}
                    placeholder="e.g. Houston, TX"
                    value={surplusLocation}
                    onChange={(e) => setSurplusLocation(e.target.value)}
                  />
                </label>
                <label className="form-field">Notes (optional)
                  <textarea
                    className="form-control"
                    rows={1}
                    maxLength={500}
                    placeholder="Manufacturer, feed type, fluid, or shipping readiness"
                    value={surplusNotes}
                    onChange={(e) => setSurplusNotes(e.target.value)}
                  />
                </label>
                <label className="form-field">Work email
                  <input
                    className="form-control"
                    type="email"
                    required
                    maxLength={160}
                    autoComplete="email"
                    value={sellerEmail}
                    onChange={(e) => setSellerEmail(e.target.value)}
                  />
                </label>
                <label className="form-field">Company
                  <input
                    className="form-control"
                    required
                    maxLength={160}
                    autoComplete="organization"
                    value={sellerCompany}
                    onChange={(e) => setSellerCompany(e.target.value)}
                  />
                </label>

                {surplusFeedback?.type === "error" && (
                  <p className="feedback feedback--error" role="alert">
                    {surplusFeedback.text}
                  </p>
                )}

                <p className="inquiry-honesty-note">Submits idle stock privately to Shunt. No automatic public posting.</p>

                <div className="inquiry-footer">
                  <button type="submit" className="ui-button ui-button--primary state-progress" aria-busy={isSubmittingSurplus} disabled={isSubmittingSurplus}>
                    {isSubmittingSurplus ? "Submitting…" : "Submit surplus unit"}
                  </button>
                </div>
              </>
            )}
          </form>
        </dialog>
      </div>

      <section className="print-brief" aria-hidden="true">
        {printBriefData && (
          <div className="print-brief-doc">
            <header className="print-brief-header">
              <h1>Shunt Engineering Swap Brief</h1>
              <p>Generated {shortDate(new Date().toISOString())}</p>
            </header>
            {printBriefData.spec && (
              <div className="print-brief-section">
                <h2>Requested specification</h2>
                <p className="font-mono">{formatSpecLine(printBriefData.spec)}</p>
                {printBriefData.oemMedianWeeks !== null && (
                  <p>
                    OEM benchmark: {printBriefData.oemMedianWeeks} wks ({printBriefData.leadTimeSampleCount}{" "}
                    {printBriefData.leadTimeSampleCount === 1 ? "sample" : "samples"})
                  </p>
                )}
                {printBriefData.quotedLeadTimeWeeks !== null && (
                  <p>
                    Your quote: {printBriefData.quotedLeadTimeWeeks} wks
                    {printBriefData.quotedOem ? ` (${printBriefData.quotedOem})` : ""}
                  </p>
                )}
              </div>
            )}
            <div className="print-brief-section">
              <h2>Candidate {printBriefData.units.length === 1 ? "listing" : "listings"}</h2>
              {printBriefData.units.map((unit) => {
                const highlights = formatUnitHighlights(unit);
                const checked = formatVerifiedAgo(unit.scraped_at);
                return (
                  <article key={unit._id} className="print-brief-card">
                    <h3>{unit.dealer} ({unit.stock_id})</h3>
                    <p className="font-mono">
                      {unit.kva.toLocaleString()} kVA, {unit.primary_kv_options.join(", ")} kV
                      {unit.primary_config ? ` ${unit.primary_config}` : ""} to {unit.secondary_v ?? "—"} V,{" "}
                      {unit.phase ? `${unit.phase}-phase` : "phase —"}
                    </p>
                    {highlights.length > 0 && <p>{highlights.join(", ")}</p>}
                    <p>
                      Availability: {unit.quantity_available === null ? "—" : `${unit.quantity_available} listed`}
                      {checked ? `, ${checked}` : ""}
                    </p>
                    {unit.engineering_flags && unit.engineering_flags.length > 0 && (
                      <p>Checks: {unit.engineering_flags.join("; ")}</p>
                    )}
                  </article>
                );
              })}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
