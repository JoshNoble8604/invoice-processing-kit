import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
import { callFinApi } from "../lib/finapi";
import { APP_USERS } from "./_shared/access";

/** Only people holding one of the app's Helix roles (functions/_shared/access.ts). */
export const access = APP_USERS;

// The field settings in force: custom fields, labels, guidance for the model and hidden fields,
// with their history and whether the signed-in person may change them. FIN-API reads them from
// field_settings_versions and says when they failed their integrity check.

export const output = z.object({ ok: z.boolean(), message: z.string().default(""), view: z.any().nullable() });

export default defineFunction(async (ctx) => {
  const who = String((ctx as any).userId ?? (ctx as any).identity?.user?.id ?? "");
  try {
    const r = await callFinApi<any>(ctx as any, { action: "fields", user: who });
    return { ok: true, message: "", view: r?.record ?? null };
  } catch (e: any) {
    return { ok: false, message: String(e?.message ?? e), view: null };
  }
});
