import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
import { callFinApi } from "../lib/finapi";
import { APP_USERS } from "./_shared/access";
import { refuseCrossSite } from "./_shared/request";

/** Only people holding one of the app's Helix roles (functions/_shared/access.ts). */
export const access = APP_USERS;

// "Read it again": FIN-API checks the person has an invoice role and starts FIN-REREAD-ONE, which
// reads the invoice again from the page words saved when it was first read (no new OCR) and
// keeps every correction, confirmation and decision. A settled invoice is not changed.
// Attributed to the signed-in Tray user, never a name typed in the browser.

export const input = z.object({
  drive_item_id: z.string().min(1).max(200),
  file_name: z.string().max(300).default(""),
});

export const output = z.object({ ok: z.boolean(), message: z.string().default("") });

export default defineFunction<typeof input>(async (ctx) => {
  refuseCrossSite(ctx as any);
  const who = String((ctx as any).userId ?? (ctx as any).identity?.user?.id ?? "");
  try {
    const r = await callFinApi<any>(ctx as any, {
      action: "reread", user: who, drive_item_id: ctx.input.drive_item_id, file_name: ctx.input.file_name,
    });
    return { ok: r?.ok === true, message: String(r?.message ?? "") };
  } catch (e: any) {
    return { ok: false, message: String(e?.message ?? e) };
  }
}, { input });
