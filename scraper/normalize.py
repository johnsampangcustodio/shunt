import asyncio
import json
import os
import re
from pathlib import Path
from typing import Literal, Optional

import anthropic
from dotenv import load_dotenv
from pydantic import BaseModel, Field

from prompts import (
    CLAUDE_MODEL,
    RECORD_TRANSFORMER_SPEC_SYSTEM_PROMPT,
    RECORD_TRANSFORMER_SPEC_TOOL,
)

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")

RAW_INPUT_PATH = BASE_DIR / "raw_listings.json"
NORMALIZED_OUTPUT_PATH = BASE_DIR / "normalized_units.json"
CONCURRENCY_LIMIT = 5


class TransformerSpec(BaseModel):
    stock_id: Optional[str] = None
    title: Optional[str] = None
    kva: Optional[int] = None
    primary_kv_options: list[float] = Field(default_factory=list)
    primary_config: Optional[Literal["delta", "wye"]] = None
    secondary_v: Optional[str] = None
    phase: Optional[Literal[1, 3]] = None
    feed_type: Optional[Literal["loop", "radial"]] = None
    fluid: Optional[Literal["mineral_oil", "FR3", "dry"]] = None
    condition: Optional[Literal["new_surplus", "remanufactured", "used"]] = None
    manufacturer: Optional[str] = None
    quantity_available: Optional[int] = None


def is_placeholder_key(key: Optional[str]) -> bool:
    return not key or key.strip() in ("", "sk-ant-...") or "..." in key


def parse_primary_kv_options(hv_text: str) -> list[float]:
    options = [float(m.group(1)) for m in re.finditer(r"(\d+(?:\.\d+)?)\s*kV\b", hv_text, re.IGNORECASE)]
    if options:
        return list(dict.fromkeys(options))

    for m in re.finditer(r"(\d[\d,]{2,5})", hv_text):
        raw_num = int(m.group(1).replace(",", ""))
        if raw_num >= 1000:
            kv = round(raw_num / 1000.0, 2)
            if kv not in options:
                options.append(kv)

    if len(options) > 1 and 7.62 in options and 13.2 in options:
        options = [v for v in options if v != 7.62]
    if len(options) > 1 and 2.4 in options and 4.16 in options:
        options = [v for v in options if v != 2.4]
    return options


def standardize_secondary_v(lv_text: str) -> Optional[str]:
    clean = re.sub(r"[Vv]", "", lv_text).strip()
    patterns = [
        (r"480\s*Y\s*/\s*277", "480Y/277"),
        (r"208\s*Y\s*/\s*120", "208Y/120"),
        (r"240\s*/\s*120|120\s*/\s*240", "240/120"),
        (r"4\.?160?\s*Y\s*/\s*2\.?4", "4160Y/2400"),
        (r"\b480\b", "480"),
    ]
    for pat, label in patterns:
        if re.search(pat, clean, re.IGNORECASE):
            return label
    return "4160" if re.search(r"4\.16\s*k", lv_text, re.IGNORECASE) else (clean or None)


def validate_wedge_record(data: dict, listing: dict) -> Optional[dict]:
    spec = TransformerSpec.model_validate(data)
    if spec.kva is None or not spec.primary_kv_options:
        return None
    if spec.phase != 3 or not (500 <= spec.kva <= 5000):
        return None
    if re.search(r"mobile\s+substation|pole-?mount", listing.get("raw_text", ""), re.IGNORECASE):
        return None
    return {**spec.model_dump(), "dealer": listing["dealer"], "source_url": listing["source_url"]}


