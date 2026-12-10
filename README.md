# SHUNT

**Find & swap delayed data center electrical gear.**

Data center builds are stalling because critical power distribution equipment faces 1–3 year OEM factory backlogs. Three-phase pad-mount transformers alone sit at **40–65 week** lead times.

Shunt indexes live dealer surplus inventory and benchmarks OEM/distributor lead times so electrical estimators can swap delayed factory orders for verified, ready-to-ship U.S. units in ~2 weeks.

- **v1 Wedge:** Three-Phase Pad-Mount Distribution Transformers (`500 kVA` to `5 MVA`)
- **Expansion Layer:** Medium-voltage switchgear, backup generators, and UPS systems

---

## Architecture

| Layer | Stack | Purpose |
| :--- | :--- | :--- |
| **Scraper & Normalizer** | Python 3.13, Playwright, Pydantic, Anthropic SDK (`claude-sonnet-4-5`) | Scrapes U.S. dealer stock tables/cards, enforces strict `record_transformer_spec` tool-use normalization, and upserts to `shunt.inventory`. |
| **Lead-Time Index** | `shunt.lead_times` (2026 benchmarks + crowdsourced quote PDFs) | Seeds 42 / 52 / 64 week OEM baselines and appends anonymized lead-time observations from uploaded distributor quote PDFs. |
| **Matching Engine** | Next.js App Router, TypeScript, MongoDB | Matches `phase`, `secondary_v`, and `primary_kv_options` (`±0.1 kV`), excludes hard Delta/Wye mismatches, flags `1.0x–1.5x` oversize swaps, and computes `weeks_saved` against the live median wait. |
| **Closed-Loop Brokering** | `POST /api/inquiries` + Webhook / Resend | Persists swap requests to `shunt.inquiries` and fires real-time broker alerts. |

---

## Quick Start (Local)

Works out-of-the-box locally with the bundled JSON store (`data/shunt_db.json`) and deterministic fallbacks, or with live **MongoDB Atlas + Anthropic Claude** when configured in `.env.local` and `scraper/.env`.

```bash
# 1. Install Next.js dependencies & run app
npm install
npm run dev
```

Open `http://localhost:3000`.

### Refreshing Dealer Inventory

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

### Production Environment Variables (`.env.local` & `scraper/.env`)

```env
MONGODB_URI=mongodb+srv://<user>:<pass>@<cluster>.mongodb.net/shunt?retryWrites=true&w=majority
ANTHROPIC_API_KEY=sk-ant-...
ALERT_WEBHOOK_URL=https://discord.com/api/webhooks/...
```
