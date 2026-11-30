import { BudgetError } from "../errors";

/** One day of one ad/campaign, as a network reports it. Money in cents. */
export type PulledRow = { ad: string; day: string; views: number; clicks: number; orders: number; revenue_cents: number; spend_cents: number };

export type PullTarget = { account_ref: string; campaign_ref: string | null; result_action: string | null };

export type Fetch = typeof fetch;

/** A connector problem the user can fix (bad token, wrong account id…). */
export class ConnectorError extends BudgetError {}

export const toCents = (v: unknown) => Math.round(Number(v ?? 0) * 100) || 0;
export const toInt = (v: unknown) => Math.round(Number(v ?? 0)) || 0;

/** Same ad name + day twice (two campaigns, or a renamed ad) → one row with the sums. */
export function mergeRows(rows: PulledRow[]): PulledRow[] {
  const m = new Map<string, PulledRow>();
  for (const r of rows) {
    const k = `${r.ad}\u0000${r.day}`;
    const p = m.get(k);
    if (!p) m.set(k, { ...r });
    else {
      p.views += r.views;
      p.clicks += r.clicks;
      p.orders += r.orders;
      p.revenue_cents += r.revenue_cents;
      p.spend_cents += r.spend_cents;
    }
  }
  return [...m.values()];
}
