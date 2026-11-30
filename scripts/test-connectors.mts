// Meta + Google connectors against fake API responses (no network, no real keys).   npm run test:connectors
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spendcap-conn-"));
process.env.SPENDCAP_DB = path.join(dir, "t.db");
process.env.SPENDCAP_KEYS = path.join(dir, "keys.json");
process.env.SPENDCAP_TODAY = "2026-12-14";

const B = await import("../src/lib/budget.ts");
const S = await import("../src/lib/stats.ts");
const K = await import("../src/lib/keys.ts");
const P = await import("../src/lib/connectors/pull.ts");
const { pullMeta } = await import("../src/lib/connectors/meta.ts");
const { pullGoogle } = await import("../src/lib/connectors/google.ts");

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed++;
  console.log("  ok", name);
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
type Call = { url: string; init?: RequestInit };

function fakeMeta(calls: Call[], currency = "USD"): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.includes("?fields=currency")) return json({ currency, id: "act_123456" });
    if (url.includes("page2")) {
      return json({ data: [{ ad_name: "Workbook reel", date_start: "2026-12-12", impressions: "500", clicks: "9", spend: "2.10", actions: [{ action_type: "purchase", value: "1" }], action_values: [{ action_type: "purchase", value: "7.99" }] }] });
    }
    return json({
      data: [
        { ad_name: "Workbook reel", date_start: "2026-12-13", impressions: "1200", clicks: "18", spend: "3.45", actions: [{ action_type: "link_click", value: "18" }, { action_type: "purchase", value: "2" }, { action_type: "omni_purchase", value: "2" }], action_values: [{ action_type: "purchase", value: "15.98" }] },
        { ad_name: "Workbook reel", date_start: "2026-12-13", impressions: "100", clicks: "1", spend: "0.55" },
        { ad_name: "Carousel", date_start: "2026-12-13", impressions: "300", clicks: "2", spend: "1.00", actions: [{ action_type: "lead", value: "1" }] },
      ],
      paging: { next: "https://graph.facebook.com/v27.0/act_123456/insights?page2=1" },
    });
  }) as typeof fetch;
}

function fakeGoogle(calls: Call[], opts: { currency?: string; tokenError?: string } = {}): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      return opts.tokenError ? json({ error: opts.tokenError }, 400) : json({ access_token: "ya29.fake", expires_in: 3599 });
    }
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (body.query.includes("FROM customer")) return json({ results: [{ customer: { currencyCode: opts.currency ?? "USD" } }] });
    if (!body.pageToken)
      return json({
        results: [
          { segments: { date: "2026-12-13" }, campaign: { name: "Worksheets search" }, metrics: { impressions: "800", clicks: "25", costMicros: "4120000", conversions: 2.0, conversionsValue: 15.98 } },
          { segments: { date: "2026-12-12" }, campaign: { name: "Worksheets search" }, metrics: { impressions: "640", clicks: "19" } },
        ],
        nextPageToken: "p2",
      });
    return json({ results: [{ segments: { date: "2026-12-11" }, campaign: { name: "Brand" }, metrics: { impressions: "50", clicks: "3", costMicros: "990000", conversions: 0.5 } }] });
  }) as typeof fetch;
}

const target = { account_ref: "act_123456", campaign_ref: null, result_action: null };

await test("Meta: pages, picks only 'purchase', merges same ad+day, token in header not URL", async () => {
  const calls: Call[] = [];
  const rows = await pullMeta({ access_token: "EAAtoken" }, target, "2026-11-15", "2026-12-14", fakeMeta(calls));
  const reel13 = rows.find((r) => r.ad === "Workbook reel" && r.day === "2026-12-13")!;
  assert.deepEqual(reel13, { ad: "Workbook reel", day: "2026-12-13", views: 1300, clicks: 19, orders: 2, revenue_cents: 1598, spend_cents: 400 });
  assert.equal(rows.find((r) => r.ad === "Carousel")!.orders, 0);
  assert.equal(rows.length, 3);
  assert.ok(calls.every((c) => !c.url.includes("EAAtoken")));
  assert.equal((calls[0].init?.headers as Record<string, string>).Authorization, "Bearer EAAtoken");
  assert.ok(calls[1].url.includes("/v27.0/act_123456/insights?") && calls[1].url.includes("time_increment=1"));
});

