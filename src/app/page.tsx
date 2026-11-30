import { capCheck, listChanges, listChannels, listProjects, listProposals, maxDailyFor } from "@/lib/budget";
import { addDays, daysInMonth, lastOfMonth, monthName, today } from "@/lib/dates";
import { BUILTIN, customNetworks, network } from "@/lib/networks";
import { PULLABLE, pullStale, STALE_MS } from "@/lib/connectors/pull";
import { META_DEFAULT_RESULT } from "@/lib/connectors/meta";
import { keysPath, mask, readKeys } from "@/lib/keys";
import { after } from "next/server";
import { usd } from "@/lib/money";
import { ENOUGH_CLICKS, recentEntries } from "@/lib/stats";
import { suggestions } from "@/lib/suggest";
import { decide, doneSync, dropNetwork, editNetwork, pullNow, saveBudget, saveChannel, saveConnection, saveGoogleKeys, saveMetaKeys, saveNetwork, saveNumbers, savePot, saveProject, skipSuggestion, useSuggestion } from "./actions";

export const dynamic = "force-dynamic";

const pct = (n: number | null) => (n == null ? "—" : `${(n * 100).toFixed(1)}%`);
const maybe = (c: number | null) => (c == null ? "—" : usd(c));
function ago(ms: number): string {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h ago` : `${Math.round(h / 24)} days ago`;
}
const ratio = (n: number | null) => (n == null ? "—" : `${usd(Math.round(n * 100))}`);

/** 30 small bars, one per day. Days with nothing spent show as a faint tick so the gaps read as gaps. */
function Spark({ days, data }: { days: string[]; data: Map<string, number> }) {
  const vals = days.map((d) => data.get(d) ?? 0);
  const max = Math.max(1, ...vals);
  const bw = 3;
  const gap = 1.5;
  const h = 30;
  return (
    <svg className="spark" viewBox={`0 0 ${days.length * (bw + gap)} ${h}`} width={days.length * (bw + gap)} height={h} aria-label="Spend per day, last 30 days">
      {vals.map((v, i) => {
        const bh = v ? Math.max(2, (v / max) * (h - 2)) : 1;
        return <rect key={i} x={i * (bw + gap)} y={h - bh} width={bw} height={bh} rx={1} className={v ? "on" : "off"} />;
      })}
    </svg>
  );
}

export default async function Page({ searchParams }: { searchParams: Promise<{ note?: string; tone?: string }> }) {
  const { note, tone } = await searchParams;
  const day = today();
  const cap = capCheck(day);
  const projects = listProjects();
  const channels = listChannels();
  const { suggestions: sugg, channels: res } = suggestions(day);
  const pending = listProposals("pending");
  const unsynced = channels.filter((c) => !c.synced);
  const changes = listChanges(20);
  const entries = recentEntries(8);
  const customs = customNetworks();
  const keys = readKeys();
  // Connected Meta/Google channels refresh themselves after the page is sent, at most every 6 hours.
  if (channels.some((c) => PULLABLE.has(c.network) && c.account_ref && (!c.last_pull_at || Date.now() - c.last_pull_at > STALE_MS))) {
    after(() => pullStale().then(() => undefined));
  }
  const steps = [
    { done: cap.pot > 0, title: "Set this month's ad money", hint: "The most you'll spend this month, all projects together. It's a hard cap." },
    { done: projects.length > 0, title: "Add what you advertise", hint: "A shop, an app, a game — anything with its own ads." },
    { done: channels.length > 0, title: "Add where it's advertised", hint: "Etsy, Amazon, Meta… one per network. It starts paused." },
  ];
  const onboarding = steps.some((x) => !x.done);
  const next = steps.findIndex((x) => !x.done);
  const last30 = Array.from({ length: 30 }, (_, i) => addDays(day, i - 29));

  const spentPct = cap.pot ? Math.min(100, (cap.spent / cap.pot) * 100) : 0;
  const projPct = cap.pot ? Math.min(100, (cap.projected / cap.pot) * 100) : 0;
  const elapsedPct = ((daysInMonth(cap.month) - cap.daysLeft) / daysInMonth(cap.month)) * 100;
  const needs = pending.length + unsynced.length + sugg.filter((s) => s.kind !== "wait").length;
  const allAds = res.flatMap((r) => r.ads.map((a) => ({ ...a, channel: r.name })));

  return (
    <main>
      <header className="top">
        <span className="brand">Spendcap</span>
        <span className="muted">{monthName(cap.month)}</span>
      </header>

      {note && <p className={`note ${tone === "err" ? "err" : "ok"}`}>{note}</p>}

      {/* The pot */}
      <section className="pot">
        <div className="pot-numbers">
          <span className="big">{usd(cap.spent)}</span>
          <span className="of">
            spent of <strong>{usd(cap.pot)}</strong>
          </span>
        </div>
        <div className="bar" role="img" aria-label={`Spent ${usd(cap.spent)}, heading to ${usd(cap.projected)}, pot ${usd(cap.pot)}`}>
          <div className={`proj ${cap.ok ? "" : "over"}`} style={{ width: `${projPct}%` }} />
          <div className="spent" style={{ width: `${spentPct}%` }} />
          <div className="today" style={{ left: `${elapsedPct}%` }} title="Today" />
        </div>
        <p className="pace">
          {cap.pot === 0 ? (
            <>No ad money set for this month yet.</>
          ) : (
            <>
              Heading to <strong className={cap.ok ? "" : "bad"}>{usd(cap.projected)}</strong> by {lastOfMonth(cap.month).slice(5).replace("-", "/")} ·{" "}
              {usd(cap.dailyTotal)}/day across {channels.filter((c) => c.daily_budget_cents > 0).length} channel
              {channels.filter((c) => c.daily_budget_cents > 0).length === 1 ? "" : "s"} · {cap.daysLeft} day{cap.daysLeft === 1 ? "" : "s"} left ·{" "}
              {cap.ok ? <span className="good">{usd(cap.room)} unplanned</span> : <span className="bad">{usd(-cap.room)} over</span>}
            </>
          )}
        </p>
        <details className="inline">
          <summary>Change the pot</summary>
          <form action={savePot} className="row">
            <label>
              This month <input name="amount" inputMode="decimal" defaultValue={(cap.pot / 100).toFixed(2)} required />
            </label>
            <button>Save</button>
          </form>
          <p className="hint">Carries into next month until you change it. It&apos;s a hard cap: no budget can be raised past it.</p>
        </details>
      </section>

      {/* First run */}
      {onboarding && (
        <section className="start">
          <h2>Get started</h2>
          <ol className="steps">
            {steps.map((st, i) => (
              <li key={i} className={st.done ? "done" : i === next ? "now" : ""}>
                <span className="num">{st.done ? "✓" : i + 1}</span>
                <div className="step-body">
                  <p className="title">{st.title}</p>
                  {i === next && <p className="hint">{st.hint}</p>}
                  {i === next && i === 0 && (
                    <form action={savePot} className="row">
                      <label>Per month <input name="amount" inputMode="decimal" placeholder="e.g. 60" required autoFocus /></label>
                      <button>Save</button>
                    </form>
                  )}
                  {i === next && i === 1 && (
                    <form action={saveProject} className="row">
                      <label>Name <input name="name" placeholder="e.g. Sticker Shop" required maxLength={60} autoFocus /></label>
                      <button>Add</button>
                    </form>
                  )}
                  {i === next && i === 2 && (
                    <form action={saveChannel} className="row">
                      <label>
                        For
                        <select name="project_id" required>
                          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                        </select>
                      </label>
                      <label>
                        On
                        <select name="network">
                          {BUILTIN.map((n) => <option key={n.key} value={n.key}>{n.label}</option>)}
                        </select>
                      </label>
                      <label>Label <input name="label" placeholder="optional" maxLength={60} /></label>
                      <button>Add</button>
                    </form>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}

      {/* Needs you */}
      {(needs > 0 || sugg.length > 0) && (
        <section>
          <h2>{needs ? "Needs you" : "How it's going"}</h2>
          <ul className="cards">
            {pending.map((p) => (
              <li key={`p${p.id}`} className="card claude">
                <p className="eyebrow">Claude asks</p>
                <p className="title">
                  {p.channel}: {usd(p.from_cents)} → {usd(p.to_cents)}/day
                </p>
                <p className="reason">{p.reason}</p>
                <div className="actions">
                  <form action={decide}>
                    <input type="hidden" name="id" value={p.id} />
                    <button name="decision" value="apply">Apply</button>
                    <button name="decision" value="skip" className="quiet">Skip</button>
                  </form>
                </div>
              </li>
            ))}
            {unsynced.map((c) => (
              <li key={`u${c.id}`} className="card todo">
                <p className="eyebrow">Your turn in {network(c.network).where}</p>
                <p className="title">
                  Set {c.project}{c.label ? ` (${c.label})` : ""} to {usd(c.daily_budget_cents)}/day{c.daily_budget_cents === 0 ? " — pause it" : ""}
                </p>
                <div className="actions">
                  <form action={doneSync}>
                    <input type="hidden" name="channel_id" value={c.id} />
                    <button>Done</button>
                  </form>
                </div>
              </li>
            ))}
            {sugg.map((s) => (
              <li key={s.key} className={`card ${s.kind}`}>
                <p className="title">{s.title}</p>
                <p className="reason">{s.reason}</p>
                {s.kind !== "wait" && (
                  <div className="actions">
                    {s.actions.length > 0 && (
                      <form action={useSuggestion}>
                        <input type="hidden" name="key" value={s.key} />
                        <button>Apply</button>
                      </form>
                    )}
                    <form action={skipSuggestion}>
                      <input type="hidden" name="key" value={s.key} />
                      <button className="quiet">{s.actions.length ? "Skip" : "Got it"}</button>
                    </form>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Channels */}
      {!onboarding && <section id="channels">
        <h2>Channels</h2>

        {projects.map((p) => {
          const mine = res.filter((r) => r.project === p.name);
          return (
            <div key={p.id} className="project">
              <h3>{p.name}</h3>
              {mine.length === 0 && <p className="muted small">No channels yet.</p>}
              {mine.map((r) => {
                const c = channels.find((x) => x.id === r.channel_id)!;
                const t = r.totals;
                const max = maxDailyFor(c.id, day);
                return (
                  <div key={r.channel_id} className="channel">
                    <div className="ch-head">
                      <div>
                        <p className="ch-name">
                          {network(c.network).label}
                          {c.label && <span className="muted"> · {c.label}</span>}
                        </p>
                        <p className="small muted">
                          {c.daily_budget_cents ? `${usd(c.daily_budget_cents)}/day` : "Paused"} · {usd(t.spend_cents)} in 30 days
                        </p>
                      </div>
                      <Spark days={last30} data={new Map(r.by_day.map((d) => [d.day, d.spend_cents]))} />
                    </div>
                    <dl className="stats">
                      <div><dt>Views</dt><dd>{t.views.toLocaleString()}</dd></div>
                      <div><dt>Clicks</dt><dd>{t.clicks}</dd></div>
                      <div><dt>Click rate</dt><dd>{pct(t.click_rate)}</dd></div>
                      <div><dt>Results</dt><dd>{t.orders}</dd></div>
                      <div><dt>Per result</dt><dd>{maybe(t.cost_per_result)}</dd></div>
                      <div><dt>Revenue per $1</dt><dd>{ratio(t.return_per_dollar)}</dd></div>
                    </dl>
                    <div className="ch-foot">
                      <span className={`pill ${r.enough_data ? "ready" : ""}`}>
                        {r.enough_data ? "Enough data to judge" : `${t.clicks} of ${ENOUGH_CLICKS} clicks to judge`}
                      </span>
                      <form action={saveBudget} className="row compact">
                        <input type="hidden" name="channel_id" value={c.id} />
                        <label>
                          $/day <input name="daily" inputMode="decimal" defaultValue={(c.daily_budget_cents / 100).toFixed(2)} size={6} />
                        </label>
                        <button className="quiet">Set</button>
                        <span className="hint">
                          up to {usd(max)}
                          {network(c.network).min ? ` · min ${usd(network(c.network).min)}` : ""}
                        </span>
                      </form>
                    </div>
                    {PULLABLE.has(c.network) && (
                      <div className="conn">
                        {c.account_ref ? (
                          <div className="conn-status">
                            <span className={`dot ${c.last_pull_error ? "bad" : "ok"}`} />
                            <span className="small">
                              {c.last_pull_error ? (
                                <span className="bad">{c.last_pull_error}</span>
                              ) : c.last_pull_at ? (
                                <>Pulls automatically · last {ago(c.last_pull_at)}</>
                              ) : (
                                <>Connected · first pull on the next load</>
                              )}
                            </span>
                            <form action={pullNow}>
                              <input type="hidden" name="channel_id" value={c.id} />
                              <button className="quiet small-btn">Pull now</button>
                            </form>
                          </div>
                        ) : null}
                        <details className="inline">
                          <summary>{c.account_ref ? "Connection settings" : `Pull numbers from ${network(c.network).short} automatically`}</summary>
                          <form action={saveConnection} className="row">
                            <input type="hidden" name="channel_id" value={c.id} />
                            <label>
                              {c.network === "meta" ? "Ad account id" : "Customer id"}
                              <input name="account" defaultValue={c.account_ref ?? ""} placeholder={c.network === "meta" ? "act_1234567890" : "123-456-7890"} />
                            </label>
                            <label>
                              Campaign id <span className="muted">(optional)</span>
                              <input name="campaign" defaultValue={c.campaign_ref ?? ""} placeholder="whole account" size={14} />
                            </label>
                            {c.network === "meta" && (
                              <label>
                                Counts as a result
                                <input name="result_action" defaultValue={c.result_action ?? ""} placeholder={META_DEFAULT_RESULT} size={18} />
                              </label>
                            )}
                            <button>{c.account_ref ? "Save" : "Connect"}</button>
                          </form>
                          <p className="hint">
                            {c.network === "meta"
                              ? "Results = the Meta action you pick: purchase (default), lead, complete_registration, … Clear the account id to disconnect."
                              : "Results = Google Ads conversions; revenue = conversion value. Clear the customer id to disconnect."}{" "}
                            Pulls replace the last 30 days for this channel, so don&apos;t type numbers in for it by hand.
                          </p>
                        </details>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </section>}

      {/* Listings / ads */}
      {allAds.length > 0 && (
        <section>
          <h2>Listings &amp; ads · last 30 days</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Listing / ad</th><th>Views</th><th>Clicks</th><th>Rate</th><th>Results</th><th>Spend</th><th>Per result</th><th>Revenue</th>
                </tr>
              </thead>
              <tbody>
                {allAds.map((a) => (
                  <tr key={`${a.channel}${a.ad}`}>
                    <td>
                      <span className="ad-name">{a.ad}</span>
                      <span className="ad-ch">{a.channel}</span>
                    </td>
                    <td>{a.views.toLocaleString()}</td>
                    <td>{a.clicks}</td>
                    <td>{pct(a.click_rate)}</td>
                    <td>{a.orders}</td>
                    <td>{usd(a.spend_cents)}</td>
                    <td>{maybe(a.cost_per_result)}</td>
                    <td>{a.revenue_cents ? usd(a.revenue_cents) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Enter numbers */}
      {channels.length > 0 && <section id="numbers">
        <details className="sheet" open={channels.length > 0 && entries.length === 0}>
          <summary>
            <h2>Enter numbers</h2>
          </summary>
          {channels.length === 0 ? (
            <p className="muted">Add a channel first.</p>
          ) : (
            <form action={saveNumbers} className="grid">
              <label className="wide">
                Channel
                <select name="channel_id" required defaultValue="">
                  <option value="" disabled>Pick one</option>
                  {channels.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.project} · {network(c.network).label}{c.label ? ` (${c.label})` : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label className="wide">
                What you&apos;re typing
                <select name="mode" defaultValue="month">
                  <option value="month">&quot;This month&quot; totals, as the ad dashboard shows them</option>
                  <option value="day">One day&apos;s numbers</option>
                </select>
              </label>
              <label className="wide">
                Listing / ad <span className="muted">(optional — blank = the whole channel)</span>
                <input name="ad" placeholder="e.g. Holographic cat stickers" />
              </label>
              <label>
                Day <span className="muted">(one-day only)</span>
                <input name="day" type="date" defaultValue={day} max={day} />
              </label>
              <label>Spend $<input name="spend" inputMode="decimal" placeholder="0.00" required /></label>
              <label>Views<input name="views" inputMode="numeric" placeholder="0" /></label>
              <label>Clicks<input name="clicks" inputMode="numeric" placeholder="0" /></label>
              <label>Results <span className="muted">(sales / sign-ups)</span><input name="orders" inputMode="numeric" placeholder="0" /></label>
              <label>Revenue $<input name="revenue" inputMode="decimal" placeholder="0.00" /></label>
              <div className="wide"><button>Save numbers</button></div>
              <p className="hint wide">
                Etsy: Shop Manager → Marketing → Etsy Ads, set the dates to &quot;This month&quot;, and copy each listing&apos;s row. Type the same totals again any day —
                only what&apos;s new since last time is kept.
              </p>
            </form>
          )}
          {entries.length > 0 && (
            <div className="table-wrap">
              <table className="small">
                <thead>
                  <tr><th>Day</th><th>Channel</th><th>Listing</th><th>Spend</th><th>Clicks</th><th>Results</th><th>From</th></tr>
                </thead>
                <tbody>
                  {entries.map((e) => (
                    <tr key={`${e.channel_id}${e.ad}${e.day}`}>
                      <td>{e.day.slice(5)}</td><td>{e.name}</td><td>{e.ad || "—"}</td><td>{usd(e.spend_cents)}</td><td>{e.clicks}</td><td>{e.orders}</td><td>{e.source}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </details>
      </section>}

      {/* Log */}
      {changes.length > 0 && (
        <section>
          <details className="sheet">
            <summary><h2>Change log</h2></summary>
            <ul className="log">
              {changes.map((c) => (
                <li key={c.id}>
                  <span className="muted small">{new Date(c.at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
                  <span className={`who ${c.who}`}>{c.who === "claude" ? "Claude" : "You"}</span>
                  <span>
                    {c.kind === "pot" ? "Pot" : c.channel}: {usd(c.from_cents)} → {usd(c.to_cents)}{c.kind === "pot" ? "" : "/day"}
                    {c.note && <span className="muted"> — {c.note}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        </section>
      )}

      {/* Setup */}
      <section id="setup">
        <details className="sheet">
          <summary><h2>Setup</h2></summary>
          <form action={saveProject} className="row">
            <label>New project <input name="name" placeholder="e.g. Sticker Shop" required maxLength={60} /></label>
            <button>Add</button>
          </form>
          {projects.length > 0 && (
            <form action={saveChannel} className="row">
              <label>
                Channel for
                <select name="project_id" required>
                  {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
              <label>
                on
                <select name="network">
                  {customs.length > 0 && (
                    <optgroup label="Yours">
                      {customs.map((n) => <option key={n.key} value={n.key}>{n.label}</option>)}
                    </optgroup>
                  )}
                  <optgroup label="Built in">
                    {BUILTIN.map((n) => <option key={n.key} value={n.key}>{n.label}</option>)}
                  </optgroup>
                </select>
              </label>
              <label>Label <input name="label" placeholder="optional" maxLength={60} /></label>
              <button>Add</button>
            </form>
          )}
          <div className="networks" id="connections">
            <h4>Connections</h4>
            <p className="hint">Keys stay on this computer in <code>{keysPath().replace(/^\/home\/[^/]+/, "~")}</code> (only you can read it). Read-only: nothing here can change a budget.</p>
            <form action={saveMetaKeys} className="row net">
              <label className="grow">
                Meta access token {keys.meta?.access_token && <span className="good">· saved {mask(keys.meta.access_token)}</span>}
                <input name="access_token" type="password" autoComplete="off" placeholder={keys.meta ? "leave blank to keep" : "needs ads_read"} />
              </label>
              <label>API version <input name="api_version" defaultValue={keys.meta?.api_version ?? ""} placeholder="v27.0" size={7} /></label>
              <button className="quiet">Save</button>
              {keys.meta && <button className="quiet" name="forget" value="1">Remove</button>}
            </form>
            <p className="hint">
              Meta: Business Settings → Users → System users → add one, give it your ad account, Generate token with <code>ads_read</code> (doesn&apos;t expire).
              Or a long-lived token from the Graph API Explorer (60 days).
            </p>
            <form action={saveGoogleKeys} className="row net">
              <label className="grow">
                Google OAuth client id
                <input name="client_id" defaultValue={keys.google?.client_id ?? ""} placeholder="…apps.googleusercontent.com" />
              </label>
              <label>
                Client secret {keys.google?.client_secret && <span className="good">· saved</span>}
                <input name="client_secret" type="password" autoComplete="off" placeholder={keys.google ? "leave blank to keep" : ""} size={14} />
              </label>
              <label>
                Manager id
                <input name="login_customer_id" defaultValue={keys.google?.login_customer_id ?? ""} placeholder="optional" size={12} />
              </label>
              <label>
                Dev token
                <input name="developer_token" type="password" autoComplete="off" placeholder={keys.google?.developer_token ? "saved" : "optional"} size={12} />
              </label>
              <label>API version <input name="api_version" defaultValue={keys.google?.api_version ?? ""} placeholder="v26" size={5} /></label>
              <button className="quiet">Save</button>
              {keys.google && <button className="quiet" name="forget" value="1">Remove</button>}
            </form>
            <p className="hint">
              Google: in Google Cloud, turn on the Google Ads API, make an OAuth client of type <em>Desktop app</em>, paste its id + secret here, then run{" "}
              <code>npm run google-auth</code> in the project folder and sign in.{" "}
              {keys.google ? (keys.google.refresh_token ? <span className="good">Signed in ✓</span> : <span className="bad">Not signed in yet.</span>) : null}
            </p>
          </div>
          <div className="networks">
            <h4>Your own networks</h4>
            <p className="hint">Not in the list? Add it. The minimum is only enforced if you set one.</p>
            {customs.map((n) => (
              <form key={n.id} action={editNetwork} className="row net">
                <input type="hidden" name="id" value={n.id} />
                <label>Name <input name="label" defaultValue={n.label} required maxLength={40} /></label>
                <label>Min $/day <input name="min" inputMode="decimal" defaultValue={(n.min / 100).toFixed(2)} size={6} /></label>
                <label className="grow">Where you set budgets <input name="where" defaultValue={n.where === n.label ? "" : n.where} maxLength={120} /></label>
                <button className="quiet">Save</button>
                <button className="quiet" formAction={dropNetwork} disabled={n.channels > 0} title={n.channels ? "In use by a channel" : "Remove"}>
                  Remove
                </button>
              </form>
            ))}
            <form action={saveNetwork} className="row net">
              <label>Name <input name="label" placeholder="e.g. Quora Ads" required maxLength={40} /></label>
              <label>Min $/day <input name="min" inputMode="decimal" placeholder="0.00" size={6} /></label>
              <label className="grow">Where you set budgets <input name="where" placeholder="optional, e.g. ads.quora.com" maxLength={120} /></label>
              <button>Add network</button>
            </form>
          </div>
          <p className="hint">
            Claude can read all of this and suggest changes through the MCP (<code>npm run mcp</code>). Its changes wait here for your Apply — it can&apos;t spend on its own.
          </p>
        </details>
      </section>
    </main>
  );
}
