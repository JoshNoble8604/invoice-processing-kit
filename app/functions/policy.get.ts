import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
import { callFinApi } from "../lib/finapi";
import { APP_USERS } from "./_shared/access";

/** Only people holding one of the app's Helix roles (functions/_shared/access.ts). */
export const access = APP_USERS;

// The approval policy in force: who may correct, approve and administer, its history, and
// what the signed-in person may do with it. FIN-API reads it from approval_policy_versions and
// says when it failed its integrity check (then every approval is refused until it is saved again).

export const output = z.object({ ok: z.boolean(), message: z.string().default(""), view: z.any().nullable() });

export default defineFunction(async (ctx) => {
  const who = String((ctx as any).userId ?? (ctx as any).identity?.user?.id ?? "");
  try {
    const r = await callFinApi<any>(ctx as any, { action: "policy", user: who });
    return { ok: true, message: "", view: r?.record ?? null };
  } catch (e: any) {
    return { ok: false, message: String(e?.message ?? e), view: null };
  }
});
