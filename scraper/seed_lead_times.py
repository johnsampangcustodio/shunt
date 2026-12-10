import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path

from dotenv import load_dotenv
from pymongo import MongoClient

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")

LOCAL_DB_PATH = BASE_DIR.parent / "data" / "shunt_db.json"

BASELINE_TIERS = [
    {"kva_min": 500, "kva_max": 1500, "lead_time_weeks": 42},
    {"kva_min": 2000, "kva_max": 3000, "lead_time_weeks": 52},
    {"kva_min": 3500, "kva_max": 5000, "lead_time_weeks": 64},
]

OEMS = ["Eaton", "Schneider", "ABB", "Hitachi"]


def is_placeholder_mongo_uri(uri: str | None) -> bool:
    if not uri:
        return True
    return "<user>" in uri or "<pass>" in uri or "<cluster>" in uri


def seed_local_db(docs: list[dict]) -> None:
    LOCAL_DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    if LOCAL_DB_PATH.exists():
        db_data = json.loads(LOCAL_DB_PATH.read_text(encoding="utf-8"))
    else:
        db_data = {"inventory": [], "lead_times": [], "inquiries": []}

    retained = [d for d in db_data.get("lead_times", []) if d.get("source") != "benchmark_2026"]
    seeded = []
    for idx, doc in enumerate(docs):
        doc_copy = {
            **doc,
            "_id": hashlib.md5(f"benchmark_2026_{idx}".encode()).hexdigest()[:24],
        }
        seeded.append(doc_copy)

    db_data["lead_times"] = retained + seeded
    LOCAL_DB_PATH.write_text(json.dumps(db_data, indent=2), encoding="utf-8")
    print(f"Seeded {len(seeded)} 2026 baseline OEM lead-time records into local store {LOCAL_DB_PATH}")


def main() -> None:
    observed_at = datetime.now(timezone.utc).isoformat()
    docs = []
    for tier in BASELINE_TIERS:
        for oem in OEMS:
            docs.append(
                {
                    "category": "pad_mount_transformer",
                    "kva_min": tier["kva_min"],
                    "kva_max": tier["kva_max"],
                    "oem": oem,
                    "lead_time_weeks": tier["lead_time_weeks"],
                    "source": "benchmark_2026",
                    "observed_at": observed_at,
                }
            )

    mongodb_uri = os.getenv("MONGODB_URI")
    if is_placeholder_mongo_uri(mongodb_uri):
        print("MONGODB_URI not configured; seeding into local JSON store.")
        seed_local_db(docs)
        return

    client = MongoClient(mongodb_uri)
    db = client["shunt"]
    collection = db["lead_times"]

    collection.delete_many({"source": "benchmark_2026"})
    result = collection.insert_many(docs)
    print(f"Seeded {len(result.inserted_ids)} 2026 baseline OEM lead-time records into shunt.lead_times")


if __name__ == "__main__":
    main()
