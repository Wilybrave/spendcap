// The pot, the channels' daily budgets, and the hard cap.
//
// The cap: this month's spend so far + every channel's daily budget × the days left (today included) must stay
// at or under the month's pot. Every budget change — yours, a suggestion you applied, a proposal from Claude you
// approved — goes through setDailyBudget(), which refuses anything that would break it. Lowering is always allowed.

import { all, one, run, tx, type ChangeRow, type ChannelRow, type ProjectRow, type ProposalRow } from "./db";
import { BudgetError } from "./errors";
import { isNetwork, network } from "./networks";
import { addDays, daysLeftInMonth, firstOfMonth, monthOf, today as todayDay } from "./dates";
import { usd } from "./money";

export { BudgetError };

export type Who = "you" | "claude";

// ---------- projects & channels ----------

export function listProjects(): ProjectRow[] {
  return all<ProjectRow>("SELECT * FROM projects ORDER BY id");
}

export function addProject(name: string): ProjectRow {
  const n = name.trim();
  if (!n || n.length > 60) throw new BudgetError("Give the project a name (up to 60 characters).");
  if (one("SELECT id FROM projects WHERE name = ? COLLATE NOCASE", n)) throw new BudgetError(`There's already a project called ${n}.`);
  const r = run("INSERT INTO projects (name, created_at) VALUES (?, ?)", n, Date.now());
  return one<ProjectRow>("SELECT * FROM projects WHERE id = ?", Number(r.lastInsertRowid))!;
}

export type ChannelView = ChannelRow & { project: string };

export function listChannels(): ChannelView[] {
  return all<ChannelView>(
    "SELECT c.*, p.name AS project FROM channels c JOIN projects p ON p.id = c.project_id ORDER BY p.id, c.id",
  );
}

export function getChannel(id: number): ChannelView {
  const c = one<ChannelView>("SELECT c.*, p.name AS project FROM channels c JOIN projects p ON p.id = c.project_id WHERE c.id = ?", id);
  if (!c) throw new BudgetError(`No channel #${id}.`);
  return c;
}

export function channelName(c: ChannelView): string {
  return `${c.project} · ${network(c.network).short}${c.label ? ` (${c.label})` : ""}`;
}

/** A new channel starts paused (0/day); give it a budget with setDailyBudget so the cap is checked. */
export function addChannel(projectId: number, net: string, label: string): ChannelView {
  if (!one("SELECT id FROM projects WHERE id = ?", projectId)) throw new BudgetError("Pick a project first.");
  if (!isNetwork(net)) throw new BudgetError("Pick a network.");
  const r = run(
    "INSERT INTO channels (project_id, network, label, daily_budget_cents, synced, created_at) VALUES (?, ?, ?, 0, 1, ?)",
    projectId,
    net,
    label.trim().slice(0, 60),
    Date.now(),
  );
  return getChannel(Number(r.lastInsertRowid));
}

export function markSynced(channelId: number) {
  run("UPDATE channels SET synced = 1 WHERE id = ?", channelId);
}

// ---------- the pot ----------

/** The month's pot. A month without its own pot uses the latest earlier one (so it carries over). */
export function getPot(month: string): number {
  const r = one<{ amount_cents: number }>("SELECT amount_cents FROM pots WHERE month <= ? ORDER BY month DESC LIMIT 1", month);
  return r?.amount_cents ?? 0;
}

export function setPot(month: string, cents: number, who: Who) {
  if (!Number.isInteger(cents) || cents < 0) throw new BudgetError("The pot has to be $0 or more.");
  if (cents > 1_000_000) throw new BudgetError("That's over $10,000 a month. Typo?");
  tx(() => {
    const from = getPot(month);
    run("INSERT INTO pots (month, amount_cents) VALUES (?, ?) ON CONFLICT(month) DO UPDATE SET amount_cents = excluded.amount_cents", month, cents);
    if (from !== cents) logChange(who, null, "pot", from, cents, `Pot for ${month}`);
  });
}

// ---------- spend & the cap ----------

export function spentBetween(from: string, to: string, channelId?: number): number {
  const r = channelId == null
    ? one<{ s: number | null }>("SELECT SUM(spend_cents) s FROM daily_stats WHERE day BETWEEN ? AND ?", from, to)
    : one<{ s: number | null }>("SELECT SUM(spend_cents) s FROM daily_stats WHERE day BETWEEN ? AND ? AND channel_id = ?", from, to, channelId);
  return r?.s ?? 0;
}

