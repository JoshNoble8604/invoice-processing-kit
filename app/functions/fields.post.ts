import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
import { callFinApi } from "../lib/finapi";
import { APP_USERS } from "./_shared/access";
import { refuseCrossSite } from "./_shared/request";

/** Only people holding one of the app's Helix roles (functions/_shared/access.ts). */
export const access = APP_USERS;

// Save a new version of the field settings. Who may save, and what the settings may hold (no
// hiding a field the checks read, names that fit, one row's worth), is decided by FIN-API, never
// here. Attributed to the signed-in Tray user, never a name typed in the browser.

const text = (n: number) => z.string().max(n).default("");
export const input = z.object({
  settings: z.object({
    fields: z.record(z.string().max(60), z.object({
      label: text(40).optional(), hidden: z.boolean().optional(), guide: text(200).optional(),
    })).default({}),
    custom: z.array(z.object({
      key: text(40), label: z.string().min(1).max(40), type: z.enum(["text", "number", "date"]),
      required: z.boolean().default(false), guide: text(200),
    })).max(12).default([]),
    // The Rules page's settings; what they may hold is checked by FIN-API (cleanRules).
    rules: z.object({
      limits: z.record(z.string().max(10), z.number().min(0)).optional(),
      own_company_names: z.array(z.string().max(80)).max(10).optional(),
      warn_only: z.array(z.string().max(40)).max(20).optional(),
      netsuite: z.enum(["hold", "warn", "off"]).optional(),
    }).optional(),
  }),
  // The version the admin was looking at; FIN-API refuses the save if it has changed since.
  expect_version: z.number().int().min(0),
  note: z.string().max(200).default(""),
});

export const output = z.object({ ok: z.boolean(), message: z.string().default(""), view: z.any().nullable() });

export default defineFunction<typeof input>(async (ctx) => {
  refuseCrossSite(ctx as any);
  const who = String((ctx as any).userId ?? (ctx as any).identity?.user?.id ?? "");
  try {
    const r = await callFinApi<any>(ctx as any, {
      action: "fields_save", user: who, settings: ctx.input.settings, expect_version: ctx.input.expect_version, note: ctx.input.note,
    });
    return { ok: r?.ok === true, message: String(r?.message ?? ""), view: r?.record ?? null };
  } catch (e: any) {
    return { ok: false, message: String(e?.message ?? e), view: null };
  }
}, { input });
