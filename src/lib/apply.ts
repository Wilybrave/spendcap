// Applying a suggestion: recomputed on the server from the key (never trusts amounts from the page), all or nothing.

import { appliedMessage, BudgetError, setDailyBudget } from "./budget";
import { tx } from "./db";
import { today as todayDay } from "./dates";
import { suggestions } from "./suggest";

export function applySuggestion(key: string, day = todayDay()): string {
  const s = suggestions(day).suggestions.find((x) => x.key === key);
  if (!s) throw new BudgetError("That suggestion no longer applies (the numbers changed). Have another look.");
  if (!s.actions.length) throw new BudgetError("That one is advice only — do it on the ad network itself.");
  return tx(() => s.actions.map((a) => appliedMessage(setDailyBudget(a.channel_id, a.to_cents, "you", s.title, day))).join(" "));
}
