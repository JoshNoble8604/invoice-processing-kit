import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
import { signingKey } from "../lib/signing";

// The public half of the key this app signs FIN-API requests with, and its id. Not a secret:
// the release script copies it into the Tray project's Configuration data (app_signing_keys),
// which is what FIN-API trusts. The private half never leaves this project's key-value store.
export const output = z.object({ kid: z.string(), public_key: z.string(), app_signing_keys_entry: z.string() });

export default defineFunction(async (ctx) => {
  const k = await signingKey(ctx.kv() as any);
  return { kid: k.kid, public_key: k.public_key, app_signing_keys_entry: JSON.stringify({ [k.kid]: k.public_key }) };
});
