import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
import { callFinApi } from "../lib/finapi";
import { APP_USERS } from "./_shared/access";
import { refuseCrossSite } from "./_shared/request";

/** Only people holding one of the app's Helix roles (functions/_shared/access.ts). */
export const access = APP_USERS;

// Ask Tray again for the NetSuite vendor bill of an approved invoice, after NetSuite refused it
// when the invoice was approved (the PO's goods not received yet, say). FIN-NSB makes a bill
// only for an approved invoice and only when none exists for it, so pressing twice is safe.

export const input = z.object({ drive_item_id: z.string().min(1) });

export const output = z.object({
  ok: z.boolean(),
  message: z.string().default(""),
  bill: z.record(z.string(), z.unknown()).nullable().default(null),
});

export default defineFunction<typeof input>(async (ctx) => {
  refuseCrossSite(ctx as any);
  try {
    const r = await callFinApi<any>(ctx as any, { action: "post_bill", drive_item_id: ctx.input.drive_item_id });
    const bill = r?.record && typeof r.record === "object" ? r.record : null;
    // FIN-API replies before FIN-NSB has made the bill (2026-12-11), so ok no longer needs a bill id.
    return { ok: r?.ok !== false, message: r?.message ?? "", bill };
  } catch (e: any) {
    return { ok: false, message: String(e?.message ?? e), bill: null };
  }
}, { input });
