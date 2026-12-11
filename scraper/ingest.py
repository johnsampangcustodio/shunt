import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
NORMALIZED_INPUT_PATH = BASE_DIR / "normalized_units.json"
DB_PATH = BASE_DIR.parent / "data" / "shunt_db.json"


def resolve_stock_id(unit: dict) -> str:
    stock_id = unit.get("stock_id")
    if stock_id and str(stock_id).strip():
        return str(stock_id).strip()
    fallback_seed = f"{unit.get('dealer', '')}|{unit.get('source_url', '')}|{unit.get('title', '')}"
    return "AUTO-" + hashlib.sha256(fallback_seed.encode("utf-8")).hexdigest()[:10].upper()


def main() -> None:
    if not NORMALIZED_INPUT_PATH.exists():
        raise FileNotFoundError(f"Missing {NORMALIZED_INPUT_PATH}. Run normalize.py first.")

    units = json.loads(NORMALIZED_INPUT_PATH.read_text(encoding="utf-8"))
    if not units:
        print("No normalized units to ingest.")
        return

    scraped_at = datetime.now(timezone.utc).isoformat()
    docs = [
        {**unit, "stock_id": resolve_stock_id(unit), "scraped_at": scraped_at}
        for unit in units
    ]

    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    db_data = json.loads(DB_PATH.read_text(encoding="utf-8")) if DB_PATH.exists() else {"inventory": [], "lead_times": [], "inquiries": []}

    scraped_dealers = {doc["dealer"] for doc in docs}
    new_keys = {(doc["dealer"], doc["stock_id"], doc["source_url"]) for doc in docs}

    existing = {
        (d.get("dealer"), d.get("stock_id"), d.get("source_url")): d
        for d in db_data.get("inventory", [])
        if d.get("dealer") not in scraped_dealers or (d.get("dealer"), d.get("stock_id"), d.get("source_url")) in new_keys
    }

    upserted = 0
    modified = 0
    for doc in docs:
        key = (doc["dealer"], doc["stock_id"], doc["source_url"])
        if key in existing:
            doc["_id"] = existing[key].get("_id") or hashlib.md5(str(key).encode()).hexdigest()[:24]
            existing[key] = doc
            modified += 1
        else:
            doc["_id"] = hashlib.md5(str(key).encode()).hexdigest()[:24]
            existing[key] = doc
            upserted += 1

    db_data["inventory"] = list(existing.values())
    DB_PATH.write_text(json.dumps(db_data, indent=2), encoding="utf-8")
    print(f"Ingested {len(docs)} units into {DB_PATH} (upserted={upserted}, modified={modified})")


if __name__ == "__main__":
    main()
