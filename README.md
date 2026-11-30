# Spendcap

**One small ad budget across all your projects and ad networks — with a hard monthly cap that nothing can spend
past, not even your AI assistant.**

Built for indie makers paying for ads out of their own pocket ($1–10 a day) across a few things — a shop, an app,
a game — on Etsy, Amazon, Meta, Google, Reddit, TikTok and the rest. Each network has its own dashboard and its
own idea of success. Spendcap puts them on one page, against one monthly number, and tells you plainly where the
money is being wasted.

![Spendcap dashboard](docs/screenshot.png)

- **One pot, a hard cap.** Set this month's ad money. Every budget raise is checked against it
  (`spent so far + daily budgets × days left ≤ pot`) and refused if it doesn't fit — with the most that *does* fit.
- **Honest about small numbers.** Under 30 clicks it says "not enough data yet" instead of guessing. It flags waste
  early ($10 spent, no sales → pause?) and only suggests moving money once both channels have real data.
- **Claude can help, but can't spend.** An MCP server lets Claude (or any MCP client) read your numbers and
  *propose* a change. Proposals wait on the dashboard for your Apply. There is no tool that applies anything.
- **Meta and Google pull automatically** (read-only). Everything else you type in — or paste to Claude.
- **Local.** Runs on 127.0.0.1, one SQLite file, your keys in a file only you can read. No account, no cloud.

> Early and small. I built it for my own out-of-pocket ads. The Meta and Google connectors are tested against
> recorded API shapes, not yet against many real accounts — issues welcome.

## Try it

Needs Node 22.13+ (it uses the built-in `node:sqlite`).

```bash
git clone https://github.com/Wilybrave/spendcap
cd spendcap
npm install
npm run demo     # a made-up month of data → http://127.0.0.1:3311
npm run dev      # your real one (empty)   → http://127.0.0.1:3310
```

The first screen walks you through it: set the month's ad money, add what you advertise, add where it's advertised.

## Networks

Built in: Etsy Ads, Amazon Ads, eBay Promoted Listings, Walmart Connect, Pinterest Ads, Apple Search Ads, Roblox
Ads, Reddit Ads, TikTok Ads, Snapchat Ads, LinkedIn Ads, X Ads, Microsoft Ads, **Meta Ads**, **Google Ads** — and
any other you add yourself (Setup → Your own networks), with its own minimum daily budget.

| | Numbers | Budgets |
| --- | --- | --- |
| **Meta, Google** | pulled automatically (last 30 days, every 6 hours while the dashboard is in use, or `npm run pull`) | you set them on the network; Spendcap reminds you |
| **Everything else** | typed in: paste the "This month" totals the ad dashboard shows — only what's new since last time is kept | same |

Minimum daily budgets Spendcap enforces: Etsy, Amazon, Meta $1 · Reddit, Snapchat $5 · LinkedIn $10.
eBay's "General" campaigns charge a % of each sale instead of a daily budget: leave the budget at 0, enter spend.

### Connect Meta

Business Settings → Users → **System users** → add one, assign your ad account, **Generate token** with `ads_read`
(it doesn't expire). Paste it under Setup → Connections. Then on the Meta channel's card → *Pull numbers from Meta
automatically* → ad account id (`act_…`), optional campaign id, and which action counts as a result (`purchase` by
default; `lead`, `complete_registration`, …).

### Connect Google Ads

Google retired developer tokens on 2026-09-09; API access now comes from the Google Cloud project that owns your
OAuth client (new projects usually start at Explorer access, enough to read your own reports).

1. Google Cloud console → enable the **Google Ads API** → Credentials → OAuth client, type **Desktop app**.
2. Paste the client id + secret under Setup → Connections (a manager id only if you reach the account through one).
3. `npm run google-auth` → sign in with the Google account that runs the ads.
4. On the Google channel's card → customer id (`123-456-7890`), optional campaign id.

Results = conversions, revenue = conversion value, one row per campaign per day. Both connectors refuse
non-USD ad accounts for now.

Keys live in `~/.spendcap/keys.json` (mode 600) — never in the repo or the database. Pulls never change a budget.

## Claude / MCP

```bash
claude mcp add --scope user spendcap -- /path/to/spendcap/node_modules/.bin/tsx /path/to/spendcap/mcp/server.mts
```

| Tool | Does |
| --- | --- |
| `get_budget` | the pot, spent so far, where the month is heading, every channel + the most it can be raised to |
| `get_results` | views, clicks, results, spend, cost per result, revenue per $1 — per channel and per ad |
| `get_suggestions` | what the dashboard currently suggests, with reasons |
| `propose_change` | asks you to change one channel's daily budget — waits for your Apply; refused if it breaks the cap |
| `record_results` | saves numbers you paste ("here's my Etsy Ads row") |
| `pull_numbers` | refreshes Meta / Google now |
| `list_changes` | every budget change, who made it (you / Claude-with-your-OK), from → to |

## Rules of thumb

- $5+ spent with no clicks, or $10+ with clicks but no sales/sign-ups (last 30 days) → *pause it?*
- One listing with $3+ spent and no sales while others share the budget → *turn it off on the network?*
- Two channels **of the same project** with 30+ clicks each, one costing 2× more per result → *move $1/day* (same
  total). Different projects are never compared — a book sale and a game visit aren't the same result.
- A channel with a proposal from Claude waiting gets no competing suggestion.

## Development

```bash
npm test          # cap, proposals, suggestions, custom networks + Meta/Google connectors on fake responses
npm run typecheck
```

Next.js + `node:sqlite`. The core is plain TypeScript in `src/lib` (the web app and the MCP server share it);
connectors live in `src/lib/connectors`. Money is whole cents everywhere.

## License

MIT © Wilcodes LLC
