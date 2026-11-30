// Pull numbers for connected channels (Meta, Google). Each pull re-reads the last 30 days and replaces that window
// for the channel — the network is the source of truth (it revises recent days as conversions come in).
// Read-only: nothing here changes a budget.

import { BudgetError, getChannel, channelName, listChannels } from "../budget";
import { run, tx } from "../db";
import { addDays, today as todayDay } from "../dates";
import { readKeys } from "../keys";
import { googleCustomerId, pullGoogle } from "./google";
import { metaAccountId, pullMeta } from "./meta";
import { ConnectorError, type Fetch, type PulledRow } from "./types";

export const PULLABLE = new Set(["meta", "google"]);
export const PULL_DAYS = 30;
export const STALE_MS = 6 * 60 * 60 * 1000;

const running = new Set<number>();

export function connectChannel(channelId: number, account: string, campaign: string, resultAction: string) {
  const c = getChannel(channelId);
  if (!PULLABLE.has(c.network)) throw new BudgetError(`${channelName(c)} can't pull numbers automatically (only Meta and Google can).`);
  const acct = account.trim();
  if (!acct) {
    run("UPDATE channels SET account_ref = NULL, campaign_ref = NULL, result_action = NULL, last_pull_at = NULL, last_pull_error = NULL WHERE id = ?", channelId);
    return `${channelName(c)} disconnected. Its numbers stay; type new ones in by hand.`;
  }
  const ref = c.network === "meta" ? metaAccountId(acct) : googleCustomerId(acct);
  const camp = campaign.trim() || null;
  if (camp && !/^\d+$/.test(camp)) throw new BudgetError("A campaign id is a number. Leave it blank for the whole account.");
  const action = c.network === "meta" ? resultAction.trim().slice(0, 80) || null : null;
  run("UPDATE channels SET account_ref = ?, campaign_ref = ?, result_action = ?, last_pull_error = NULL WHERE id = ?", ref, camp, action, channelId);
  return `${channelName(c)} connected.`;
}

function replaceWindow(channelId: number, from: string, to: string, rows: PulledRow[], source: string) {
  tx(() => {
    run("DELETE FROM daily_stats WHERE channel_id = ? AND day BETWEEN ? AND ?", channelId, from, to);
    for (const r of rows) {
      if (r.day < from || r.day > to) continue;
      if (!r.views && !r.clicks && !r.orders && !r.revenue_cents && !r.spend_cents) continue;
      run(
        "INSERT INTO daily_stats (channel_id, ad, day, views, clicks, orders, revenue_cents, spend_cents, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        channelId, r.ad, r.day, r.views, r.clicks, r.orders, r.revenue_cents, r.spend_cents, source,
      );
    }
  });
}

export type PullResult = { channel_id: number; name: string; ok: boolean; message: string };

export async function pullChannel(channelId: number, f: Fetch = fetch, day = todayDay()): Promise<PullResult> {
  const c = getChannel(channelId);
  const name = channelName(c);
  if (!PULLABLE.has(c.network) || !c.account_ref) return { channel_id: channelId, name, ok: false, message: `${name} isn't connected.` };
  if (running.has(channelId)) return { channel_id: channelId, name, ok: false, message: `${name} is already pulling.` };
  running.add(channelId);
  const from = addDays(day, -(PULL_DAYS - 1));
  try {
    const keys = readKeys();
    const target = { account_ref: c.account_ref, campaign_ref: c.campaign_ref, result_action: c.result_action };
    const rows = c.network === "meta" ? await pullMeta(keys.meta, target, from, day, f) : await pullGoogle(keys.google, target, from, day, f);
    replaceWindow(channelId, from, day, rows, c.network);
    run("UPDATE channels SET last_pull_at = ?, last_pull_error = NULL WHERE id = ?", Date.now(), channelId);
    const spend = rows.reduce((s, r) => s + r.spend_cents, 0);
    return { channel_id: channelId, name, ok: true, message: `${name}: pulled ${rows.length} row${rows.length === 1 ? "" : "s"}, $${(spend / 100).toFixed(2)} spent in ${PULL_DAYS} days.` };
  } catch (e) {
    const message = e instanceof ConnectorError || e instanceof BudgetError ? e.message : "Unexpected error while pulling — see the server log.";
    if (!(e instanceof BudgetError)) console.error("[pull]", name, e);
    // Keep the old numbers; just record why this pull failed (and when, so it isn't retried on every page load).
    run("UPDATE channels SET last_pull_at = ?, last_pull_error = ? WHERE id = ?", Date.now(), message.slice(0, 500), channelId);
    return { channel_id: channelId, name, ok: false, message };
  } finally {
    running.delete(channelId);
  }
}

export function connectedChannels() {
  return listChannels().filter((c) => PULLABLE.has(c.network) && c.account_ref);
}

/** Pull every connected channel not pulled in the last 6 hours (or all of them with force). */
export async function pullStale(force = false, f: Fetch = fetch): Promise<PullResult[]> {
  const now = Date.now();
  const due = connectedChannels().filter((c) => force || !c.last_pull_at || now - c.last_pull_at > STALE_MS);
  const out: PullResult[] = [];
  for (const c of due) out.push(await pullChannel(c.id, f));
  return out;
}
