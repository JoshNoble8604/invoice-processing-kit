// Signs every request the app sends to FIN-API (security finding F-01, 2026-12-11).
//
// FIN-API used to trust the user id in the request, so the API Management client token alone
// could act as anyone. Now the request is signed here with an Ed25519 key that only this Helix
// project holds, in its key-value store, and FIN-API checks the signature against the public
// keys in the Tray project's Configuration data (app_signing_keys). The user in the request is
// taken from the signed-in session, never from what the browser sent.
//
// The key is made the first time it is needed. GET /signing-key shows its public half and id,
// which the release script puts in app_signing_keys. Each Helix project (staging, production)
// has its own store, so its own key.

import { createHash, createPrivateKey, generateKeyPairSync, sign } from "node:crypto";

/** Must equal FIN_API_CONTRACT in lib/validation.js (tests/signing-app.test.ts checks). */
export const FIN_API_CONTRACT = 2;

const KV_KEY = "app_signing_key";

export type SigningKey = { kid: string; public_key: string; private_pkcs8: string };
type Kv = { getItem(k: string): Promise<unknown>; setItem(k: string, v: unknown): Promise<void> };

export function newSigningKey(): SigningKey {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(12);
  const public_key = Buffer.from(raw).toString("base64");
  const kid = "app-" + createHash("sha256").update(raw).digest("hex").slice(0, 16);
  const private_pkcs8 = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  return { kid, public_key, private_pkcs8 };
}

export async function signingKey(kv: Kv): Promise<SigningKey> {
  const have = (await kv.getItem(KV_KEY)) as SigningKey | null;
  if (have?.kid && have.private_pkcs8) return have;
  await kv.setItem(KV_KEY, newSigningKey());
  // Read back, so two first requests at once end up on whichever key was stored last.
  return (await kv.getItem(KV_KEY)) as SigningKey;
}

export function signRequest(key: SigningKey, request: Record<string, unknown>, now = Date.now()) {
  const payload = JSON.stringify({ ...request, contract: FIN_API_CONTRACT });
  const message = `fin-api.v1\n${key.kid}\n${now}\n${payload}`;
  const pk = createPrivateKey({ key: Buffer.from(key.private_pkcs8, "base64"), format: "der", type: "pkcs8" });
  const sig = sign(null, Buffer.from(message, "utf8"), pk).toString("base64");
  return { signed: { kid: key.kid, ts: now, payload, sig } };
}

/** The signed-in user, from the session. "" when there is none (a scheduled run). */
export function sessionUser(ctx: any): string {
  return String(ctx?.identity?.user?.id ?? ctx?.userId ?? "");
}

/** The Helix role ids the signed-in user holds on this app ([] for none, or no session). */
export function sessionRoles(ctx: any): string[] {
  const r = ctx?.identity?.user?.roles;
  return Array.isArray(r) ? r.map((x: unknown) => String(x)) : [];
}
