import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = BASE_DIR.parent / "data" / "shunt_db.json"

BASELINE_TIERS = [
    {"kva_min": 500, "kva_max": 1500, "lead_time_weeks": 42},
    {"kva_min": 2000, "kva_max": 3000, "lead_time_weeks": 52},
    {"kva_min": 3500, "kva_max": 5000, "lead_time_weeks": 64},
]

OEMS = ["Eaton", "Schneider", "ABB", "Hitachi"]


def main() -> None:
    observed_at = datetime.now(timezone.utc).isoformat()
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    db_data = json.loads(DB_PATH.read_text(encoding="utf-8")) if DB_PATH.exists() else {"inventory": [], "lead_times": [], "inquiries": []}

    retained = [d for d in db_data.get("lead_times", []) if d.get("source") != "benchmark_2026"]
    seeded = []
    idx = 0
    for tier in BASELINE_TIERS:
        for oem in OEMS:
            seeded.append(
                {
                    "_id": hashlib.md5(f"benchmark_2026_{idx}".encode()).hexdigest()[:24],
                    "category": "pad_mount_transformer",
                    "kva_min": tier["kva_min"],
                    "kva_max": tier["kva_max"],
                    "oem": oem,
                    "lead_time_weeks": tier["lead_time_weeks"],
                    "source": "benchmark_2026",
                    "observed_at": observed_at,
                }
            )
            idx += 1

    db_data["lead_times"] = retained + seeded
    DB_PATH.write_text(json.dumps(db_data, indent=2), encoding="utf-8")
    print(f"Seeded {len(seeded)} 2026 baseline OEM lead-time records into {DB_PATH}")


if __name__ == "__main__":
    main()
