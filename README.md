# SHUNT

**Three-phase pad-mount transformer lead-time index and surplus inventory matcher.**

Shunt scrapes live U.S. surplus dealer inventory (`500 kVA` to `5 MVA` three-phase pad-mount units), tracks OEM factory lead-time benchmarks alongside uploaded distributor quote PDFs, and lets electrical estimators match spec-compatible stock and log swap requests locally.

---

## What Runs Today

| Component | Stack | Behavior |
| :--- | :--- | :--- |
| **Live Dealer Scraper** | Python 3.13, Playwright, BeautifulSoup, Pydantic | Scrapes `miamitransformers.com/transformers-in-stock` and `transformertraders.com/pad-mounted-transformers/`, normalizes electrical specs, filters to the 3-phase `500–5000 kVA` wedge, and writes to `data/shunt_db.json`. |
| **Lead-Time Index** | `data/shunt_db.json` + `unpdf` PDF extractor | Seeded with 2026 baseline OEM lead-time tiers (`42 / 52 / 64` weeks across `500–5000 kVA`) and updated (with SHA-256 deduplication) whenever a user uploads a quote/BOM PDF via `POST /api/parse-quote`. |
| **Spec Matching Engine** | Next.js App Router, TypeScript | Matches `phase`, `secondary_v`, `primary_kv_options` (`±0.1 kV`), and `1.0x–1.5x` kVA; excludes hard Delta/Wye winding mismatches and sold-out units; flags oversize pad/breaker checks. |
| **Inquiry Ledger** | `GET` / `POST /api/inquiries` | Validates buyer specs/email/dates against verified inventory, persists swap inquiries to `data/shunt_db.json`, and displays them in the UI's `SAVED INQUIRIES` table. |

---

## Quick Start

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

### Refreshing Live Scraped Inventory

```bash
cd scraper
python -m venv .venv
# Windows: .venv\Scripts\activate  |  macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
playwright install chromium

python scrape.py
python normalize.py
python ingest.py
python seed_lead_times.py
```
