import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
import { helixRoster } from "../lib/helix-roster";
import { APP_USERS } from "./_shared/access";

/** Only people holding one of the app's Helix roles (functions/_shared/access.ts). */
export const access = APP_USERS;

// Who can use this app and with which Helix role (Access Control on the Helix project), for the
// Approval policy page. Read through the Tray API credential (trayapi). When every workspace member
// may open the app, only people added by name or given a role are listed.

export const output = z.object({
  ok: z.boolean(), message: z.string().default(""),
  all_workspace_members: z.boolean().default(false),
  members: z.array(z.object({ id: z.string(), name: z.string(), roles: z.array(z.string()).default([]) })).default([]),
});

export default defineFunction(async (ctx) => helixRoster(ctx as any));
