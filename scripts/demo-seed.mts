// Fills data/demo.db with a made-up month (dated around today) so you can try Spendcap without your own numbers.
//   npm run demo   → seeds, then starts the app on the demo database

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const file = path.join(root, "data", "demo.db");
for (const f of [file, `${file}-wal`, `${file}-shm`]) fs.rmSync(f, { force: true });
process.env.SPENDCAP_DB = file;

const B = await import("../src/lib/budget.ts");
const S = await import("../src/lib/stats.ts");
const N = await import("../src/lib/networks.ts");
const { addDays, monthOf, today } = await import("../src/lib/dates.ts");

const day = today();
const shop = B.addProject("Sticker Shop");
const app = B.addProject("Habit App");
const game = B.addProject("Indie Game");
const etsy = B.addChannel(shop.id, "etsy", "");
const amazon = B.addChannel(shop.id, "amazon", "");
const apple = B.addChannel(app.id, "apple", "");
const reddit = B.addChannel(app.id, "reddit", "r/productivity");
const roblox = B.addChannel(game.id, "roblox", "sponsored");
N.addCustomNetwork("Quora Ads", 0, "ads.quora.com");

B.setPot(monthOf(day), 30000, "you");
for (const [c, d] of [[etsy, 300], [amazon, 200], [apple, 200], [roblox, 200]] as const) {
  B.setDailyBudget(c.id, d, "you");
  B.markSynced(c.id);
}

let seed = 11;
const rnd = (n: number) => {
  seed = (seed * 9301 + 49297) % 233280;
  return Math.floor((seed / 233280) * n);
};
const rows: Parameters<typeof S.recordStats>[0] = [];
for (let i = 1; i <= 20; i++) {
  const d = addDays(day, -i);
  for (const [ad, sells] of [["Holographic cat stickers", true], ["Retro planet pack", false], ["Coffee lover set", false]] as const) {
    const clicks = rnd(3) + (sells ? 2 : 0);
    const sale = (sells && i % 4 === 0) || (ad === "Coffee lover set" && i % 9 === 0);
    rows.push({ channel_id: etsy.id, ad, day: d, views: 50 + rnd(80), clicks, orders: sale ? 1 : 0, revenue_cents: sale ? 899 : 0, spend_cents: Math.min(150, clicks * 25 + rnd(10)) });
  }
  const amzSale = i % 7 === 0;
  rows.push({ channel_id: amazon.id, day: d, views: 400 + rnd(300), clicks: 2 + rnd(4), orders: amzSale ? 1 : 0, revenue_cents: amzSale ? 1299 : 0, spend_cents: 150 + rnd(50) });
  rows.push({ channel_id: apple.id, day: d, views: 300 + rnd(200), clicks: 4 + rnd(6), orders: 1 + rnd(2), spend_cents: 180 + rnd(20) });
  rows.push({ channel_id: roblox.id, day: d, views: 2000 + rnd(1000), clicks: 18 + rnd(12), orders: 3 + rnd(4), spend_cents: 200 });
}
rows.push({ channel_id: reddit.id, day: addDays(day, -12), views: 2400, clicks: 21, orders: 0, spend_cents: 1180 });
S.recordStats(rows, "manual");
// The proposal quotes the demo's own numbers, like Claude would after get_results.
const [e, a] = S.results(addDays(day, -29), day, { projectId: shop.id }).map((r) => r.totals);
const per = (t: { spend_cents: number; orders: number }) => `$${(Math.round(t.spend_cents / t.orders) / 100).toFixed(2)}`;
B.propose(
  amazon.id,
  100,
  `Amazon is costing ${per(a)} per sale vs ${per(e)} on Etsy for the same stickers. Try $1/day there for a week and let Etsy carry the shop.`,
);
console.log("Demo data ready in data/demo.db");
