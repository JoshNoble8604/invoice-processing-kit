import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
import { callFinApi } from "../lib/finapi";
import { helixRoster, rosterRoles } from "../lib/helix-roster";
import { APP_USERS } from "./_shared/access";
import { refuseCrossSite } from "./_shared/request";

/** Only people holding one of the app's Helix roles (functions/_shared/access.ts). */
export const access = APP_USERS;

// Save a new version of the approval policy. Who may save, and what a policy may hold, is
// decided by FIN-API (admins only), never here. Attributed to the signed-in Tray user, never a name
// typed in the browser. Who holds which role is Helix's (Access Control): the roster is read here,
// from Helix, and signed with the request; FIN-API saves it as the policy's lists, whatever the
// page sent, and checks names and rejection owners against it.

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const input = z.object({
  policy: z.object({
    admins: z.array(id).max(200),
    approvers: z.array(id).max(200),
    reviewers: z.union([z.literal("*"), z.array(id).max(200)]),
    two_approvers_above: z.number().min(1).max(1000),
    names: z.record(z.string(), z.string().max(80)).default({}),
    // Listed here or zod drops them: rules editors, and who handles each kind of rejection.
    rules_editors: z.array(id).max(200).optional(),
    reject_owners: z.record(z.string().max(40), id).optional(),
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
    const roster = await helixRoster(ctx as any);
    if (!roster.ok) return { ok: false, message: `Not saved: who holds which role could not be read from Helix (${roster.message}).`, view: null };
    const r = await callFinApi<any>(ctx as any, {
      action: "policy_save", user: who, policy: ctx.input.policy, expect_version: ctx.input.expect_version, note: ctx.input.note,
      roster: rosterRoles(roster),
    });
    return { ok: r?.ok === true, message: String(r?.message ?? ""), view: r?.record ?? null };
  } catch (e: any) {
    return { ok: false, message: String(e?.message ?? e), view: null };
  }
}, { input });
