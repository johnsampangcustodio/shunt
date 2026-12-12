import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { extractBomItemsFromText } from "../lib/pdf-parser.ts";
import { getInquiryMilestones, shortDate } from "../lib/inquiry-status.ts";
import {
  checkRateLimit,
  createSessionToken,
  hashSessionToken,
  resetRateLimitsForTests,
  sanitizeInquiryForClient,
  sanitizeUnitForClient,
} from "../lib/security-core.ts";
import {
  buildComparisonBriefText,
  buildSingleSwapBriefText,
  formatUnitHighlights,
} from "../lib/swap-brief.ts";
import {
  buildSlackInquiryMessage,
  buildSlackSurplusMessage,
  escapeSlackText,
  isAllowedWebhookUrl,
  postWebhookAlert,
} from "../lib/webhook.ts";
import type { InquiryRecord, InventoryRecord } from "../lib/db.ts";

test("pdf-parser recovers real lead times and ignores invalid spans", () => {
  const items = extractBomItemsFromText(`
    Line 1: 2,500 kVA Pad-Mount 480 to 54 weeks General Electric 14400V to 480V Delta
    Line 2: 1500 kVA Pad-Mount 240 to 54 weeks Siemens 24.94Y/14.4 kV to 208Y/120V
    Line 3: 1000 kVA Pad-Mount 500 to 600 weeks ABB 13.8 kV to 4.16 kV
    Line 4: 750 kVA Pad-Mount Year 2026 Model 2500 Eaton 24,940Y/14,400V to 480Y/277V
  `);

  assert.equal(items.length, 4);
  assert.equal(items[0].kva, 2500);
  assert.equal(items[0].quoted_lead_time_weeks, 54);
  assert.equal(items[0].quoted_oem, "GE");
  assert.equal(items[0].secondary_v, "480");
  assert.equal(items[0].primary_kv, 14.4);
  assert.equal(items[0].primary_config, "delta");

  assert.equal(items[1].kva, 1500);
  assert.equal(items[1].quoted_lead_time_weeks, 54);
  assert.equal(items[1].quoted_oem, "Siemens");
  assert.equal(items[1].primary_kv, 24.94);
  assert.equal(items[1].secondary_v, "208Y/120");

  assert.equal(items[2].kva, 1000);
  assert.equal(items[2].quoted_lead_time_weeks, null);
  assert.equal(items[2].primary_kv, 13.8);
  assert.equal(items[2].secondary_v, "4160");

  assert.equal(items[3].kva, 750);
  assert.equal(items[3].primary_kv, 24.94);
  assert.equal(items[3].secondary_v, "480Y/277");
});

test("pdf-parser protects 4.16 kV primary and handles multi-line blocks cleanly", () => {
  const items = extractBomItemsFromText(`
    Item 1: Pad-Mount Distribution Transformer
    4.16kV Delta to 480Y/277V, 1,000 kVA, Eaton 42 weeks
    Item 2: Pad-Mount Transformer
    1,000 kVA 4.16kV Delta to 480Y/277V Schneider 46 weeks
  `);

  assert.equal(items.length, 2);
  assert.equal(items[0].primary_kv, 4.16);
  assert.equal(items[0].secondary_v, "480Y/277");
  assert.equal(items[0].quoted_oem, "Eaton");
  assert.equal(items[1].quoted_oem, "Schneider");
});

