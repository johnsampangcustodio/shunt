import asyncio
import json
from pathlib import Path
from urllib.parse import urljoin

from bs4 import BeautifulSoup
from playwright.async_api import async_playwright

BASE_DIR = Path(__file__).resolve().parent
RAW_OUTPUT_PATH = BASE_DIR / "raw_listings.json"

TARGETS = [
    {
        "dealer": "Miami Transformers",
        "url": "https://miamitransformers.com/transformers-in-stock",
        "mode": "table",
    },
    {
        "dealer": "Transformer Traders",
        "url": "https://transformertraders.com/pad-mounted-transformers/",
        "mode": "cards",
    },
]


def clean_soup(html: str) -> BeautifulSoup:
    soup = BeautifulSoup(html, "html.parser")
    for tag in soup(["script", "style", "noscript", "nav", "footer", "header", "svg"]):
        tag.decompose()
    return soup


def extract_table_rows(html: str, dealer: str, base_url: str) -> list[dict]:
    soup = clean_soup(html)
    listings: list[dict] = []

    for table in soup.find_all("table"):
        headers = [th.get_text(" ", strip=True) for th in table.find_all("th")]
        for row in table.find_all("tr"):
            cells = row.find_all("td")
            if not cells:
                continue
            cell_texts = [c.get_text(" ", strip=True) for c in cells]
            if not any(cell_texts):
                continue

            if headers and len(headers) == len(cell_texts):
                snippet = " | ".join(f"{h}: {v}" for h, v in zip(headers, cell_texts) if v)
            else:
                snippet = " | ".join(v for v in cell_texts if v)

            if len(snippet) < 10:
                continue

            link_tag = row.find("a", href=True)
            source_url = urljoin(base_url, link_tag["href"]) if link_tag else base_url
            listings.append(
                {
                    "dealer": dealer,
                    "source_url": source_url,
                    "raw_text": snippet,
                }
            )

    return listings


def extract_catalog_cards(html: str, dealer: str, base_url: str) -> list[dict]:
    soup = clean_soup(html)
    listings: list[dict] = []
    seen_texts: set[str] = set()

    selectors = [
        "li.product",
        "div.product",
        "article.product",
        ".products .product",
        ".product-card",
        ".card",
        "article",
    ]

    cards = []
    for selector in selectors:
        found = soup.select(selector)
        if found:
            cards = found
            break

    for card in cards:
        text = " | ".join(card.get_text("\n", strip=True).splitlines())
        if len(text) < 15 or text in seen_texts:
            continue
        seen_texts.add(text)

        link_tag = card.find("a", href=True)
        source_url = urljoin(base_url, link_tag["href"]) if link_tag else base_url
        listings.append(
            {
                "dealer": dealer,
                "source_url": source_url,
                "raw_text": text,
            }
        )

    return listings


async def scrape_target(playwright, target: dict) -> list[dict]:
    browser = await playwright.chromium.launch(headless=True)
    context = await browser.new_context(
        user_agent=(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        )
    )
    page = await context.new_page()

    try:
        print(f"Fetching {target['url']}...")
        await page.goto(target["url"], wait_until="domcontentloaded", timeout=45000)
        try:
            await page.wait_for_load_state("networkidle", timeout=15000)
        except Exception:
            pass

        html = await page.content()
        if target["mode"] == "table":
            items = extract_table_rows(html, target["dealer"], target["url"])
            if not items:
                items = extract_catalog_cards(html, target["dealer"], target["url"])
        else:
            items = extract_catalog_cards(html, target["dealer"], target["url"])
            if not items:
                items = extract_table_rows(html, target["dealer"], target["url"])

        print(f"  Extracted {len(items)} raw items from {target['dealer']}")
        return items
    except Exception as exc:
        print(f"  Error scraping {target['url']}: {exc}")
        return []
    finally:
        await browser.close()


async def main() -> None:
    all_listings: list[dict] = []
    async with async_playwright() as playwright:
        results = await asyncio.gather(*(scrape_target(playwright, t) for t in TARGETS))
        for batch in results:
            all_listings.extend(batch)

    RAW_OUTPUT_PATH.write_text(json.dumps(all_listings, indent=2), encoding="utf-8")
    print(f"Saved {len(all_listings)} total raw listings to {RAW_OUTPUT_PATH}")


if __name__ == "__main__":
    asyncio.run(main())
