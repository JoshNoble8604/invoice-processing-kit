import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
import { listFeedback } from "../lib/feedback";
import { APP_USERS } from "./_shared/access";

/** Only people holding one of the app's Helix roles (functions/_shared/access.ts). */
export const access = APP_USERS;

// What reviewers have asked for, newest first, for the Metrics page.
export const input = z.object({ months: z.coerce.number().int().min(1).max(24).default(6) });
export const output = z.object({ ok: z.boolean(), message: z.string().default(""), feedback: z.array(z.any()).default([]) });

export default defineFunction<typeof input>(async (ctx) => {
  try {
    return { ok: true, message: "", feedback: await listFeedback(ctx.files() as any, ctx.input.months) };
  } catch (e: any) {
    return { ok: false, message: String(e?.message ?? e), feedback: [] };
  }
}, { input });