await test("Meta: custom result action + campaign filter", async () => {
  const calls: Call[] = [];
  const rows = await pullMeta({ access_token: "t" }, { ...target, campaign_ref: "999", result_action: "lead" }, "2026-11-15", "2026-12-14", fakeMeta(calls));
  assert.equal(rows.find((r) => r.ad === "Carousel")!.orders, 1);
  assert.ok(decodeURIComponent(calls[1].url).includes('"value":"999"'));
});

await test("Meta: non-USD account refused; expired token explained", async () => {
  await assert.rejects(pullMeta({ access_token: "t" }, target, "2026-11-15", "2026-12-14", fakeMeta([], "EUR")), /bills in EUR/);
  const expired = (async () => json({ error: { message: "Session has expired", code: 190 } }, 400)) as unknown as typeof fetch;
  await assert.rejects(pullMeta({ access_token: "t" }, target, "2026-11-15", "2026-12-14", expired), /invalid or expired/);
});

const gkeys = { client_id: "cid.apps.googleusercontent.com", client_secret: "sec", refresh_token: "1//rt" };

await test("Google: refresh → search pages, cost_micros → cents, conversions rounded, no dev token header unless set", async () => {
  const calls: Call[] = [];
  const rows = await pullGoogle(gkeys, { account_ref: "123-456-7890", campaign_ref: null, result_action: null }, "2026-11-15", "2026-12-14", fakeGoogle(calls));
  assert.deepEqual(rows.find((r) => r.day === "2026-12-13"), { ad: "Worksheets search", day: "2026-12-13", views: 800, clicks: 25, orders: 2, revenue_cents: 1598, spend_cents: 412 });
  assert.equal(rows.find((r) => r.day === "2026-12-12")!.spend_cents, 0);
  assert.equal(rows.find((r) => r.ad === "Brand")!.spend_cents, 99);
  const s = calls.find((c) => c.url.includes("googleAds:search"))!;
  assert.ok(s.url.startsWith("https://googleads.googleapis.com/v26/customers/1234567890/"));
  const h = s.init?.headers as Record<string, string>;
  assert.equal(h.Authorization, "Bearer ya29.fake");
  assert.equal(h["developer-token"], undefined);
  assert.ok(JSON.parse(String(s.init?.body)).query.includes("FROM customer"));
});

await test("Google: revoked sign-in explained; bad customer id refused", async () => {
  await assert.rejects(pullGoogle(gkeys, { account_ref: "1234567890", campaign_ref: null, result_action: null }, "a", "b", fakeGoogle([], { tokenError: "invalid_grant" })), /google-auth/);
  await assert.rejects(pullGoogle(gkeys, { account_ref: "12345", campaign_ref: null, result_action: null }, "a", "b", fakeGoogle([])), /10-digit/);
});

await test("pull: replaces the 30-day window (manual rows inside it go, older ones stay), errors are stored", async () => {
  K.writeKeys({ meta: { access_token: "EAAtoken" } });
  assert.equal(fs.statSync(K.keysPath()).mode & 0o777, 0o600);
  const p = B.addProject("Sticker Shop");
  const ch = B.addChannel(p.id, "meta", "");
  S.recordStats([{ channel_id: ch.id, day: "2026-12-10", spend_cents: 999 }], "manual");
  S.recordStats([{ channel_id: ch.id, day: "2026-11-01", spend_cents: 111 }], "manual");
  assert.throws(() => P.connectChannel(ch.id, "abc", "", ""), /account id/);
  P.connectChannel(ch.id, "123456", "", "");
  const r = await P.pullChannel(ch.id, fakeMeta([]));
  assert.ok(r.ok, r.message);
  const t = S.results("2026-11-15", "2026-12-14", { channelId: ch.id })[0].totals;
  assert.equal(t.spend_cents, 400 + 100 + 210);
  assert.equal(B.spentBetween("2026-11-01", "2026-11-01", ch.id), 111);
  assert.ok(B.getChannel(ch.id).last_pull_at);

  const bad = await P.pullChannel(ch.id, fakeMeta([], "GBP"));
  assert.equal(bad.ok, false);
  assert.match(B.getChannel(ch.id).last_pull_error ?? "", /GBP/);
  assert.equal(S.results("2026-11-15", "2026-12-14", { channelId: ch.id })[0].totals.spend_cents, 710, "a failed pull keeps the old numbers");

  const etsy = B.addChannel(p.id, "etsy", "");
  assert.throws(() => P.connectChannel(etsy.id, "1", "", ""), /only Meta and Google/);
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${passed} passed`);
