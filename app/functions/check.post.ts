import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
import { callFinApi } from "../lib/finapi";
import { APP_USERS } from "./_shared/access";
import { refuseCrossSite } from "./_shared/request";

/** Only people holding one of the app's Helix roles (functions/_shared/access.ts). */
export const access = APP_USERS;

// A person's check of what was read from one invoice, kept in invoice_checks via FIN-API
// "check". It decides nothing and moves nothing: it is what every read is scored against.

export const input = z.object({
  drive_item_id: z.string().min(1),
  file_name: z.string().max(300).default(""),
  // field -> 1 (shown value right), the correct value, or null (not on the page).
  labels: z.record(z.string(), z.union([z.literal(1), z.string().max(500), z.null()])),
  // The correct line items, sent only when the read ones were wrong.
  lines: z.array(z.object({
    description: z.string().max(500), quantity: z.number().nullable(), unit_price: z.number().nullable(), amount: z.number().nullable(),
  })).max(200).optional(),
  // Boxes drawn while checking: field name or line:<n>:<part> -> where it is printed, fractions of the page.
  boxes: z.record(z.string(), z.object({ page: z.number().int().min(1), left: z.number().min(0).max(1), top: z.number().min(0).max(1),
    width: z.number().positive().max(1), height: z.number().positive().max(1) })).optional(),
});

export const output = z.object({ ok: z.boolean(), message: z.string().default("") });

export default defineFunction<typeof input>(async (ctx) => {
  refuseCrossSite(ctx as any);
  // Attributed to the signed-in Tray user. Never a name typed in the browser.
  const who = (ctx as any).userId ?? (ctx as any).identity?.user?.id ?? "unidentified session";
  try {
    const r = await callFinApi<any>(ctx as any, {
      action: "check",
      drive_item_id: ctx.input.drive_item_id,
      file_name: ctx.input.file_name,
      labels: ctx.input.labels,
      ...(ctx.input.lines ? { lines: ctx.input.lines } : {}),
      ...(ctx.input.boxes && Object.keys(ctx.input.boxes).length ? { boxes: ctx.input.boxes } : {}),
      checked_by: who,
    });
    return { ok: r?.ok !== false, message: r?.message ?? "" };
  } catch (e: any) {
    return { ok: false, message: String(e?.message ?? e) };
  }
}, { input });
