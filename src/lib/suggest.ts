// Plain suggestions for a small, out-of-pocket pot.
//
// With $1–3/day, most differences are luck. So:
//   - stopping waste is suggested early (pausing can't overspend),
//   - moving money between channels waits until both have 30+ clicks and at least one result,
//   - nothing here ever raises the month's total — moves are $ for $, so the cap can't break.

import { capCheck, dismissedKeys, listChannels, channelName } from "./budget";
import { all } from "./db";
import { network } from "./networks";
import { addDays, today as todayDay } from "./dates";
import { usd } from "./money";
import { ENOUGH_CLICKS, results, type ChannelResults } from "./stats";

export type Action = { channel_id: number; to_cents: number };
export type Suggestion = {
  key: string; // stable id, so Skip can hide it for a week
  kind: "pause" | "move" | "listing" | "over_cap" | "wait";
  title: string;
  reason: string;
  actions: Action[]; // empty = advice only (something you do on the network itself)
};

/** Spend with zero clicks before we say "pause". */
export const WASTE_NO_CLICKS = 500; // $5
/** Spend with clicks but zero results before we say "pause". */
export const WASTE_NO_RESULTS = 1000; // $10
/** A single listing/ad's spend with zero results before we flag it. */
export const LISTING_WASTE = 300; // $3
/** How much a "move" shifts per day. */
export const MOVE_STEP = 100; // $1/day

const bestTo = (cents: number) => cents + MOVE_STEP;