export type CapCheck = {
  month: string;
  pot: number;
  spent: number; // this month so far
  daysLeft: number; // today included
  dailyTotal: number; // all channels' daily budgets, with the change applied
  projected: number; // spent + dailyTotal × daysLeft
  room: number; // pot − projected (negative = over)
  ok: boolean;
};

/** What the month looks like, optionally with some channels' daily budgets swapped for new ones. */
export function capCheck(day = todayDay(), overrides: Record<number, number> = {}): CapCheck {
  const month = monthOf(day);
  const pot = getPot(month);
  const spent = spentBetween(firstOfMonth(month), day);
  const daysLeft = daysLeftInMonth(day);
  const dailyTotal = all<{ id: number; daily_budget_cents: number }>("SELECT id, daily_budget_cents FROM channels").reduce(
    (s, c) => s + (overrides[c.id] ?? c.daily_budget_cents),
    0,
  );
  const projected = spent + dailyTotal * daysLeft;
  return { month, pot, spent, daysLeft, dailyTotal, projected, room: pot - projected, ok: projected <= pot };
}

/** The most this channel's daily budget can be today without breaking the cap. */
export function maxDailyFor(channelId: number, day = todayDay()): number {
  const c = getChannel(channelId);
  const now = capCheck(day);
  const others = now.dailyTotal - c.daily_budget_cents;
  const free = now.pot - now.spent - others * now.daysLeft;
  return Math.max(0, Math.floor(free / now.daysLeft));
}

export type BudgetResult = { channel: ChannelView; from: number; to: number; manual: boolean; cap: CapCheck };

export function setDailyBudget(channelId: number, cents: number, who: Who, note = "", day = todayDay()): BudgetResult {
  if (!Number.isInteger(cents) || cents < 0) throw new BudgetError("A daily budget has to be $0 or more.");
  return tx(() => {
    const c = getChannel(channelId);
    const min = network(c.network).min;
    if (cents > 0 && cents < min) throw new BudgetError(`${channelName(c)}: the lowest daily budget there is ${usd(min)} (or $0 to pause).`);
    const from = c.daily_budget_cents;
    const cap = capCheck(day, { [channelId]: cents });
    // Raising is checked against the cap. Lowering always goes through, even if the month is already over
    // (spend recorded above the budgets, or the pot was cut) — lowering can only help.
    if (cents > from && !cap.ok) {
      const max = maxDailyFor(channelId, day);
      throw new BudgetError(
        `Over the cap: ${usd(cents)}/day on ${channelName(c)} would make this month ${usd(cap.projected)} against a ${usd(cap.pot)} pot. ` +
          `The most it can be right now is ${usd(max)}/day. Raise the pot or lower another channel first.`,
      );
    }
    if (from === cents) return { channel: c, from, to: cents, manual: false, cap };
    const manual = !network(c.network).canSet;
    run("UPDATE channels SET daily_budget_cents = ?, synced = ? WHERE id = ?", cents, manual ? 0 : 1, channelId);
    logChange(who, channelId, "daily_budget", from, cents, note);
    return { channel: getChannel(channelId), from, to: cents, manual, cap };
  });
}

// ---------- the log ----------

function logChange(who: Who, channelId: number | null, kind: ChangeRow["kind"], from: number, to: number, note: string) {
  run(
    "INSERT INTO changes (at, who, channel_id, kind, from_cents, to_cents, note) VALUES (?, ?, ?, ?, ?, ?, ?)",
    Date.now(),
    who,
    channelId,
    kind,
    from,
    to,
    note.slice(0, 300),
  );
}

export type ChangeView = ChangeRow & { channel: string | null };

export function listChanges(limit = 50): ChangeView[] {
  const rows = all<ChangeRow>("SELECT * FROM changes ORDER BY id DESC LIMIT ?", limit);
  return rows.map((r) => {
    let channel: string | null = null;
    if (r.channel_id != null) {
      try {
        channel = channelName(getChannel(r.channel_id));
      } catch {
        channel = "(removed channel)";
      }
    }
    return { ...r, channel };
  });
}

// ---------- proposals (Claude asks, you decide) ----------

