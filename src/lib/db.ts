// Spendcap's data, one SQLite file (data/spendcap.db by default, or $SPENDCAP_DB).
//
//   projects     things you advertise (a shop, an app, a game…)
//   channels     one ad account/campaign per project per network, with its daily budget
//   pots         the month's total ad money (the hard cap)
//   daily_stats  numbers per channel, per ad/listing, per day (ad = "" means the channel as a whole)
//   changes      every budget change: who (you / claude / rule), when, from → to
//   proposals    changes Claude asked for; they wait for your yes on the dashboard
//   custom_networks  ad networks the user added themselves (built-in ones live in lib/networks.ts)
//
// Money is whole cents everywhere. Days are local "YYYY-MM-DD", months "YYYY-MM".
// The web app and the MCP server open the same file, so WAL + a busy timeout.

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

export type ProjectRow = { id: number; name: string; created_at: number };
export type ChannelRow = {
  id: number;
  project_id: number;
  network: string; // a built-in key ("etsy") or "custom:<id>" (lib/networks.ts)
  label: string;
  daily_budget_cents: number; // 0 = paused
  synced: number; // 0 = the budget here changed and still has to be set on the network by hand
  created_at: number;
  account_ref: string | null;
  campaign_ref: string | null;
  result_action: string | null;
  last_pull_at: number | null;
  last_pull_error: string | null;
};
export type StatRow = {
  channel_id: number;
  ad: string;
  day: string;
  views: number;
  clicks: number;
  orders: number;
  revenue_cents: number;
  spend_cents: number;
  source: string;
};
export type ChangeRow = {
  id: number;
  at: number;
  who: "you" | "claude";
  channel_id: number | null;
  kind: "daily_budget" | "pot";
  from_cents: number;
  to_cents: number;
  note: string;
};
export type ProposalRow = {
  id: number;
  created_at: number;
  channel_id: number;
  to_cents: number;
  reason: string;
  status: "pending" | "applied" | "skipped" | "blocked";
  decided_at: number | null;
  outcome: string | null;
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS channels (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  network TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  daily_budget_cents INTEGER NOT NULL DEFAULT 0 CHECK (daily_budget_cents >= 0),
  synced INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pots (
  month TEXT PRIMARY KEY,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0)
);
CREATE TABLE IF NOT EXISTS daily_stats (
  channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  ad TEXT NOT NULL DEFAULT '',
  day TEXT NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  clicks INTEGER NOT NULL DEFAULT 0,
  orders INTEGER NOT NULL DEFAULT 0,
  revenue_cents INTEGER NOT NULL DEFAULT 0,
  spend_cents INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'manual',
  PRIMARY KEY (channel_id, ad, day)
);
CREATE TABLE IF NOT EXISTS changes (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  who TEXT NOT NULL,
  channel_id INTEGER REFERENCES channels(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  from_cents INTEGER NOT NULL,
  to_cents INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS proposals (
  id INTEGER PRIMARY KEY,
  created_at INTEGER NOT NULL,
  channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  to_cents INTEGER NOT NULL CHECK (to_cents >= 0),
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  decided_at INTEGER,
  outcome TEXT
);
CREATE TABLE IF NOT EXISTS custom_networks (
  id INTEGER PRIMARY KEY,
  label TEXT NOT NULL UNIQUE COLLATE NOCASE,
  min_daily_cents INTEGER NOT NULL DEFAULT 0 CHECK (min_daily_cents >= 0),
  where_text TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS dismissed (
  key TEXT PRIMARY KEY,
  until_day TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS stats_day ON daily_stats(day);
`;

let db: DatabaseSync | null = null;

export function dbPath(): string {
  return process.env.SPENDCAP_DB || path.join(/*turbopackIgnore: true*/ process.cwd(), "data", "spendcap.db");
}

export function getDb(): DatabaseSync {
  if (db) return db;
  const file = dbPath();
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

/** Columns added after v1. Each runs once (SQLite has no ADD COLUMN IF NOT EXISTS). */
function migrate(d: DatabaseSync) {
  const has = new Set((d.prepare("PRAGMA table_info(channels)").all() as { name: string }[]).map((c) => c.name));
  const add = (col: string, def: string) => {
    if (!has.has(col)) d.exec(`ALTER TABLE channels ADD COLUMN ${col} ${def}`);
  };
  add("account_ref", "TEXT"); // Meta: ad account id · Google: customer id — set = numbers are pulled automatically
  add("campaign_ref", "TEXT"); // optional: only this campaign
  add("result_action", "TEXT"); // Meta: which action counts as a result (default "purchase")
  add("last_pull_at", "INTEGER");
  add("last_pull_error", "TEXT");
}

/** Tests only: drop the open handle so the next getDb() opens $SPENDCAP_DB fresh. */
export function resetDbForTests() {
  db?.close();
  db = null;
}

type Param = string | number | null;

export function all<T>(sql: string, ...params: Param[]): T[] {
  return getDb().prepare(sql).all(...params) as T[];
}
export function one<T>(sql: string, ...params: Param[]): T | undefined {
  return getDb().prepare(sql).get(...params) as T | undefined;
}
export function run(sql: string, ...params: Param[]) {
  return getDb().prepare(sql).run(...params);
}
let depth = 0;

/** All or nothing. Nested calls join the outer transaction. */
export function tx<T>(fn: () => T): T {
  if (depth > 0) return fn();
  const d = getDb();
  d.exec("BEGIN IMMEDIATE");
  depth++;
  try {
    const out = fn();
    d.exec("COMMIT");
    return out;
  } catch (e) {
    d.exec("ROLLBACK");
    throw e;
  } finally {
    depth--;
  }
}
