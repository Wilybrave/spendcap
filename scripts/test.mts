// Core checks: the cap, proposals, month-so-far entry, suggestions. Runs on a throwaway database.
//   npm test

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spendcap-test-"));
process.env.SPENDCAP_DB = path.join(dir, "t.db");
process.env.SPENDCAP_TODAY = "2026-12-11";

const { addProject, addChannel, setPot, setDailyBudget, capCheck, maxDailyFor, propose, decideProposal, listChanges, listProposals, BudgetError, dismiss } =
  await import("../src/lib/budget.ts");
const { recordStats, recordMonthToDate, results } = await import("../src/lib/stats.ts");
const { suggestions } = await import("../src/lib/suggest.ts");
const { applySuggestion } = await import("../src/lib/apply.ts");
const netMod = await import("../src/lib/networks.ts");

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log("  ok", name);
}

const DAY = "2026-12-11"; // 21 days left in December, counting the 11th
const kt = addProject("Sticker Shop");
const ph = addProject("Habit App");
const etsy = addChannel(kt.id, "etsy", "");
const meta = addChannel(ph.id, "meta", "sign-ups");
setPot("2026-12", 9000, "you"); // $90

test("pot carries into later months", () => {
  assert.equal(capCheck("2027-01-05").pot, 9000);
});

test("budget within the cap goes through and is logged; Etsy needs a manual set", () => {
  const r = setDailyBudget(etsy.id, 300, "you", "", DAY);
  assert.equal(r.to, 300);
  assert.equal(r.manual, true);
  assert.equal(listChanges()[0].to_cents, 300);
  assert.equal(capCheck(DAY).projected, 300 * 21);
});

test("Etsy minimum is $1/day (0 = pause is fine)", () => {
  assert.throws(() => setDailyBudget(etsy.id, 50, "you", "", DAY), BudgetError);
});

test("raising over the cap is refused, with the max that fits", () => {
  // $90 − $63 (Etsy) = $27 left over 21 days → $1.28/day max for Meta
  assert.equal(maxDailyFor(meta.id, DAY), 128);
  assert.throws(() => setDailyBudget(meta.id, 200, "you", "", DAY), /Over the cap/);
  setDailyBudget(meta.id, 128, "you", "", DAY);
  assert.ok(capCheck(DAY).ok);
});

test("spend counts against the cap", () => {
  recordStats([{ channel_id: etsy.id, day: "2026-12-01", spend_cents: 500, clicks: 4, views: 300 }], "manual");
  assert.equal(capCheck(DAY).spent, 500);
  assert.equal(capCheck(DAY).ok, false); // 500 + (300+128)*21 = 9488 > 9000
  // lowering is always allowed even when over
  setDailyBudget(meta.id, 100, "you", "", DAY);
});

test("proposals: over-cap refused at proposal time; apply logs as claude; MCP can't self-approve", () => {
  assert.throws(() => propose(meta.id, 1000, "more sign-ups", DAY), /break the cap/);
  const p = propose(meta.id, 0, "No sign-ups for $12 — pause it.", DAY);
  assert.equal(listProposals("pending").length, 1);
  const out = decideProposal(p.id, "apply", DAY);
  assert.equal(out.status, "applied");
  assert.equal(listChanges()[0].who, "claude");
  assert.throws(() => decideProposal(p.id, "apply", DAY), /already decided/);
});

test("a proposal that stopped fitting is blocked, not applied", () => {
  const p = propose(meta.id, 100, "try again small", DAY);
  setDailyBudget(etsy.id, 0, "you", "", DAY);
  setPot("2026-12", 9000, "you");
  // squeeze the pot so $1/day no longer fits
  setPot("2026-12", 600, "you");
  const out = decideProposal(p.id, "apply", DAY);
  assert.equal(out.status, "blocked");
  setPot("2026-12", 9000, "you");
});

test("month-so-far entry keeps only what's new", () => {
  recordMonthToDate({ channel_id: etsy.id, ad: "G2 Math", views: 100, clicks: 5, orders: 0, spend_cents: 150 }, "manual", "2026-12-05");
  const r = recordMonthToDate({ channel_id: etsy.id, ad: "G2 Math", views: 160, clicks: 9, orders: 1, revenue_cents: 799, spend_cents: 260 }, "manual", DAY);
  assert.equal(r.spend_cents, 110);
  assert.equal(r.clicks, 4);
  assert.throws(() => recordMonthToDate({ channel_id: etsy.id, ad: "G2 Math", spend_cents: 10 }, "manual", DAY), /lower than/);
});

test("can't enter a day both per-listing and whole-channel", () => {
  assert.throws(() => recordStats([{ channel_id: etsy.id, day: DAY, spend_cents: 1 }], "manual"), /count twice/);
});

