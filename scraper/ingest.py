import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path

from dotenv import load_dotenv
from pymongo import MongoClient, UpdateOne

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")

NORMALIZED_INPUT_PATH = BASE_DIR / "normalized_units.json"
LOCAL_DB_PATH = BASE_DIR.parent / "data" / "shunt_db.json"


def is_placeholder_mongo_uri(uri: str | None) -> bool:
    if not uri:
        return True
    return "<user>" in uri or "<pass>" in uri or "<cluster>" in uri


def resolve_stock_id(unit: dict) -> str:
    stock_id = unit.get("stock_id")
    if stock_id and str(stock_id).strip():
        return str(stock_id).strip()
    fallback_seed = f"{unit.get('dealer', '')}|{unit.get('source_url', '')}|{unit.get('title', '')}"
    return "AUTO-" + hashlib.sha256(fallback_seed.encode("utf-8")).hexdigest()[:10].upper()


def ingest_local_db(docs: list[dict]) -> None:
    LOCAL_DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    if LOCAL_DB_PATH.exists():
        db_data = json.loads(LOCAL_DB_PATH.read_text(encoding="utf-8"))
    else:
        db_data = {"inventory": [], "lead_times": [], "inquiries": []}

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
    LOCAL_DB_PATH.write_text(json.dumps(db_data, indent=2), encoding="utf-8")
    print(
        f"Ingested {len(docs)} units into local store {LOCAL_DB_PATH} "
        f"(upserted={upserted}, modified={modified})"
    )


def main() -> None:
    if not NORMALIZED_INPUT_PATH.exists():
        raise FileNotFoundError(f"Missing {NORMALIZED_INPUT_PATH}. Run normalize.py first.")

    units = json.loads(NORMALIZED_INPUT_PATH.read_text(encoding="utf-8"))
    if not units:
        print("No normalized units to ingest.")
        return

    scraped_at = datetime.now(timezone.utc).isoformat()
    docs = []
    for unit in units:
        stock_id = resolve_stock_id(unit)
        docs.append(
            {
                **unit,
                "stock_id": stock_id,
                "est_ship_weeks": 2,
                "scraped_at": scraped_at,
            }
        )

    mongodb_uri = os.getenv("MONGODB_URI")
    if is_placeholder_mongo_uri(mongodb_uri):
        print("MONGODB_URI not configured; ingesting into local JSON store.")
        ingest_local_db(docs)
        return

    client = MongoClient(mongodb_uri)
    db = client["shunt"]
    collection = db["inventory"]

    collection.create_index(
        [("dealer", 1), ("stock_id", 1), ("source_url", 1)],
        unique=True,
    )

    operations = [
        UpdateOne(
            {
                "dealer": doc["dealer"],
                "stock_id": doc["stock_id"],
                "source_url": doc["source_url"],
            },
            {"$set": doc},
            upsert=True,
        )
        for doc in docs
    ]

    result = collection.bulk_write(operations)
    # Remove stale units for scraped dealers that disappeared from the latest scrape
    scraped_dealers = list({doc["dealer"] for doc in docs})
    active_keys = {(doc["dealer"], doc["stock_id"], doc["source_url"]) for doc in docs}
    stale_ids = [
        d["_id"]
        for d in collection.find({"dealer": {"$in": scraped_dealers}}, {"dealer": 1, "stock_id": 1, "source_url": 1})
        if (d.get("dealer"), d.get("stock_id"), d.get("source_url")) not in active_keys
    ]
    if stale_ids:
        collection.delete_many({"_id": {"$in": stale_ids}})
    print(
        f"Ingested {len(operations)} units into shunt.inventory "
        f"(upserted={result.upserted_count}, modified={result.modified_count}, pruned={len(stale_ids)})"
    )


if __name__ == "__main__":
    main()
