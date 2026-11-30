// Numbers in, numbers out. "Results" = sales or sign-ups (whatever the channel counts); revenue is optional.

import { all, run, tx, type StatRow } from "./db";
import { BudgetError, getChannel, channelName, listChannels } from "./budget";
import { isDay, today as todayDay } from "./dates";

export type StatInput = {
  channel_id: number;
  ad?: string; // listing / ad name; empty = the channel as a whole
  day: string;
  views?: number;
  clicks?: number;
  orders?: number;
  revenue_cents?: number;
  spend_cents: number;
};

const MAX_DAY_SPEND = 100_000; // $1,000 in one row: almost certainly a typo for a small pot

/** Insert or replace rows (same channel + ad + day = replaced). */
export function recordStats(rows: StatInput[], source: "manual" | "claude" | "etsy-read" | "meta" | "google"): number {
  return tx(() => {
    for (const r of rows) {
      getChannel(r.channel_id); // throws if missing
      if (!isDay(r.day)) throw new BudgetError(`"${r.day}" isn't a day (YYYY-MM-DD).`);
      if (r.day > todayDay()) throw new BudgetError(`${r.day} is in the future.`);
      const n = [r.views ?? 0, r.clicks ?? 0, r.orders ?? 0, r.revenue_cents ?? 0, r.spend_cents];
      if (n.some((x) => !Number.isInteger(x) || x < 0)) throw new BudgetError("Numbers have to be whole and 0 or more (money in cents).");
      if (r.spend_cents > MAX_DAY_SPEND) throw new BudgetError("That spend is over $1,000 for one row. Typo?");
      // A day is entered either per ad/listing or for the channel as a whole, never both (it would count twice).
      const ad = (r.ad ?? "").trim();
      const clash = ad
        ? all("SELECT 1 FROM daily_stats WHERE channel_id = ? AND day = ? AND ad = ''", r.channel_id, r.day)
        : all("SELECT 1 FROM daily_stats WHERE channel_id = ? AND day = ? AND ad <> ''", r.channel_id, r.day);
      if (clash.length)
        throw new BudgetError(
          `${channelName(getChannel(r.channel_id))} on ${r.day} already has ${ad ? "a whole-channel row" : "per-listing rows"}. Enter a day one way or the other, not both (it would count twice).`,
        );
      run(
        `INSERT INTO daily_stats (channel_id, ad, day, views, clicks, orders, revenue_cents, spend_cents, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(channel_id, ad, day) DO UPDATE SET views = excluded.views, clicks = excluded.clicks, orders = excluded.orders,
           revenue_cents = excluded.revenue_cents, spend_cents = excluded.spend_cents, source = excluded.source`,
        r.channel_id,
        ad.slice(0, 120),
        r.day,
        r.views ?? 0,
        r.clicks ?? 0,
        r.orders ?? 0,
        r.revenue_cents ?? 0,
        r.spend_cents,
        source,
      );
    }
    return rows.length;
  });
}

/**
 * Etsy (and most dashboards) show "This month" totals, not one day. Type those in and the app keeps only what's new:
 * today's row = the month-so-far numbers − every earlier day this month. Entering again later today just redoes it.
 */
export function recordMonthToDate(input: Omit<StatInput, "day">, source: "manual" | "claude" | "etsy-read", day = todayDay()): StatInput {
  const ad = (input.ad ?? "").trim();
  const before = all<Totals>(
    `SELECT ${SUMS} FROM daily_stats WHERE channel_id = ? AND ad = ? AND day >= ? AND day < ?`,
    input.channel_id,
    ad,
    `${day.slice(0, 7)}-01`,
    day,
  )[0];
  const row: StatInput = {
    channel_id: input.channel_id,
    ad,
    day,
    views: (input.views ?? 0) - before.views,
    clicks: (input.clicks ?? 0) - before.clicks,
    orders: (input.orders ?? 0) - before.orders,
    revenue_cents: (input.revenue_cents ?? 0) - before.revenue_cents,
    spend_cents: input.spend_cents - before.spend_cents,
  };
  const neg = (["views", "clicks", "orders", "revenue_cents", "spend_cents"] as const).filter((k) => (row[k] ?? 0) < 0);
  if (neg.length)
    throw new BudgetError(
      `Those month-so-far numbers are lower than what's already recorded this month (${neg.join(", ").replace("_cents", "")}). Check the date range says "This month".`,
    );
  recordStats([row], source);
  return row;
}

