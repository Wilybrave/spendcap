// Spendcap MCP (stdio). Claude reads the pot and results, records numbers the user pastes, and PROPOSES budget
// changes. It can't apply anything: proposals wait for the user's Apply on the dashboard (http://127.0.0.1:3310).
//
//   claude mcp add spendcap -- npx --prefix <this folder> tsx <this folder>/mcp/server.mts

import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Derived } from "../src/lib/stats.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.env.SPENDCAP_DB ||= path.join(root, "data", "spendcap.db");

const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
const { z } = await import("zod");
const B = await import("../src/lib/budget.ts");
const S = await import("../src/lib/stats.ts");
const { suggestions } = await import("../src/lib/suggest.ts");
const N = await import("../src/lib/networks.ts");
const P = await import("../src/lib/connectors/pull.ts");
const { addDays, today } = await import("../src/lib/dates.ts");
const { toCents, usd } = await import("../src/lib/money.ts");

const DASHBOARD = "http://127.0.0.1:3310";

type Out = { content: { type: "text"; text: string }[]; isError?: boolean };
function ok(v: unknown): Out {
  return { content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v) }] };
}
function guard<A>(fn: (a: A) => unknown) {
  return async (a: A): Promise<Out> => {
    try {
      return ok(fn(a));
    } catch (e) {
      if (e instanceof B.BudgetError) return { content: [{ type: "text", text: e.message }], isError: true };
      console.error("[spendcap mcp]", e);
      return { content: [{ type: "text", text: "Something went wrong on the server." }], isError: true };
    }
  };
}
const dollars = (n: number, label: string) => {
  const c = toCents(n);
  if (c == null) throw new B.BudgetError(`${label} has to be a dollar amount, 0 or more.`);
  return c;
};

const s = new McpServer({ name: "spendcap", version: "0.1.0" });

s.registerTool(
  "get_budget",
  {
    title: "The pot, the channels, the cap",
    description:
      "This month's pot (a hard cap), spent so far, where the month is heading, days left, and each channel with its daily budget, the network minimum, the most it can be raised to without breaking the cap, and whether the user still has to set it on the network by hand. Also any proposals waiting for the user. Money is in dollars.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  guard(() => {
    const d = today();
    const cap = B.capCheck(d);
    return {
      today: d,
      month: cap.month,
      pot: cap.pot / 100,
      spent_so_far: cap.spent / 100,
      daily_total: cap.dailyTotal / 100,
      days_left_including_today: cap.daysLeft,
      projected_month_total: cap.projected / 100,
      within_cap: cap.ok,
      channels: B.listChannels().map((c) => ({
        channel_id: c.id,
        name: B.channelName(c),
        project: c.project,
        network: N.network(c.network).label,
        set_budget_in: N.network(c.network).where,
        daily_budget: c.daily_budget_cents / 100,
        min_daily: N.network(c.network).min / 100,
        max_daily_within_cap: B.maxDailyFor(c.id, d) / 100,
        user_must_set_on_network: !c.synced,
        pulls_automatically: !!c.account_ref,
        last_pull: c.last_pull_at ? new Date(c.last_pull_at).toISOString() : null,
        last_pull_error: c.last_pull_error,
      })),
      pending_proposals: B.listProposals("pending").map((p) => ({ id: p.id, channel: p.channel, to_daily: p.to_cents / 100, reason: p.reason })),
      dashboard: DASHBOARD,
    };
  }),
);

