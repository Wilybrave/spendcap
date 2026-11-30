"use server";

import { redirect } from "next/navigation";
import {
  addChannel,
  addProject,
  appliedMessage,
  BudgetError,
  channelName,
  decideProposal,
  dismiss,
  markSynced,
  setDailyBudget,
  setPot,
} from "@/lib/budget";
import { applySuggestion } from "@/lib/apply";
import { monthOf, today } from "@/lib/dates";
import { toCents, usd } from "@/lib/money";
import { addCustomNetwork, removeCustomNetwork, updateCustomNetwork } from "@/lib/networks";
import { recordMonthToDate, recordStats } from "@/lib/stats";
import { connectChannel, pullChannel } from "@/lib/connectors/pull";
import { updateKeys } from "@/lib/keys";

function done(note: string, tone: "ok" | "err" = "ok", hash = ""): never {
  redirect(`/?note=${encodeURIComponent(note)}&tone=${tone}${hash ? `#${hash}` : ""}`);
}

async function act(fn: () => string | Promise<string>, hash = ""): Promise<never> {
  let note: string;
  let tone: "ok" | "err" = "ok";
  try {
    note = await fn();
  } catch (e) {
    if (!(e instanceof BudgetError)) throw e;
    note = e.message;
    tone = "err";
  }
  done(note, tone, hash);
}

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const int = (f: FormData, k: string) => {
  const s = str(f, k);
  if (!s) return 0;
  if (!/^\d+$/.test(s)) throw new BudgetError(`"${s}" isn't a whole number.`);
  return Number(s);
};
const money = (f: FormData, k: string, label: string) => {
  const s = str(f, k);
  if (!s) return 0;
  const c = toCents(s);
  if (c == null) throw new BudgetError(`${label}: "${s}" isn't an amount.`);
  return c;
};

export async function savePot(f: FormData) {
  await act(() => {
    const cents = money(f, "amount", "Pot");
    setPot(monthOf(today()), cents, "you");
    return `This month's pot is ${usd(cents)}.`;
  });
}

export async function saveProject(f: FormData) {
  await act(() => `Added ${addProject(str(f, "name")).name}.`, "setup");
}

export async function saveChannel(f: FormData) {
  await act(() => {
    const c = addChannel(int(f, "project_id"), str(f, "network"), str(f, "label"));
    return `Added ${channelName(c)}. It starts paused — give it a daily budget below.`;
  }, "channels");
}

export async function saveBudget(f: FormData) {
  await act(() => {
    const r = setDailyBudget(int(f, "channel_id"), money(f, "daily", "Daily budget"), "you");
    return appliedMessage(r);
  }, "channels");
}

export async function doneSync(f: FormData) {
  await act(() => {
    markSynced(int(f, "channel_id"));
    return "Marked as set.";
  });
}

export async function decide(f: FormData) {
  await act(() => {
    const decision = str(f, "decision") === "apply" ? "apply" : "skip";
    const r = decideProposal(int(f, "id"), decision);
    if (r.status === "blocked") throw new BudgetError(`Not applied — ${r.message}`);
    return r.message;
  });
}

export async function useSuggestion(f: FormData) {
  await act(() => applySuggestion(str(f, "key")));
}

export async function skipSuggestion(f: FormData) {
  await act(() => {
    dismiss(str(f, "key"));
    return "Hidden for a week.";
  });
}

export async function saveNumbers(f: FormData) {
  await act(() => {
    const base = {
      channel_id: int(f, "channel_id"),
      ad: str(f, "ad"),
      views: int(f, "views"),
      clicks: int(f, "clicks"),
      orders: int(f, "orders"),
      revenue_cents: money(f, "revenue", "Revenue"),
      spend_cents: money(f, "spend", "Spend"),
    };
    if (!base.channel_id) throw new BudgetError("Pick a channel.");
    if (str(f, "mode") === "day") {
      recordStats([{ ...base, day: str(f, "day") || today() }], "manual");
      return `Saved ${str(f, "day") || today()}.`;
    }
    const row = recordMonthToDate(base, "manual");
    return `Saved. New since last time: ${usd(row.spend_cents)} spent, ${row.clicks} clicks, ${row.orders} results.`;
  }, "numbers");
}

export async function saveNetwork(f: FormData) {
  await act(() => `Added ${addCustomNetwork(str(f, "label"), money(f, "min", "Minimum"), str(f, "where")).label}. Pick it when you add a channel.`, "setup");
}

export async function editNetwork(f: FormData) {
  await act(() => `Saved ${updateCustomNetwork(int(f, "id"), str(f, "label"), money(f, "min", "Minimum"), str(f, "where")).label}.`, "setup");
}

export async function dropNetwork(f: FormData) {
  await act(() => `Removed ${removeCustomNetwork(int(f, "id"))}.`, "setup");
}

export async function saveConnection(f: FormData) {
  await act(async () => {
    const id = int(f, "channel_id");
    const msg = connectChannel(id, str(f, "account"), str(f, "campaign"), str(f, "result_action"));
    if (!str(f, "account")) return msg;
    const r = await pullChannel(id);
    if (!r.ok) throw new BudgetError(`Saved, but the first pull failed: ${r.message}`);
    return `${msg} ${r.message}`;
  }, "channels");
}

export async function pullNow(f: FormData) {
  await act(async () => {
    const r = await pullChannel(int(f, "channel_id"));
    if (!r.ok) throw new BudgetError(r.message);
    return r.message;
  }, "channels");
}

const keep = (v: string, old?: string) => (v ? v : old);

export async function saveMetaKeys(f: FormData) {
  await act(() => {
    if (str(f, "forget")) {
      updateKeys((k) => ({ ...k, meta: undefined }));
      return "Meta token removed from this computer.";
    }
    const token = str(f, "access_token");
    updateKeys((k) => {
      const t = keep(token, k.meta?.access_token);
      if (!t) throw new BudgetError("Paste a Meta access token.");
      return { ...k, meta: { access_token: t, api_version: str(f, "api_version") || undefined } };
    });
    return "Meta token saved (in ~/.spendcap/keys.json, readable only by you).";
  }, "connections");
}

export async function saveGoogleKeys(f: FormData) {
  await act(() => {
    if (str(f, "forget")) {
      updateKeys((k) => ({ ...k, google: undefined }));
      return "Google keys removed from this computer.";
    }
    updateKeys((k) => {
      const old = k.google;
      const client_id = str(f, "client_id") || old?.client_id || "";
      const client_secret = keep(str(f, "client_secret"), old?.client_secret) || "";
      if (!client_id || !client_secret) throw new BudgetError("Google needs the OAuth client id and secret.");
      const sameClient = old?.client_id === client_id;
      return {
        ...k,
        google: {
          client_id,
          client_secret,
          refresh_token: sameClient ? old?.refresh_token : undefined,
          developer_token: keep(str(f, "developer_token"), old?.developer_token),
          login_customer_id: str(f, "login_customer_id") || undefined,
          api_version: str(f, "api_version") || undefined,
        },
      };
    });
    return "Google keys saved. Next: run `npm run google-auth` in the project folder to sign in.";
  }, "connections");
}