test("swap-brief omits null fields cleanly and never emits interpuncts or Unlisted filler", () => {
  const sparseUnit: InventoryRecord = {
    _id: "u1",
    dealer: "Transformer Traders",
    source_url: "https://example.com/u1",
    stock_id: "AUTO-4704311515",
    title: null,
    kva: 1000,
    primary_kv_options: [14.4],
    primary_config: null,
    secondary_v: "480Y/277",
    phase: 3,
    feed_type: null,
    fluid: null,
    condition: null,
    manufacturer: null,
    quantity_available: 2,
    scraped_at: "2026-12-11T00:00:00Z",
  };

  assert.deepEqual(formatUnitHighlights(sparseUnit), ["Stock AUTO-4704311515"]);

  const singleText = buildSingleSwapBriefText({
    spec: { kva: 1000, primary_kv: 14.4, primary_config: "any", secondary_v: "480Y/277", phase: 3 },
    unit: { ...sparseUnit, match_type: "EXACT", engineering_flags: ["Verify Delta/Wye configuration"] },
    oemMedianWeeks: 42,
    leadTimeSampleCount: 4,
    quotedOem: "Eaton",
    quotedLeadTimeWeeks: 46,
  });

  assert.doesNotMatch(singleText, /\u00b7|Unlisted|Condition unconfirmed|example\.com/);
  assert.match(singleText, /OEM benchmark: 42 wks \(4 samples\)/);
  assert.match(singleText, /Your quote: 46 wks \(Eaton\)/);
  assert.match(singleText, /Verify Delta\/Wye configuration/);

  const sanitizedSparse = sanitizeUnitForClient(sparseUnit);
  assert.equal("source_url" in sanitizedSparse, false);

  const cmpText = buildComparisonBriefText({
    baseline: null,
    units: [sanitizedSparse],
    oemMedianWeeks: null,
    leadTimeSampleCount: 0,
    quotedOem: null,
    quotedLeadTimeWeeks: null,
  });
  assert.doesNotMatch(cmpText, /\u00b7|Unlisted|Requested:|example\.com/);
});

test("inquiry-status milestones handle append-only updates, late schedules, and unavailable reset", () => {
  assert.equal(shortDate("2027-03-01"), "Mar 1, 2027");

  const lateRescheduled = getInquiryMilestones({
    needed_by_date: "2027-03-01",
    updates: [
      { kind: "stock_confirmed", evidence: "ok", quantity: 1, recorded_at: "2027-01-02T00:00:00Z" },
      { kind: "stock_confirmed", evidence: "updated qty", quantity: 2, recorded_at: "2027-01-03T00:00:00Z" },
      { kind: "delivery_confirmed", evidence: "sched", delivery_date: "2027-03-10", recorded_at: "2027-01-04T00:00:00Z" },
    ],
  });
  assert.equal(lateRescheduled[0].status, "done");
  assert.equal(lateRescheduled[1].detail, "2 confirmed");
  assert.equal(lateRescheduled[2].status, "warning");
  assert.equal(lateRescheduled[2].detail, "Mar 10, 2027 after need-by");

  const deliveryOnly = getInquiryMilestones({
    needed_by_date: "2027-03-01",
    updates: [
      { kind: "delivery_confirmed", evidence: "sched", delivery_date: "2027-02-20", recorded_at: "2027-01-04T00:00:00Z" },
    ],
  });
  assert.equal(deliveryOnly[1].detail, "With delivery date");
  assert.equal(deliveryOnly[2].status, "done");

  const unavail = getInquiryMilestones({
    needed_by_date: "2027-03-01",
    updates: [
      { kind: "stock_confirmed", evidence: "ok", quantity: 1, recorded_at: "2027-01-02T00:00:00Z" },
      { kind: "unavailable", evidence: "sold", recorded_at: "2027-01-05T00:00:00Z" },
    ],
  });
  assert.equal(unavail[1].status, "failed");
  assert.equal(unavail[2].detail, "Re-match needed");

  const withQuote = getInquiryMilestones({
    needed_by_date: "2027-03-01",
    updates: [
      { kind: "stock_confirmed", evidence: "confirmed", quantity: 2, quoted_price_usd: 115000, recorded_at: "2027-01-02T00:00:00Z" },
    ],
  });
  assert.equal(withQuote[1].detail, "2 confirmed - $115,000");

  const withoutNeedBy = getInquiryMilestones({
    created_at: "2027-01-02T00:00:00Z",
    updates: [
      { kind: "delivery_confirmed", evidence: "sched", delivery_date: "2027-02-20", recorded_at: "2027-01-04T00:00:00Z" },
    ],
  });
  assert.equal(withoutNeedBy[0].detail, "Logged Jan 2, 2027");
  assert.equal(withoutNeedBy[2].status, "done");
  assert.equal(withoutNeedBy[2].detail, "Feb 20, 2027");
});