test("results add up", () => {
  const r = results("2026-12-01", DAY, { channelId: etsy.id })[0];
  assert.equal(r.totals.spend_cents, 500 + 150 + 110);
  assert.equal(r.totals.orders, 1);
  assert.equal(r.ads[0].ad, "G2 Math");
});

test("small numbers: no 'move' suggestion, says wait instead", () => {
  setDailyBudget(etsy.id, 200, "you", "", DAY);
  const s = suggestions(DAY).suggestions;
  assert.ok(!s.some((x) => x.kind === "move"));
  assert.ok(s.some((x) => x.kind === "wait"));
});

test("waste: $10+ with clicks and no results → pause suggestion that applies", () => {
  setDailyBudget(meta.id, 100, "you", "", DAY);
  recordStats([{ channel_id: meta.id, day: "2026-12-08", spend_cents: 1200, clicks: 15, views: 900 }], "manual");
  const s = suggestions(DAY).suggestions.find((x) => x.kind === "pause" && x.actions[0]?.channel_id === meta.id);
  assert.ok(s, "expected a pause suggestion for Meta");
  applySuggestion(s!.key, DAY);
  assert.equal(capCheck(DAY).dailyTotal, 200);
});

test("move: only inside one project, only with 30+ clicks on both; total stays the same", () => {
  setPot("2026-12", 20000, "you");
  setDailyBudget(meta.id, 200, "you", "", DAY);
  recordStats([{ channel_id: etsy.id, day: "2026-12-09", spend_cents: 900, clicks: 40, orders: 6 }], "manual");
  recordStats([{ channel_id: meta.id, day: "2026-12-09", spend_cents: 900, clicks: 40, orders: 1 }], "manual");
  dismiss(`pause:${meta.id}:noresults`, 7, DAY);
  // Etsy (Sticker Shop) and Meta (Habit App) are different projects: never compared.
  assert.ok(!suggestions(DAY).suggestions.some((x) => x.kind === "move"));
  const amz = addChannel(kt.id, "amazon", "");
  setDailyBudget(amz.id, 200, "you", "", DAY);
  recordStats([{ channel_id: amz.id, day: "2026-12-09", spend_cents: 900, clicks: 40, orders: 1 }], "manual");
  const before = capCheck(DAY).dailyTotal;
  const s = suggestions(DAY).suggestions.find((x) => x.kind === "move");
  assert.ok(s, "expected a move suggestion inside Sticker Shop");
  assert.match(s!.title, /^Sticker Shop: move \$1\.00\/day from Amazon to Etsy/);
  applySuggestion(s!.key, DAY);
  assert.equal(capCheck(DAY).dailyTotal, before);
});

test("a pending Claude proposal hides competing move/pause cards for that channel", () => {
  const s = suggestions(DAY).suggestions.find((x) => x.kind === "move" || x.kind === "pause");
  if (!s) return;
  const p = propose(s.actions[0].channel_id, 0, "pause it while we look", DAY);
  assert.ok(!suggestions(DAY).suggestions.some((x) => x.key === s.key));
  decideProposal(p.id, "skip", DAY);
  assert.ok(suggestions(DAY).suggestions.some((x) => x.key === s.key));
});

test("skip hides a suggestion for a week", () => {
  const s = suggestions(DAY).suggestions[0];
  if (s) {
    dismiss(s.key, 7, DAY);
    assert.ok(!suggestions(DAY).suggestions.some((x) => x.key === s.key));
  }
});

test("custom networks: add, min enforced, names unique, can't remove while used", () => {
  const N = netMod;
  setPot("2026-12", 50000, "you");
  assert.throws(() => N.addCustomNetwork("Etsy", 0, ""), /already in the list/);
  const q = N.addCustomNetwork("Quora Ads", 300, "ads.quora.com");
  assert.throws(() => N.addCustomNetwork("quora ads", 0, ""), /already added/);
  const ch = addChannel(kt.id, q.key, "");
  assert.equal(N.network(ch.network).label, "Quora Ads");
  assert.throws(() => setDailyBudget(ch.id, 200, "you", "", DAY), /lowest daily budget there is \$3\.00/);
  setDailyBudget(ch.id, 300, "you", "", DAY);
  const id = Number(q.key.split(":")[1]);
  assert.throws(() => N.removeCustomNetwork(id), /used by 1 channel/);
  N.updateCustomNetwork(id, "Quora", 0, "");
  assert.equal(N.network(ch.network).short, "Quora");
  const spare = N.addCustomNetwork("Spare", 0, "");
  N.removeCustomNetwork(Number(spare.key.split(":")[1]));
  assert.equal(N.customNetworks().length, 1);
  assert.throws(() => addChannel(kt.id, "custom:999", ""), /Pick a network/);
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${passed} passed`);