def normalize_listing_local(listing: dict) -> Optional[dict]:
    raw = listing.get("raw_text", "")

    m_stock = re.search(r"(?:Stock\s*#:|ID\s+)\s*([^|]+)", raw, re.IGNORECASE)
    stock_id = m_stock.group(1).strip() if m_stock else None
    if stock_id and stock_id.lower() == "available on request":
        stock_id = None

    m_mva = re.search(r"(\d+(?:\.\d+)?)\s*MVA\b", raw, re.IGNORECASE)
    m_kva = re.search(r"([\d,]+)(?:/[\d,]+)?\s*kVA\b", raw, re.IGNORECASE)
    kva = int(round(float(m_mva.group(1)) * 1000)) if m_mva else (int(m_kva.group(1).replace(",", "")) if m_kva else None)

    m_hv = re.search(r"(?:Primary\s*\(HV\):|High-side voltage\s*\|)\s*([^|]+)", raw, re.IGNORECASE)
    hv_text = m_hv.group(1).strip() if m_hv else ""
    primary_kv_options = parse_primary_kv_options(hv_text)
    primary_config = "delta" if re.search(r"\bdelta\b", hv_text, re.IGNORECASE) else ("wye" if re.search(r"\bwye\b|grdy|\d+y\b", hv_text, re.IGNORECASE) else None)

    m_lv = re.search(r"(?:Secondary\s*\(LV\):|Low-side voltage\s*\|)\s*([^|]+)", raw, re.IGNORECASE)
    secondary_v = standardize_secondary_v(m_lv.group(1).strip() if m_lv else "")

    phase = 1 if re.search(r"single[-\s]?phase|1[-\s]?ph", raw, re.IGNORECASE) else (3 if re.search(r"three[-\s]?phase|3[-\s]?ph|pad-?mounted|480y/277|208y/120|delta", raw, re.IGNORECASE) else None)
    feed_type = "loop" if re.search(r"loop\s*feed", raw, re.IGNORECASE) else ("radial" if re.search(r"radial\s*feed", raw, re.IGNORECASE) else None)
    fluid = "FR3" if re.search(r"\bFR3\b", raw, re.IGNORECASE) else ("dry" if re.search(r"\bdry\b", raw, re.IGNORECASE) else ("mineral_oil" if re.search(r"mineral\s*oil", raw, re.IGNORECASE) else None))
    condition = "new_surplus" if re.search(r"new\s*&\s*unused|new\s*surplus|\bnew\b", raw, re.IGNORECASE) else ("remanufactured" if re.search(r"remanufactured|reconditioned", raw, re.IGNORECASE) else ("used" if re.search(r"\bused\b", raw, re.IGNORECASE) else None))

    manufacturer = next(
        ("Schneider" if oem.lower() == "schneider" else oem for oem in ["QXG Technology", "ABB", "Schneider", "Eaton", "Hitachi", "CORE Transformers", "GE", "Siemens"] if re.search(rf"\b{re.escape(oem)}\b", raw, re.IGNORECASE)),
        None,
    )
    m_qty = re.search(r"(?:Avail\.?:|Listed quantity\s*\|)\s*(\d+)", raw, re.IGNORECASE)
    title = f"{kva} kVA Padmount Transformer - {f'{primary_kv_options[0]}kV' if primary_kv_options else ''} {f'to {secondary_v}' if secondary_v else ''}".strip() if kva else None

    return validate_wedge_record(
        {
            "stock_id": stock_id,
            "title": title,
            "kva": kva,
            "primary_kv_options": primary_kv_options,
            "primary_config": primary_config,
            "secondary_v": secondary_v,
            "phase": phase,
            "feed_type": feed_type,
            "fluid": fluid,
            "condition": condition,
            "manufacturer": manufacturer,
            "quantity_available": int(m_qty.group(1)) if m_qty else None,
        },
        listing,
    )


async def normalize_listing_claude(
    client: anthropic.AsyncAnthropic, sem: asyncio.Semaphore, listing: dict
) -> Optional[dict]:
    async with sem:
        response = await client.messages.create(
            model=CLAUDE_MODEL,
            max_tokens=1024,
            temperature=0,
            system=[{"type": "text", "text": RECORD_TRANSFORMER_SPEC_SYSTEM_PROMPT, "cache_control": {"type": "ephemeral"}}],
            tools=[RECORD_TRANSFORMER_SPEC_TOOL],
            tool_choice={"type": "tool", "name": "record_transformer_spec"},
            messages=[
                {
                    "role": "user",
                    "content": f"Dealer: {listing['dealer']}\nSource URL: {listing['source_url']}\nListing text:\n{listing['raw_text']}",
                }
            ],
        )
    tool_block = next((b for b in response.content if b.type == "tool_use" and b.name == "record_transformer_spec"), None)
    return validate_wedge_record(tool_block.input, listing) if tool_block else None


async def async_main() -> None:
    if not RAW_INPUT_PATH.exists():
        raise FileNotFoundError(f"Missing {RAW_INPUT_PATH}. Run scrape.py first.")

    raw_listings = json.loads(RAW_INPUT_PATH.read_text(encoding="utf-8"))
    api_key = os.getenv("ANTHROPIC_API_KEY")

    if is_placeholder_key(api_key):
        print("ANTHROPIC_API_KEY not configured; using free local deterministic normalizer.")
        results = [normalize_listing_local(listing) for listing in raw_listings]
    else:
        client = anthropic.AsyncAnthropic(api_key=api_key)
        sem = asyncio.Semaphore(CONCURRENCY_LIMIT)
        tasks = [normalize_listing_claude(client, sem, listing) for listing in raw_listings]
        results = await asyncio.gather(*tasks, return_exceptions=True)

    normalized_units = []
    for idx, res in enumerate(results, start=1):
        if isinstance(res, Exception):
            print(f"[{idx}/{len(raw_listings)}] Error normalizing listing: {res}")
        elif isinstance(res, dict):
            normalized_units.append(res)
    NORMALIZED_OUTPUT_PATH.write_text(json.dumps(normalized_units, indent=2), encoding="utf-8")
    print(f"Saved {len(normalized_units)}/{len(raw_listings)} in-wedge normalized units to {NORMALIZED_OUTPUT_PATH}")


if __name__ == "__main__":
    asyncio.run(async_main())
