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


def is_placeholder_anthropic_key(key: Optional[str]) -> bool:
    return not key or key.strip() == "" or key.strip() == "sk-ant-..." or "..." in key


def parse_primary_kv_options(hv_text: str) -> list[float]:
    options: list[float] = []
    # Check explicit kV values first (e.g. "13.8 kV", "4.16 kV", "12.47 kV")
    for m in re.finditer(r"(\d+(?:\.\d+)?)\s*kV\b", hv_text, re.IGNORECASE):
        val = float(m.group(1))
        if val not in options:
            options.append(val)
    if options:
        return options

    # Otherwise check voltage numbers like "14400 Delta", "24,940Y/14,400 V", "13200GRDY/7620"
    for m in re.finditer(r"(\d[\d,]{2,5})", hv_text):
        raw_num = int(m.group(1).replace(",", ""))
        if raw_num >= 1000:
            kv = round(raw_num / 1000.0, 2)
            # Keep phase-to-phase primary voltages (skip 7.62 / 2.4 line-to-ground secondary legs when paired)
            if kv not in options:
                options.append(kv)

    # If paired like [24.94, 14.4] or [13.2, 7.62], keep all extracted kV ratings or primary
    if len(options) > 1 and 7.62 in options and 13.2 in options:
        options = [v for v in options if v != 7.62]
    if len(options) > 1 and 2.4 in options and 4.16 in options:
        options = [v for v in options if v != 2.4]
    return options


def standardize_secondary_v(lv_text: str) -> Optional[str]:
    clean = lv_text.replace("V", "").replace("v", "").strip()
    if re.search(r"480\s*Y\s*/\s*277", clean, re.IGNORECASE):
        return "480Y/277"
    if re.search(r"208\s*Y\s*/\s*120", clean, re.IGNORECASE):
        return "208Y/120"
    if re.search(r"240\s*/\s*120|120\s*/\s*240", clean, re.IGNORECASE):
        return "240/120"
    if re.search(r"4\.?160?\s*Y\s*/\s*2\.?4", clean, re.IGNORECASE):
        return "4160Y/2400"
    if re.search(r"\b480\b", clean):
        return "480"
    if re.search(r"4\.16\s*k", lv_text, re.IGNORECASE):
        return "4160"
    return clean if clean else None


def normalize_listing_local(listing: dict) -> Optional[dict]:
    raw_text = listing.get("raw_text", "")

    # Stock ID
    stock_id = None
    m_stock = re.search(r"Stock\s*#:\s*([^|]+)", raw_text, re.IGNORECASE)
    if m_stock:
        candidate = m_stock.group(1).strip()
        if candidate.lower() != "available on request":
            stock_id = candidate
    else:
        m_id = re.search(r"\bID\s+([^|]+)", raw_text)
        if m_id:
            stock_id = m_id.group(1).strip()

    # kVA
    kva = None
    m_mva = re.search(r"(\d+(?:\.\d+)?)\s*MVA\b", raw_text, re.IGNORECASE)
    if m_mva:
        kva = int(round(float(m_mva.group(1)) * 1000))
    else:
        m_kva = re.search(r"([\d,]+)(?:/[\d,]+)?\s*kVA\b", raw_text, re.IGNORECASE)
        if m_kva:
            kva = int(m_kva.group(1).replace(",", ""))

    # Primary HV section
    hv_text = ""
    m_hv = re.search(r"Primary\s*\(HV\):\s*([^|]+)", raw_text, re.IGNORECASE)
    if m_hv:
        hv_text = m_hv.group(1).strip()
    else:
        m_hv2 = re.search(r"High-side voltage\s*\|\s*([^|]+)", raw_text, re.IGNORECASE)
        if m_hv2:
            hv_text = m_hv2.group(1).strip()

    primary_kv_options = parse_primary_kv_options(hv_text)
    primary_config: Optional[Literal["delta", "wye"]] = None
    if re.search(r"\bdelta\b", hv_text, re.IGNORECASE):
        primary_config = "delta"
    elif re.search(r"\bwye\b|grdy|\d+y\b", hv_text, re.IGNORECASE):
        primary_config = "wye"

    # Secondary LV section
    lv_text = ""
    m_lv = re.search(r"Secondary\s*\(LV\):\s*([^|]+)", raw_text, re.IGNORECASE)
    if m_lv:
        lv_text = m_lv.group(1).strip()
    else:
        m_lv2 = re.search(r"Low-side voltage\s*\|\s*([^|]+)", raw_text, re.IGNORECASE)
        if m_lv2:
            lv_text = m_lv2.group(1).strip()
    secondary_v = standardize_secondary_v(lv_text)

    # Phase
    phase: Optional[Literal[1, 3]] = None
    if re.search(r"single[-\s]?phase|1[-\s]?ph", raw_text, re.IGNORECASE):
        phase = 1
    elif re.search(r"three[-\s]?phase|3[-\s]?ph|pad-?mounted|480y/277|208y/120|delta", raw_text, re.IGNORECASE):
        phase = 3

    # Feed type
    feed_type: Optional[Literal["loop", "radial"]] = None
    if re.search(r"loop\s*feed", raw_text, re.IGNORECASE):
        feed_type = "loop"
    elif re.search(r"radial\s*feed", raw_text, re.IGNORECASE):
        feed_type = "radial"

    # Fluid
    fluid: Optional[Literal["mineral_oil", "FR3", "dry"]] = None
    if re.search(r"\bFR3\b", raw_text, re.IGNORECASE):
        fluid = "FR3"
    elif re.search(r"\bdry\b", raw_text, re.IGNORECASE):
        fluid = "dry"
    elif re.search(r"mineral\s*oil", raw_text, re.IGNORECASE):
        fluid = "mineral_oil"

    # Condition
    condition: Optional[Literal["new_surplus", "remanufactured", "used"]] = None
    if re.search(r"new\s*&\s*unused|new\s*surplus|\bnew\b", raw_text, re.IGNORECASE):
        condition = "new_surplus"
    elif re.search(r"remanufactured|reconditioned", raw_text, re.IGNORECASE):
        condition = "remanufactured"
    elif re.search(r"\bused\b", raw_text, re.IGNORECASE):
        condition = "used"

    # Manufacturer
    manufacturer = None
    for oem in ["QXG Technology", "ABB", "Schneider", "Eaton", "Hitachi", "CORE Transformers", "GE", "Siemens"]:
        if re.search(rf"\b{re.escape(oem)}\b", raw_text, re.IGNORECASE):
            manufacturer = "Schneider" if oem.lower() == "schneider" else oem
            break

    # Quantity
    quantity_available = None
    m_qty = re.search(r"(?:Avail\.?:|Listed quantity\s*\|)\s*(\d+)", raw_text, re.IGNORECASE)
    if m_qty:
        quantity_available = int(m_qty.group(1))

    title = None
    if kva:
        kv_label = f"{primary_kv_options[0]}kV" if primary_kv_options else ""
        sec_label = f"to {secondary_v}" if secondary_v else ""
        title = f"{kva} kVA Padmount Transformer - {kv_label} {sec_label}".strip()

    spec = TransformerSpec.model_validate(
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
            "quantity_available": quantity_available,
        }
    )

    if spec.kva is None or len(spec.primary_kv_options) == 0:
        return None

    # Enforce v1 wedge: Three-Phase Pad-Mount Distribution Transformers (500 kVA to 5 MVA)
    if spec.phase != 3 or spec.kva < 500 or spec.kva > 5000:
        return None
    if re.search(r"mobile\s+substation|pole-?mount", raw_text, re.IGNORECASE):
        return None

    record = spec.model_dump()
    record["dealer"] = listing["dealer"]
    record["source_url"] = listing["source_url"]
    return record


