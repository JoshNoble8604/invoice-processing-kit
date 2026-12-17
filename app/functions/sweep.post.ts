import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
import { callFinApi } from "../lib/finapi";
import { APP_USERS } from "./_shared/access";
import { refuseCrossSite } from "./_shared/request";

/** Only people holding one of the app's Helix roles (functions/_shared/access.ts). */
export const access = APP_USERS;

// "Check the inbox now". Intake already runs on SharePoint's change notifications and an
// hourly sweep; this is for a demo that cannot wait a minute.
export const output = z.object({ ok: z.boolean(), dispatched: z.number().default(0), message: z.string().default("") });

export default defineFunction(async (ctx) => {
  refuseCrossSite(ctx as any);
  try {
    const r = await callFinApi<any>(ctx as any, { action: "sweep" }, 90_000);
    const d = r?.dispatched;
    const count = typeof d?.dispatched_count === "number" ? d.dispatched_count : Array.isArray(d?.dispatched) ? d.dispatched.length : 0;
    return { ok: true, dispatched: count, message: "" };
  } catch (e: any) {
    return { ok: false, dispatched: 0, message: String(e?.message ?? e) };
  }
});
