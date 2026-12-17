import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
import { callFinApi } from "../lib/finapi";
import { REJECT_CODES } from "../lib/rejections";
import { APP_USERS } from "./_shared/access";
import { refuseCrossSite } from "./_shared/request";

/** Only people holding one of the app's Helix roles (functions/_shared/access.ts). */
export const access = APP_USERS;

// A reviewer's decision, recorded against the extraction row in Tray and acted on there:
// approve files the PDF to Processed, reject to Exceptions. Corrections travel as
// field → new value; FIN-API keeps the old value beside the new one, marked by: "human".
// Boxes travel the same way: field → the box drawn on the page, kept beside the one replaced.

export const input = z.object({
  drive_item_id: z.string().min(1),
  // save records corrections only; verify_bank records a call-back to the vendor (no corrections).
  // Who may do which is decided by FIN-API from the project's approval policy, never here.
  // resolve_rejection closes an invoice's open rejection with what was done (note), by its owner or an admin.
  decision: z.enum(["approve", "reject", "save", "verify_bank", "resolve_rejection"]),
  // Required to reject (FIN-API refuses without it): why, from lib/rejections.ts.
  reason: z.enum(REJECT_CODES).optional(),
  corrections: z.record(z.string(), z.string()).default({}),
  // Boxes the reviewer drew: field -> where it is printed, in fractions of the page.
  boxes: z.record(z.string(), z.object({
    page: z.number().int().min(1), left: z.number().min(0).max(1), top: z.number().min(0).max(1),
    width: z.number().gt(0).max(1), height: z.number().gt(0).max(1),
  })).default({}),
  // Fields the reviewer checked and found read correctly; kept as confirmed, value unchanged.
  confirmed: z.array(z.string()).default([]),
  // The whole corrected list of line items, when the reviewer changed any; FIN-API keeps the read ones.
  lines: z.array(z.object({
    description: z.string().max(500), quantity: z.number().nullable(), unit_price: z.number().nullable(), amount: z.number().nullable(),
  })).max(200).optional(),
  note: z.string().max(2000).default(""),
  // The invoice as the reviewer opened it; FIN-API refuses the decision if it has changed since.
  expect: z.object({ review_state: z.string(), decisions: z.number().int().min(0) }).optional(),
  verification: z.object({
    method: z.literal("call-back"), phone: z.string().min(6).max(40), contact: z.string().min(1).max(120), confirmed: z.literal(true),
  }).optional(),
});

export const output = z.object({
  ok: z.boolean(),
  review_state: z.string().default(""),
  moved_to: z.string().nullable().default(null),
  message: z.string().default(""),
});

export default defineFunction<typeof input>(async (ctx) => {
  refuseCrossSite(ctx as any);
  // Attributed to the signed-in Tray user. Never a name typed in the browser.
  const who = (ctx as any).userId ?? (ctx as any).identity?.user?.id ?? "unidentified session";
  // "split" closes an invoice settled at once: only the split itself (split.post.ts) may record it,
  // once every part is in New Invoices.
  if (ctx.input.reason === "split") return { ok: false, review_state: "", moved_to: null, message: "Use Split to split an invoice." };
  try {
    const r = await callFinApi<any>(ctx as any, {
      action: "decide",
      drive_item_id: ctx.input.drive_item_id,
      decision: ctx.input.decision,
      corrections: ctx.input.corrections,
      boxes: ctx.input.boxes,
      confirmed: ctx.input.confirmed,
      ...(ctx.input.lines ? { lines: ctx.input.lines } : {}),
      note: ctx.input.note,
      ...(ctx.input.reason ? { reason: ctx.input.reason } : {}),
      ...(ctx.input.expect ? { expect: ctx.input.expect } : {}),
      ...(ctx.input.verification ? { verification: ctx.input.verification } : {}),
      decided_by: who,
    });
    return { ok: r?.ok !== false, review_state: r?.review_state ?? "", moved_to: r?.moved_to ?? null, message: r?.message ?? "" };
  } catch (e: any) {
    return { ok: false, review_state: "", moved_to: null, message: String(e?.message ?? e) };
  }
}, { input });