s.registerTool(
  "get_results",
  {
    title: "Results per channel and per listing/ad",
    description:
      "Views, clicks, click rate, results (sales or sign-ups), revenue, spend, cost per click, cost per result and revenue per $1, per channel and per listing/ad, for a date range (default: the last 30 days). enough_data is false under 30 clicks: treat those numbers as luck, not signal. Money is in dollars.",
    inputSchema: {
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      project_id: z.number().int().optional(),
      channel_id: z.number().int().optional(),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  guard(({ from, to, project_id, channel_id }: { from?: string; to?: string; project_id?: number; channel_id?: number }) => {
    const end = to ?? today();
    const start = from ?? addDays(end, -29);
    const money = (t: Derived) => ({
      views: t.views,
      clicks: t.clicks,
      results: t.orders,
      click_rate: t.click_rate,
      spend: t.spend_cents / 100,
      revenue: t.revenue_cents / 100,
      cost_per_click: t.cost_per_click == null ? null : t.cost_per_click / 100,
      cost_per_result: t.cost_per_result == null ? null : t.cost_per_result / 100,
      revenue_per_dollar: t.return_per_dollar,
    });
    return {
      from: start,
      to: end,
      channels: S.results(start, end, { projectId: project_id, channelId: channel_id }).map((r) => ({
        channel_id: r.channel_id,
        name: r.name,
        daily_budget: r.daily_budget_cents / 100,
        enough_data: r.enough_data,
        totals: money(r.totals),
        ads: r.ads.map((a) => ({ ad: a.ad, ...money(a) })),
      })),
    };
  }),
);

s.registerTool(
  "get_suggestions",
  {
    title: "The dashboard's own suggestions",
    description:
      "What the dashboard currently suggests (pause waste, move $1/day toward what works, listings to switch off, over-cap warnings), with the reasons. Built for a small pot: it won't suggest moving money until channels have 30+ clicks. Use it as a starting point; propose_change is how you ask for a change.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  guard(() =>
    suggestions().suggestions.map((x) => ({
      kind: x.kind,
      title: x.title,
      reason: x.reason,
      changes: x.actions.map((a) => ({ channel_id: a.channel_id, to_daily: a.to_cents / 100 })),
    })),
  ),
);

s.registerTool(
  "propose_change",
  {
    title: "Propose a daily budget change (waits for the user)",
    description:
      "Asks the user to change one channel's daily budget. Nothing changes until they press Apply on the dashboard; they can Skip it. Refused if it would break the month's cap or go under the network minimum (0 = pause is always allowed). One open proposal per channel: a new one replaces the old. The reason is shown to the user as-is — one or two plain sentences with the numbers behind it.",
    inputSchema: {
      channel_id: z.number().int(),
      daily_budget: z.number().min(0).describe("New daily budget in dollars, e.g. 2 or 2.5. 0 pauses the channel."),
      reason: z.string().min(5).max(500),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  guard(({ channel_id, daily_budget, reason }: { channel_id: number; daily_budget: number; reason: string }) => {
    const p = B.propose(channel_id, dollars(daily_budget, "daily_budget"), reason);
    const c = B.getChannel(channel_id);
    return `Proposed: ${B.channelName(c)} ${usd(c.daily_budget_cents)} → ${usd(p.to_cents)}/day (proposal #${p.id}). It waits for the user's Apply at ${DASHBOARD}.`;
  }),
);

s.registerTool(
  "record_results",
  {
    title: "Record numbers the user gives you",
    description:
      "Saves ad numbers the user pasted or read out (e.g. a row from Etsy Ads). mode 'month_to_date' = the 'This month' totals the ad dashboard shows (only what's new since the last entry is kept; type the same listing again any day). mode 'day' = one day's numbers (needs day). ad = listing/ad name, or omit for the channel as a whole — don't mix both on one day. Money in dollars. Only record numbers the user actually gave you.",
    inputSchema: {
      channel_id: z.number().int(),
      mode: z.enum(["month_to_date", "day"]),
      day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      ad: z.string().max(120).optional(),
      spend: z.number().min(0),
      views: z.number().int().min(0).optional(),
      clicks: z.number().int().min(0).optional(),
      results: z.number().int().min(0).optional().describe("Sales or sign-ups"),
      revenue: z.number().min(0).optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  guard((a: { channel_id: number; mode: "month_to_date" | "day"; day?: string; ad?: string; spend: number; views?: number; clicks?: number; results?: number; revenue?: number }) => {
    const base = {
      channel_id: a.channel_id,
      ad: a.ad ?? "",
      views: a.views ?? 0,
      clicks: a.clicks ?? 0,
      orders: a.results ?? 0,
      revenue_cents: dollars(a.revenue ?? 0, "revenue"),
      spend_cents: dollars(a.spend, "spend"),
    };
    if (a.mode === "day") {
      if (!a.day) throw new B.BudgetError("mode 'day' needs day (YYYY-MM-DD).");
      S.recordStats([{ ...base, day: a.day }], "claude");
      return `Saved ${a.day}.`;
    }
    const row = S.recordMonthToDate(base, "claude");
    return `Saved. New since the last entry: ${usd(row.spend_cents)} spent, ${row.clicks} clicks, ${row.orders} results.`;
  }),
);

s.registerTool(
  "pull_numbers",
  {
    title: "Pull fresh numbers from Meta / Google",
    description:
      "Re-reads the last 30 days from every connected Meta and Google Ads channel (read-only; it never changes a budget). Channels refresh on their own every 6 hours when the dashboard is open, so only use this when the user wants the latest right now.",
    inputSchema: {},
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  async () => {
    const out = await P.pullStale(true);
    return ok(out.length ? out.map((r) => (r.ok ? r.message : `FAILED ${r.message}`)).join("\n") : "No Meta or Google channels are connected yet (dashboard → the channel → Pull numbers automatically).");
  },
);

s.registerTool(
  "list_changes",
  {
    title: "Budget change log",
    description: "Every budget and pot change, newest first: when, who (you = the user, claude = a proposal the user approved), from → to, and the note.",
    inputSchema: { limit: z.number().int().min(1).max(200).optional() },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  guard(({ limit }: { limit?: number }) =>
    B.listChanges(limit ?? 30).map((c) => ({
      at: new Date(c.at).toISOString(),
      who: c.who,
      what: c.kind === "pot" ? "pot" : c.channel,
      from: c.from_cents / 100,
      to: c.to_cents / 100,
      note: c.note,
    })),
  ),
);

await s.connect(new StdioServerTransport());