def normalize_listing_claude(client: anthropic.Anthropic, listing: dict) -> Optional[dict]:
    response = client.messages.create(
        model=CLAUDE_MODEL,
        max_tokens=1024,
        temperature=0,
        system=RECORD_TRANSFORMER_SPEC_SYSTEM_PROMPT,
        tools=[RECORD_TRANSFORMER_SPEC_TOOL],
        tool_choice={"type": "tool", "name": "record_transformer_spec"},
        messages=[
            {
                "role": "user",
                "content": (
                    f"Dealer: {listing['dealer']}\n"
                    f"Source URL: {listing['source_url']}\n"
                    f"Listing text:\n{listing['raw_text']}"
                ),
            }
        ],
    )

    tool_block = next(
        (block for block in response.content if block.type == "tool_use" and block.name == "record_transformer_spec"),
        None,
    )
    if tool_block is None:
        return None

    spec = TransformerSpec.model_validate(tool_block.input)
    if spec.kva is None or len(spec.primary_kv_options) == 0:
        return None

    # Enforce v1 wedge: Three-Phase Pad-Mount Distribution Transformers (500 kVA to 5 MVA)
    if spec.phase != 3 or spec.kva < 500 or spec.kva > 5000:
        return None
    if re.search(r"mobile\s+substation|pole-?mount", listing.get("raw_text", ""), re.IGNORECASE):
        return None

    # Enforce v1 wedge: Three-Phase Pad-Mount Distribution Transformers (500 kVA to 5 MVA)
    if spec.phase != 3 or spec.kva < 500 or spec.kva > 5000:
        return None
    if re.search(r"mobile\s+substation|pole-?mount", raw_text, re.IGNORECASE):
        return None

    record = spec.model_dump()
    record["dealer"] = listing["dealer"]
    record["source_url"] = listing["source_url"]
    return record


def main() -> None:
    if not RAW_INPUT_PATH.exists():
        raise FileNotFoundError(f"Missing {RAW_INPUT_PATH}. Run scrape.py first.")

    raw_listings = json.loads(RAW_INPUT_PATH.read_text(encoding="utf-8"))
    api_key = os.getenv("ANTHROPIC_API_KEY")
    use_local = is_placeholder_anthropic_key(api_key)

    if use_local:
        print("ANTHROPIC_API_KEY not configured; using free local deterministic normalizer.")
        client = None
    else:
        client = anthropic.Anthropic(api_key=api_key)

    normalized_units: list[dict] = []
    for idx, listing in enumerate(raw_listings, start=1):
        try:
            unit = (
                normalize_listing_local(listing)
                if use_local
                else normalize_listing_claude(client, listing)
            )
            if unit is not None:
                normalized_units.append(unit)
                print(f"[{idx}/{len(raw_listings)}] Normalized {unit.get('kva')} kVA ({unit.get('dealer')})")
            else:
                print(f"[{idx}/{len(raw_listings)}] Filtered out (missing kVA or primary kV)")
        except Exception as exc:
            print(f"[{idx}/{len(raw_listings)}] Error normalizing listing: {exc}")

    NORMALIZED_OUTPUT_PATH.write_text(json.dumps(normalized_units, indent=2), encoding="utf-8")
    print(f"Saved {len(normalized_units)} normalized units to {NORMALIZED_OUTPUT_PATH}")


if __name__ == "__main__":
    main()
