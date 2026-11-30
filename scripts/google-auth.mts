// One-time Google sign-in: opens a consent screen, catches the answer on 127.0.0.1, saves the refresh token to
// ~/.spendcap/keys.json. Needs a Google Cloud OAuth client of type "Desktop app" saved under Setup → Connections.
//   npm run google-auth

import crypto from "node:crypto";
import http from "node:http";
import { spawn } from "node:child_process";
import type { AddressInfo } from "node:net";

const { readKeys, updateKeys } = await import("../src/lib/keys.ts");
const { GOOGLE_SCOPE } = await import("../src/lib/connectors/google.ts");

const g = readKeys().google;
if (!g?.client_id || !g.client_secret) {
  console.error("Add the Google OAuth client id + secret first: dashboard → Setup → Connections → Google.");
  process.exit(1);
}

const verifier = crypto.randomBytes(32).toString("base64url");
const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
const state = crypto.randomBytes(16).toString("hex");

const server = http.createServer();
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const redirect = `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`;

const url =
  "https://accounts.google.com/o/oauth2/v2/auth?" +
  new URLSearchParams({
    client_id: g.client_id,
    redirect_uri: redirect,
    response_type: "code",
    scope: GOOGLE_SCOPE,
    access_type: "offline",
    prompt: "consent",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  });

console.log("\nOpen this and sign in with the Google account that runs your ads:\n\n" + url + "\n");
try {
  spawn("xdg-open", [url], { stdio: "ignore", detached: true }).unref();
} catch {
  /* just use the printed link */
}

const code = await new Promise<string>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("Timed out after 5 minutes.")), 5 * 60_000);
  server.on("request", (req, res) => {
    const u = new URL(req.url ?? "/", redirect);
    if (u.pathname !== "/callback") return void res.writeHead(404).end();
    const err = u.searchParams.get("error");
    const c = u.searchParams.get("code");
    const ok = !err && c && u.searchParams.get("state") === state;
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(ok ? "<p style='font:16px system-ui'>Connected. You can close this tab.</p>" : `<p style='font:16px system-ui'>Didn't work: ${err ?? "state mismatch"}.</p>`);
    clearTimeout(timer);
    if (ok) resolve(c!);
    else reject(new Error(err ?? "State didn't match — try again."));
  });
});
server.close();

const res = await fetch("https://oauth2.googleapis.com/token", {
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ code, client_id: g.client_id, client_secret: g.client_secret, redirect_uri: redirect, grant_type: "authorization_code", code_verifier: verifier }),
});
const body = (await res.json()) as { refresh_token?: string; error?: string; error_description?: string };
if (!body.refresh_token) {
  console.error("Google didn't return a refresh token:", body.error_description || body.error || res.status);
  process.exit(1);
}
updateKeys((k) => ({ ...k, google: { ...k.google!, refresh_token: body.refresh_token } }));
console.log("Saved. Google Ads channels can pull now — press Pull on one, or reload the dashboard.");
