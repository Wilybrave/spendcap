// Google Ads — Google Ads API (REST, GAQL), read-only. OAuth refresh token from `npm run google-auth`.
// Since 2026-09-09 there is no developer token to apply for: the access level sits on the Google Cloud project that
// owns the OAuth client. A developer token is still sent if you have one (the header is optional now).
// One row per campaign per day: impressions → views, clicks, cost, conversions → results, conversion value → revenue.

import type { GoogleKeys } from "../keys";
import { ConnectorError, mergeRows, toCents, toInt, type Fetch, type PulledRow, type PullTarget } from "./types";

export const GOOGLE_DEFAULT_VERSION = "v26";
export const GOOGLE_SCOPE = "https://www.googleapis.com/auth/adwords";

export function googleCustomerId(ref: string): string {
  const id = ref.replace(/[\s-]/g, "");
  if (!/^\d{10}$/.test(id)) throw new ConnectorError("The Google Ads customer id is the 10-digit number at the top of Google Ads (123-456-7890).");
  return id;
}

export async function googleAccessToken(k: GoogleKeys, f: Fetch = fetch): Promise<string> {
  if (!k.refresh_token) throw new ConnectorError("Google isn't connected yet — run `npm run google-auth` in the project folder.");
  let res: Response;
  try {
    res = await f("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: k.client_id, client_secret: k.client_secret, refresh_token: k.refresh_token, grant_type: "refresh_token" }),
    });
  } catch {
    throw new ConnectorError("Couldn't reach Google (no internet?).");
  }
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string; error_description?: string };
  if (!res.ok || !body.access_token) {
    if (body.error === "invalid_grant") throw new ConnectorError("Google sign-in expired or was revoked — run `npm run google-auth` again.");
    throw new ConnectorError(`Google sign-in failed: ${body.error_description || body.error || `HTTP ${res.status}`}`);
  }
  return body.access_token;
}

type GErr = { error?: { message?: string; status?: string; details?: { errors?: { message?: string }[] }[] } };

async function search<T>(f: Fetch, k: GoogleKeys, token: string, cid: string, query: string, pageToken?: string): Promise<{ results?: T[]; nextPageToken?: string }> {
  const ver = k.api_version || GOOGLE_DEFAULT_VERSION;
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  if (k.developer_token) headers["developer-token"] = k.developer_token;
  if (k.login_customer_id) headers["login-customer-id"] = googleCustomerId(k.login_customer_id);
  let res: Response;
  try {
    res = await f(`https://googleads.googleapis.com/${ver}/customers/${cid}/googleAds:search`, {
      method: "POST",
      headers,
      body: JSON.stringify(pageToken ? { query, pageToken } : { query }),
    });
  } catch {
    throw new ConnectorError("Couldn't reach Google Ads (no internet?).");
  }
  const body = (await res.json().catch(() => ({}))) as GErr & { results?: T[]; nextPageToken?: string };
  if (!res.ok || body.error) {
    const detail = body.error?.details?.flatMap((d) => d.errors ?? []).map((e) => e.message).filter(Boolean).join(" ");
    const msg = detail || body.error?.message || `HTTP ${res.status}`;
    if (body.error?.status === "PERMISSION_DENIED")
      throw new ConnectorError(`Google Ads won't let this sign-in read that account. If you reach it through a manager account, add its id under Connections. (${msg})`);
    throw new ConnectorError(`Google Ads: ${msg}`);
  }
  return body;
}

type CampaignRow = {
  segments?: { date?: string };
  campaign?: { name?: string };
  metrics?: { impressions?: string; clicks?: string; costMicros?: string; conversions?: number; conversionsValue?: number };
};

export async function pullGoogle(k: GoogleKeys | undefined, t: PullTarget, from: string, to: string, f: Fetch = fetch): Promise<PulledRow[]> {
  if (!k?.client_id || !k.client_secret) throw new ConnectorError("No Google OAuth client yet — add it under Setup → Connections.");
  const cid = googleCustomerId(t.account_ref);
  const token = await googleAccessToken(k, f);

  const cur = await search<{ customer?: { currencyCode?: string } }>(f, k, token, cid, "SELECT customer.currency_code FROM customer");
  const code = cur.results?.[0]?.customer?.currencyCode;
  if (code && code !== "USD") throw new ConnectorError(`That Google Ads account bills in ${code}. Spendcap only does US dollars for now.`);

  let query =
    "SELECT segments.date, campaign.id, campaign.name, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value " +
    `FROM campaign WHERE segments.date BETWEEN '${from}' AND '${to}'`;
  if (t.campaign_ref) {
    const id = t.campaign_ref.trim();
    if (!/^\d+$/.test(id)) throw new ConnectorError("A Google campaign id is a number (Campaigns → the id column).");
    query += ` AND campaign.id = ${id}`;
  }

  const rows: PulledRow[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 50; page++) {
    const body = await search<CampaignRow>(f, k, token, cid, query, pageToken);
    for (const r of body.results ?? []) {
      if (!r.segments?.date) continue;
      rows.push({
        ad: (r.campaign?.name || "(unnamed campaign)").slice(0, 120),
        day: r.segments.date,
        views: toInt(r.metrics?.impressions),
        clicks: toInt(r.metrics?.clicks),
        orders: toInt(r.metrics?.conversions),
        revenue_cents: toCents(r.metrics?.conversionsValue),
        spend_cents: Math.round(Number(r.metrics?.costMicros ?? 0) / 10_000) || 0,
      });
    }
    pageToken = body.nextPageToken;
    if (!pageToken) break;
  }
  return mergeRows(rows);
}