export function propose(channelId: number, cents: number, reason: string, day = todayDay()): ProposalRow {
  const c = getChannel(channelId);
  if (!Number.isInteger(cents) || cents < 0) throw new BudgetError("A daily budget has to be $0 or more.");
  if (cents === c.daily_budget_cents) throw new BudgetError(`${channelName(c)} is already at ${usd(cents)}/day.`);
  const min = network(c.network).min;
  if (cents > 0 && cents < min) throw new BudgetError(`${channelName(c)}: the lowest daily budget there is ${usd(min)} (or $0 to pause).`);
  if (cents > c.daily_budget_cents) {
    const cap = capCheck(day, { [channelId]: cents });
    if (!cap.ok)
      throw new BudgetError(
        `That would break the cap: ${usd(cap.projected)} projected against a ${usd(cap.pot)} pot. The most ${channelName(c)} can be is ${usd(maxDailyFor(channelId, day))}/day.`,
      );
  }
  const why = reason.trim();
  if (why.length < 5) throw new BudgetError("Say why (a sentence the user will read before deciding).");
  // One open proposal per channel: a new one replaces the old.
  run("UPDATE proposals SET status = 'skipped', decided_at = ?, outcome = 'replaced by a newer proposal' WHERE channel_id = ? AND status = 'pending'", Date.now(), channelId);
  const r = run("INSERT INTO proposals (created_at, channel_id, to_cents, reason) VALUES (?, ?, ?, ?)", Date.now(), channelId, cents, why.slice(0, 500));
  return one<ProposalRow>("SELECT * FROM proposals WHERE id = ?", Number(r.lastInsertRowid))!;
}

export type ProposalView = ProposalRow & { channel: string; from_cents: number };

export function listProposals(status?: ProposalRow["status"], limit = 30): ProposalView[] {
  const rows = status
    ? all<ProposalRow>("SELECT * FROM proposals WHERE status = ? ORDER BY id DESC LIMIT ?", status, limit)
    : all<ProposalRow>("SELECT * FROM proposals ORDER BY id DESC LIMIT ?", limit);
  return rows.map((p) => {
    const c = getChannel(p.channel_id);
    return { ...p, channel: channelName(c), from_cents: c.daily_budget_cents };
  });
}

/** Only the dashboard calls this — the MCP has no way to approve its own proposals. */
export function decideProposal(id: number, decision: "apply" | "skip", day = todayDay()): { status: ProposalRow["status"]; message: string } {
  const p = one<ProposalRow>("SELECT * FROM proposals WHERE id = ?", id);
  if (!p) throw new BudgetError("That proposal is gone.");
  if (p.status !== "pending") throw new BudgetError("That proposal was already decided.");
  if (decision === "skip") {
    run("UPDATE proposals SET status = 'skipped', decided_at = ? WHERE id = ?", Date.now(), id);
    return { status: "skipped", message: "Skipped." };
  }
  try {
    const r = setDailyBudget(p.channel_id, p.to_cents, "claude", `Approved by you: ${p.reason}`, day);
    run("UPDATE proposals SET status = 'applied', decided_at = ?, outcome = ? WHERE id = ?", Date.now(), `${usd(r.from)} → ${usd(r.to)}/day`, id);
    return { status: "applied", message: appliedMessage(r) };
  } catch (e) {
    if (!(e instanceof BudgetError)) throw e;
    run("UPDATE proposals SET status = 'blocked', decided_at = ?, outcome = ? WHERE id = ?", Date.now(), e.message, id);
    return { status: "blocked", message: e.message };
  }
}

export function appliedMessage(r: BudgetResult): string {
  const name = channelName(r.channel);
  if (r.from === r.to) return `${name} was already ${usd(r.to)}/day.`;
  const where = network(r.channel.network).where;
  return r.manual
    ? `${name}: ${usd(r.from)} → ${usd(r.to)}/day. Now set it to ${usd(r.to)}/day in ${where}.`
    : `${name}: ${usd(r.from)} → ${usd(r.to)}/day.`;
}

// ---------- dismissing suggestions ----------

export function dismiss(key: string, days = 7, day = todayDay()) {
  run("INSERT INTO dismissed (key, until_day) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET until_day = excluded.until_day", key.slice(0, 200), addDays(day, days));
}

export function dismissedKeys(day = todayDay()): Set<string> {
  return new Set(all<{ key: string }>("SELECT key FROM dismissed WHERE until_day > ?", day).map((r) => r.key));
}
