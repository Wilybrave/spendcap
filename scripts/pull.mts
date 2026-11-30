// Pull every connected channel now (for cron, or by hand):  npm run pull
const { pullStale } = await import("../src/lib/connectors/pull.ts");
const out = await pullStale(true);
if (!out.length) console.log("No connected channels.");
for (const r of out) console.log(r.ok ? "ok  " : "FAIL", r.message);
process.exit(out.some((r) => !r.ok) ? 1 : 0);