export function suggestions(day = todayDay(), windowDays = 30): { suggestions: Suggestion[]; channels: ChannelResults[] } {
  const from = addDays(day, -(windowDays - 1));
  const chans = results(from, day);
  const live = new Map(listChannels().map((c) => [c.id, c]));
  const out: Suggestion[] = [];

  // 1. The month is already projected over the pot (spend came in above budgets, or the pot was cut).
  const cap = capCheck(day);
  if (!cap.ok && cap.pot > 0) {
    const biggest = [...live.values()].filter((c) => c.daily_budget_cents > 0).sort((a, b) => b.daily_budget_cents - a.daily_budget_cents)[0];
    const actions: Action[] = [];
    if (biggest) {
      const others = cap.dailyTotal - biggest.daily_budget_cents;
      const fits = Math.floor((cap.pot - cap.spent - others * cap.daysLeft) / cap.daysLeft);
      const min = network(biggest.network).min;
      const to = fits >= min && fits > 0 ? fits : 0;
      if (to < biggest.daily_budget_cents) actions.push({ channel_id: biggest.id, to_cents: to });
    }
    out.push({
      key: `over_cap:${cap.month}`,
      kind: "over_cap",
      title: `This month is heading to ${usd(cap.projected)} — over your ${usd(cap.pot)} pot`,
      reason: biggest
        ? `Spent ${usd(cap.spent)} so far, ${usd(cap.dailyTotal)}/day for ${cap.daysLeft} more days. Lowering ${channelName(biggest)} ${actions.length ? `to ${usd(actions[0].to_cents)}/day` : ""} brings it back under.`
        : `Spent ${usd(cap.spent)} so far.`,
      actions,
    });
  }

  for (const r of chans) {
    const c = live.get(r.channel_id);
    if (!c || c.daily_budget_cents === 0) continue; // paused: nothing to stop
    const t = r.totals;

    // 2. Waste: money out, nothing back.
    if (t.spend_cents >= WASTE_NO_CLICKS && t.clicks === 0) {
      out.push({
        key: `pause:${r.channel_id}:noclicks`,
        kind: "pause",
        title: `Pause ${r.name}?`,
        reason: `${usd(t.spend_cents)} in the last ${windowDays} days and not one click. The ad isn't getting looked at.`,
        actions: [{ channel_id: r.channel_id, to_cents: 0 }],
      });
      continue;
    }
    if (t.spend_cents >= WASTE_NO_RESULTS && t.orders === 0) {
      out.push({
        key: `pause:${r.channel_id}:noresults`,
        kind: "pause",
        title: `Pause ${r.name}?`,
        reason: `${usd(t.spend_cents)} and ${t.clicks} click${t.clicks === 1 ? "" : "s"} in the last ${windowDays} days, but no sales or sign-ups. People look, then leave — fix the page or listing before paying for more visits.`,
        actions: [{ channel_id: r.channel_id, to_cents: 0 }],
      });
      continue;
    }

    // 3. One listing eating the money (only advice: listings are switched on/off on the network itself).
    for (const a of r.ads) {
      if (a.spend_cents >= LISTING_WASTE && a.orders === 0 && r.ads.length > 1) {
        out.push({
          key: `listing:${r.channel_id}:${a.ad}`,
          kind: "listing",
          title: `Turn off "${a.ad}" in ${r.name}?`,
          reason: `${usd(a.spend_cents)} and ${a.clicks} click${a.clicks === 1 ? "" : "s"}, no sales. The other listings get that money if it's off.`,
          actions: [],
        });
      }
    }
  }

  // 4. Move $1/day from the worst to the best — only inside one project (a book sale and a game visit aren't the
  //    same "result", so channels of different projects are never compared), and only with real data on both.
  const short = (r: ChannelResults) => {
    const c = live.get(r.channel_id)!;
    return `${network(c.network).short}${c.label ? ` (${c.label})` : ""}`;
  };
  for (const project of new Set(chans.map((r) => r.project))) {
    const judged = chans
      .filter((r) => r.project === project && r.enough_data && (live.get(r.channel_id)?.daily_budget_cents ?? 0) > 0)
      .map((r) => ({ r, cpr: r.totals.orders ? r.totals.spend_cents / r.totals.orders : Infinity }))
      .sort((a, b) => a.cpr - b.cpr);
    if (judged.length < 2 || judged[0].cpr === Infinity) continue;
    const best = judged[0];
    const worst = judged[judged.length - 1];
    const worstCh = live.get(worst.r.channel_id)!;
    const bestCh = live.get(best.r.channel_id)!;
    const worstTo = worstCh.daily_budget_cents - MOVE_STEP;
    const okWorst = worstTo === 0 || worstTo >= network(worstCh.network).min;
    if (!(worst.cpr >= best.cpr * 2 && worstTo >= 0 && okWorst)) continue;
    out.push({
      key: `move:${worst.r.channel_id}>${best.r.channel_id}`,
      kind: "move",
      title: `${project}: move ${usd(MOVE_STEP)}/day from ${short(worst.r)} to ${short(best.r)}?`,
      reason:
        `${short(best.r)}: ${usd(Math.round(best.cpr))} per result. ` +
        `${short(worst.r)}: ${worst.cpr === Infinity ? `${usd(worst.r.totals.spend_cents)} for none` : `${usd(Math.round(worst.cpr))} each`}. ` +
        `Same total spend, more results.`,
      // Lower first, then raise: the cap is checked after each step and never sees a bigger total.
      actions: [
        { channel_id: worst.r.channel_id, to_cents: worstTo },
        { channel_id: best.r.channel_id, to_cents: bestTo(bestCh.daily_budget_cents) },
      ],
    });
  }

  // 5. Nothing to judge yet: say so, instead of guessing.
  const waiting = chans.filter((r) => !r.enough_data && (live.get(r.channel_id)?.daily_budget_cents ?? 0) > 0);
  if (waiting.length && !out.some((s) => s.kind !== "wait")) {
    out.push({
      key: `wait:${day}`,
      kind: "wait",
      title: "Not enough data to move money yet",
      reason: waiting
        .map((r) => `${r.name}: ${r.totals.clicks} of ${ENOUGH_CLICKS} clicks`)
        .join(" · ") + ". Small numbers are mostly luck — let it run.",
      actions: [],
    });
  }

  const hidden = dismissedKeys(day);
  // A channel with a proposal from Claude waiting gets no competing move/pause card — decide that one first.
  const waitingOn = new Set(all<{ channel_id: number }>("SELECT channel_id FROM proposals WHERE status = 'pending'").map((r) => r.channel_id));
  const clashes = (x: Suggestion) => (x.kind === "move" || x.kind === "pause") && x.actions.some((a) => waitingOn.has(a.channel_id));
  return { suggestions: out.filter((x) => !hidden.has(x.key) && !clashes(x)), channels: chans };
}
