// Ad networks: the built-in ones (below) plus any the user adds themselves (custom_networks table, key "custom:<id>").
//
// min    the smallest daily budget the network accepts, in cents (0 = not enforced here; only set when sure)
// where  where you change the budget yourself — no network has a connector that sets budgets yet
// canSet true once a connector can set the budget by itself (none yet)

import { all, one, run } from "./db";
import { BudgetError } from "./errors";

export type NetworkInfo = { key: string; label: string; short: string; where: string; min: number; canSet: boolean; custom: boolean };

const B = (key: string, label: string, short: string, where: string, min = 0): NetworkInfo => ({ key, label, short, where, min, canSet: false, custom: false });

export const BUILTIN: NetworkInfo[] = [
  B("etsy", "Etsy Ads", "Etsy", "Etsy Ads", 100),
  B("amazon", "Amazon Ads", "Amazon", "Amazon Ads (advertising.amazon.com)", 100),
  B("ebay", "eBay Promoted Listings", "eBay", "eBay Seller Hub → Marketing → Advertising"),
  B("walmart", "Walmart Connect", "Walmart", "Walmart Connect (Ad Center)"),
  B("pinterest", "Pinterest Ads", "Pinterest", "Pinterest Ads Manager"),
  B("apple", "Apple Search Ads", "Apple Search", "Apple Search Ads"),
  B("roblox", "Roblox Ads", "Roblox", "Roblox Ads Manager (create.roblox.com)"),
  B("reddit", "Reddit Ads", "Reddit", "Reddit Ads (ads.reddit.com)", 500),
  B("tiktok", "TikTok Ads", "TikTok", "TikTok Ads Manager (or Promote in the app)"),
  B("snapchat", "Snapchat Ads", "Snapchat", "Snapchat Ads Manager", 500),
  B("linkedin", "LinkedIn Ads", "LinkedIn", "LinkedIn Campaign Manager", 1000),
  B("x", "X Ads", "X", "X Ads (ads.x.com)"),
  B("microsoft", "Microsoft Ads", "Microsoft", "Microsoft Advertising"),
  B("meta", "Meta Ads", "Meta", "Meta Ads Manager", 100),
  B("google", "Google Ads", "Google", "Google Ads"),
];

type CustomRow = { id: number; label: string; min_daily_cents: number; where_text: string; created_at: number };

const fromCustom = (r: CustomRow): NetworkInfo => ({
  key: `custom:${r.id}`,
  label: r.label,
  short: r.label,
  where: r.where_text || r.label,
  min: r.min_daily_cents,
  canSet: false,
  custom: true,
});

export function customNetworks(): (NetworkInfo & { id: number; channels: number })[] {
  return all<CustomRow & { channels: number }>(
    "SELECT n.*, (SELECT COUNT(*) FROM channels c WHERE c.network = 'custom:' || n.id) channels FROM custom_networks n ORDER BY n.label",
  ).map((r) => ({ ...fromCustom(r), id: r.id, channels: r.channels }));
}

export function allNetworks(): NetworkInfo[] {
  return [...BUILTIN, ...customNetworks()];
}

/** Any key → its info. An unknown key (a removed network) still shows something sensible. */
export function network(key: string): NetworkInfo {
  const b = BUILTIN.find((n) => n.key === key);
  if (b) return b;
  const m = /^custom:(\d+)$/.exec(key);
  if (m) {
    const r = one<CustomRow>("SELECT * FROM custom_networks WHERE id = ?", Number(m[1]));
    if (r) return fromCustom(r);
  }
  const label = key === "other" ? "Other" : key;
  return { key, label, short: label, where: "the ad network", min: 0, canSet: false, custom: false };
}

export function isNetwork(key: string): boolean {
  if (BUILTIN.some((n) => n.key === key)) return true;
  const m = /^custom:(\d+)$/.exec(key);
  return !!m && !!one("SELECT id FROM custom_networks WHERE id = ?", Number(m[1]));
}

function check(label: string, minCents: number, where: string) {
  const l = label.trim();
  if (!l || l.length > 40) throw new BudgetError("Give the network a name (up to 40 characters).");
  if (BUILTIN.some((n) => n.label.toLowerCase() === l.toLowerCase() || n.short.toLowerCase() === l.toLowerCase()))
    throw new BudgetError(`${l} is already in the list.`);
  if (!Number.isInteger(minCents) || minCents < 0 || minCents > 100_000) throw new BudgetError("The minimum daily budget has to be between $0 and $1,000.");
  return { l, w: where.trim().slice(0, 120) };
}

export function addCustomNetwork(label: string, minCents: number, where: string): NetworkInfo {
  const { l, w } = check(label, minCents, where);
  if (one("SELECT id FROM custom_networks WHERE label = ?", l)) throw new BudgetError(`You already added ${l}.`);
  const r = run("INSERT INTO custom_networks (label, min_daily_cents, where_text, created_at) VALUES (?, ?, ?, ?)", l, minCents, w, Date.now());
  return network(`custom:${Number(r.lastInsertRowid)}`);
}

export function updateCustomNetwork(id: number, label: string, minCents: number, where: string): NetworkInfo {
  if (!one("SELECT id FROM custom_networks WHERE id = ?", id)) throw new BudgetError("That network is gone.");
  const { l, w } = check(label, minCents, where);
  if (one("SELECT id FROM custom_networks WHERE label = ? AND id <> ?", l, id)) throw new BudgetError(`You already have a network called ${l}.`);
  run("UPDATE custom_networks SET label = ?, min_daily_cents = ?, where_text = ? WHERE id = ?", l, minCents, w, id);
  return network(`custom:${id}`);
}

/** Only while no channel uses it — a channel's history shouldn't lose its network. */
export function removeCustomNetwork(id: number): string {
  const n = customNetworks().find((x) => x.id === id);
  if (!n) throw new BudgetError("That network is gone.");
  if (n.channels) throw new BudgetError(`${n.label} is used by ${n.channels} channel${n.channels === 1 ? "" : "s"}. It stays while they do.`);
  run("DELETE FROM custom_networks WHERE id = ?", id);
  return n.label;
}
