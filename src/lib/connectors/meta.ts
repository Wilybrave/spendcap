// Meta (Facebook / Instagram) ads — Marketing API Insights, read-only. Needs an access token with ads_read.
// One row per ad per day: impressions → views, clicks, spend, and the chosen action type → results / revenue.

import type { MetaKeys } from "../keys";
import { ConnectorError, mergeRows, toCents, toInt, type Fetch, type PulledRow, type PullTarget } from "./types";

export const META_DEFAULT_VERSION = "v27.0";
export const META_DEFAULT_RESULT = "purchase";

type Action = { action_type: string; value: string };
type InsightRow = {
  ad_name?: string;
  date_start: string;
  impressions?: string;
  clicks?: string;
  spend?: string;
  actions?: Action[];
  action_values?: Action[];
};

export function metaAccountId(ref: string): string {
  const id = ref.trim().replace(/^act_/, "");
  if (!/^\d{5,20}$/.test(id)) throw new ConnectorError("The Meta ad account id is the number in Ads Manager's account menu (with or without act_).");
  return `act_${id}`;
}

async function call<T>(f: Fetch, url: string, token: string): Promise<T> {
  let res: Response;
  try {
    res = await f(url, { headers: { Authorization: `Bearer ${token}` } });
  } catch {
    throw new ConnectorError("Couldn't reach Meta (no internet?).");
  }
  const body = (await res.json().catch(() => ({}))) as { error?: { message?: string; code?: number } } & T;
  if (!res.ok || body.error) {
    const msg = body.error?.message ?? `HTTP ${res.status}`;
    if (body.error?.code === 190) throw new ConnectorError(`Meta says the access token is invalid or expired — make a new one. (${msg})`);
    if (body.error?.code === 200 || body.error?.code === 10) throw new ConnectorError(`Meta says this token can't read that ad account — it needs ads_read on it. (${msg})`);
    throw new ConnectorError(`Meta: ${msg}`);
  }
  return body;
}

export async function pullMeta(keys: MetaKeys | undefined, t: PullTarget, from: string, to: string, f: Fetch = fetch): Promise<PulledRow[]> {
  if (!keys?.access_token) throw new ConnectorError("No Meta access token yet — add one under Setup → Connections.");
  const ver = keys.api_version || META_DEFAULT_VERSION;
  const act = metaAccountId(t.account_ref);
  const base = `https://graph.facebook.com/${ver}`;

  const acct = await call<{ currency?: string }>(f, `${base}/${act}?fields=currency`, keys.access_token);
  if (acct.currency && acct.currency !== "USD") throw new ConnectorError(`That ad account bills in ${acct.currency}. Spendcap only does US dollars for now.`);

  const want = (t.result_action || META_DEFAULT_RESULT).trim();
  const q = new URLSearchParams({
    level: "ad",
    time_increment: "1",
    time_range: JSON.stringify({ since: from, until: to }),
    fields: "ad_name,date_start,impressions,clicks,spend,actions,action_values",
    limit: "500",
  });
  if (t.campaign_ref) q.set("filtering", JSON.stringify([{ field: "campaign.id", operator: "EQUAL", value: t.campaign_ref.trim() }]));

  const rows: PulledRow[] = [];
  let url: string | undefined = `${base}/${act}/insights?${q}`;
  for (let page = 0; url && page < 50; page++) {
    const body: { data?: InsightRow[]; paging?: { next?: string } } = await call(f, url, keys.access_token);
    for (const r of body.data ?? []) {
      const pick = (list?: Action[]) => list?.find((a) => a.action_type === want)?.value;
      rows.push({
        ad: (r.ad_name || "(unnamed ad)").slice(0, 120),
        day: r.date_start,
        views: toInt(r.impressions),
        clicks: toInt(r.clicks),
        orders: toInt(pick(r.actions)),
        revenue_cents: toCents(pick(r.action_values)),
        spend_cents: toCents(r.spend),
      });
    }
    url = body.paging?.next;
  }
  return mergeRows(rows);
}