export type Totals ={ views: number; clicks: number; orders: number; revenue_cents: number; spend_cents: number; days: number };

export type Derived = Totals & {
  click_rate: number | null; // clicks ÷ views
  cost_per_click: number | null; // cents
  cost_per_result: number | null; // cents
  return_per_dollar: number | null; // revenue ÷ spend
};

export function derive(t: Totals): Derived {
  return {
    ...t,
    click_rate: t.views ? t.clicks / t.views : null,
    cost_per_click: t.clicks ? Math.round(t.spend_cents / t.clicks) : null,
    cost_per_result: t.orders ? Math.round(t.spend_cents / t.orders) : null,
    return_per_dollar: t.spend_cents && t.revenue_cents ? t.revenue_cents / t.spend_cents : null,
  };
}

const SUMS = "COALESCE(SUM(views),0) views, COALESCE(SUM(clicks),0) clicks, COALESCE(SUM(orders),0) orders, COALESCE(SUM(revenue_cents),0) revenue_cents, COALESCE(SUM(spend_cents),0) spend_cents, COUNT(DISTINCT day) days";

/** Enough data to judge a channel on: 30+ clicks in the window. Below that, small numbers are mostly luck. */
export const ENOUGH_CLICKS = 30;

export type ChannelResults = {
  channel_id: number;
  name: string;
  project: string;
  network: string;
  daily_budget_cents: number;
  totals: Derived;
  enough_data: boolean;
  ads: (Derived & { ad: string })[];
  by_day: { day: string; spend_cents: number; clicks: number; orders: number }[];
};

export function results(from: string, to: string, opts: { projectId?: number; channelId?: number } = {}): ChannelResults[] {
  const chans = listChannels().filter((c) => (opts.projectId == null || c.project_id === opts.projectId) && (opts.channelId == null || c.id === opts.channelId));
  return chans.map((c) => {
    const t = all<Totals>(`SELECT ${SUMS} FROM daily_stats WHERE channel_id = ? AND day BETWEEN ? AND ?`, c.id, from, to)[0];
    const ads = all<Totals & { ad: string }>(
      `SELECT ad, ${SUMS} FROM daily_stats WHERE channel_id = ? AND ad <> '' AND day BETWEEN ? AND ? GROUP BY ad ORDER BY SUM(spend_cents) DESC`,
      c.id,
      from,
      to,
    );
    const byDay = all<{ day: string; spend_cents: number; clicks: number; orders: number }>(
      "SELECT day, SUM(spend_cents) spend_cents, SUM(clicks) clicks, SUM(orders) orders FROM daily_stats WHERE channel_id = ? AND day BETWEEN ? AND ? GROUP BY day ORDER BY day",
      c.id,
      from,
      to,
    );
    return {
      channel_id: c.id,
      name: channelName(c),
      project: c.project,
      network: c.network,
      daily_budget_cents: c.daily_budget_cents,
      totals: derive(t),
      enough_data: t.clicks >= ENOUGH_CLICKS,
      ads: ads.map((a) => ({ ...derive(a), ad: a.ad })),
      by_day: byDay,
    };
  });
}

export function recentEntries(limit = 12): (StatRow & { name: string })[] {
  const rows = all<StatRow>("SELECT * FROM daily_stats ORDER BY day DESC, rowid DESC LIMIT ?", limit);
  return rows.map((r) => ({ ...r, name: channelName(getChannel(r.channel_id)) }));
}
