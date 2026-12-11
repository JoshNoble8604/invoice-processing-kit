import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
import { callFinApi } from "../lib/finapi";
import { APP_USERS } from "./_shared/access";

/** Only people holding one of the app's Helix roles (functions/_shared/access.ts). */
export const access = APP_USERS;

// Every invoice the pipeline has read, joined to its ledger row, straight from the Tray
// tables via FIN-API "list". Nothing is cached here: what the reviewer sees is what is on file.
// A failure says so rather than showing an empty queue that looks like a quiet day.

export const output = z.object({
  ok: z.boolean(),
  message: z.string().default(""),
  generated_at: z.string().default(""),
  invoices: z.array(z.any()).default([]),
  in_flight: z.array(z.any()).default([]),
});

export default defineFunction(async (ctx) => {
  try {
    const data = await callFinApi<any>(ctx as any, { action: "list" }, 90_000);
    return {
      ok: data?.ok !== false,
      message: data?.message ?? "",
      generated_at: String(data?.generated_at ?? ""),
      invoices: Array.isArray(data?.invoices) ? data.invoices : [],
      in_flight: Array.isArray(data?.in_flight) ? data.in_flight : [],
    };
  } catch (e: any) {
    return { ok: false, message: String(e?.message ?? e), generated_at: "", invoices: [], in_flight: [] };
  }
});