test("security-core isolates sessions, strips PII and source_url, and enforces sliding rate limits", () => {
  resetRateLimitsForTests();
  assert.equal(checkRateLimit("test:post", "1.2.3.4", 2, 1000, 100).allowed, true);
  assert.equal(checkRateLimit("test:post", "1.2.3.4", 2, 1000, 200).allowed, true);
  const blocked = checkRateLimit("test:post", "1.2.3.4", 2, 1000, 300);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 1);
  assert.equal(checkRateLimit("test:post", "1.2.3.4", 2, 1000, 1200).allowed, true);

  const token = createSessionToken();
  const hash = hashSessionToken(token);
  assert.equal(token.length, 48);
  assert.equal(hash.length, 64);
  assert.notEqual(token, hash);

  const privateInquiry: InquiryRecord = {
    _id: "inq_1",
    unit_id: "u1",
    dealer: "Miami Transformers",
    stock_id: "STK-9",
    requested_spec: { kva: 2500, primary_kv: 14.4, primary_config: "delta", secondary_v: "480Y/277", phase: 3 },
    buyer_email: "secret@contractor.com",
    buyer_company: "Secret Co",
    needed_by_date: "2027-03-01",
    jobsite_zip: "98837",
    session_hash: hash,
    created_at: "2026-12-12T00:00:00Z",
  };
  const sanitized = sanitizeInquiryForClient(privateInquiry);
  assert.equal("buyer_email" in sanitized, false);
  assert.equal("buyer_company" in sanitized, false);
  assert.equal("session_hash" in sanitized, false);
  assert.equal(sanitized.jobsite_zip, "98837");
});

test("webhook helpers escape Slack injection, block SSRF hosts, and post to allowed webhook endpoints", async () => {
  assert.equal(escapeSlackText("A & B <!channel> <https://evil|click>"), "A &amp; B &lt;!channel&gt; &lt;https://evil|click&gt;");
  assert.equal(isAllowedWebhookUrl("https://hooks.slack.com/services/T1/B1/S1"), true);
  assert.equal(isAllowedWebhookUrl("https://discord.com/api/webhooks/1/2"), true);
  assert.equal(isAllowedWebhookUrl("http://hooks.slack.com/services/T1/B1/S1"), false);
  assert.equal(isAllowedWebhookUrl("http://169.254.169.254/latest/meta-data/"), false);
  assert.equal(isAllowedWebhookUrl("https://evil.example/hook"), false);

  const msg = buildSlackInquiryMessage({
    inquiryId: "inq_123",
    dealer: "Miami Transformers",
    stockId: "STK-1",
    sourceUrl: "https://miamitransformers.com/unit/1",
    requestedSpec: { kva: 2500, primary_kv: 14.4, primary_config: "delta", secondary_v: "480Y/277", phase: 3 },
    buyerCompany: "Acme <Electrical> & Co",
    buyerEmail: "est@acme.com",
    neededByDate: "2027-03-01",
    jobsiteZip: "98837",
  });
  assert.match(msg, /Acme &lt;Electrical&gt; &amp; Co/);
  assert.match(msg, /<https:\/\/miamitransformers\.com\/unit\/1\|Dealer yard listing>/);
  assert.doesNotMatch(msg, /\u00b7/);

  const surplusMsg = buildSlackSurplusMessage({
    submissionId: "sur_1",
    sellerCompany: "Pacific Power",
    sellerEmail: "yard@pacific.com",
    kva: 2500,
    primaryKv: 14.4,
    secondaryV: "480Y/277",
    phase: 3,
    condition: "new_surplus",
    location: "Quincy, WA",
    askingPriceUsd: 95000,
  });
  assert.match(surplusMsg, /\$95,000 USD/);
  assert.doesNotMatch(surplusMsg, /\u00b7/);

  let receivedBody = "";
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      receivedBody = Buffer.concat(chunks).toString("utf8");
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const sent = await postWebhookAlert(`http://127.0.0.1:${addr.port}/webhook`, msg, { allowLocalTestHttp: true });
    assert.equal(sent, true);
    assert.deepEqual(JSON.parse(receivedBody), { text: msg });

    const rejected = await postWebhookAlert("http://127.0.0.1:1/webhook", msg);
    assert.equal(rejected, false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
