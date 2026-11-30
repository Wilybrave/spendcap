// Network keys live OUTSIDE the project, in ~/.spendcap/keys.json (folder 700, file 600) — never in the database
// and never in the repo. $SPENDCAP_KEYS points somewhere else (tests).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type MetaKeys = { access_token: string; api_version?: string };
export type GoogleKeys = {
  client_id: string;
  client_secret: string;
  refresh_token?: string;
  developer_token?: string; // optional since Google retired developer tokens (2026-09-09); sent if present
  login_customer_id?: string; // a manager (MCC) account id, only if you reach the ad account through one
  api_version?: string;
};
export type Keys = { meta?: MetaKeys; google?: GoogleKeys };

export function keysPath(): string {
  return process.env.SPENDCAP_KEYS || path.join(os.homedir(), ".spendcap", "keys.json");
}

export function readKeys(): Keys {
  try {
    return JSON.parse(fs.readFileSync(keysPath(), "utf8")) as Keys;
  } catch {
    return {};
  }
}

export function writeKeys(k: Keys) {
  const file = keysPath();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(k, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  fs.chmodSync(file, 0o600);
}

export function updateKeys(fn: (k: Keys) => Keys) {
  writeKeys(fn(readKeys()));
}

/** "EAAB…x9Qz" — enough to recognise a key, not enough to use it. */
export function mask(s?: string): string {
  if (!s) return "";
  return s.length <= 10 ? "••••" : `${s.slice(0, 4)}…${s.slice(-4)}`;
}
