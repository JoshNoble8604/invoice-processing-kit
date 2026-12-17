import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
import { callFinApi } from "../lib/finapi";
import { APP_USERS } from "./_shared/access";

/** Only people holding one of the app's Helix roles (functions/_shared/access.ts). */
export const access = APP_USERS;

// The emails FIN-MAIL took from the AP mailbox, and what it did with each (mail_intake), via
// FIN-API "emails". The list comes back under `invoices` because FIN-API's API Management
// reply schema declares no other list.

export const output = z.object({
  ok: z.boolean(),
  message: z.string().default(""),
  emails: z.array(z.any()).default([]),
});

export default defineFunction(async (ctx) => {
  try {
    const data = await callFinApi<any>(ctx as any, { action: "emails" }, 60_000);
    return { ok: data?.ok !== false, message: data?.message ?? "", emails: Array.isArray(data?.invoices) ? data.invoices : [] };
  } catch (e: any) {
    return { ok: false, message: String(e?.message ?? e), emails: [] };
  }
});
