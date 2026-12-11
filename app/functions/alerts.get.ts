import { defineFunction } from "@trayai/helix-sdk";
import { alertsFor, limitsFrom } from "../lib/alerts";
import { readSnapshot } from "../lib/snapshot";
import { APP_USERS } from "./_shared/access";

/** Only people holding one of the app's Helix roles (functions/_shared/access.ts). */
export const access = APP_USERS;

// What needs attention now: files that failed or stalled, invoices waiting too long, an inbox
// nobody is sweeping, broken approval policy or field settings, a queue too long to show.
// Not shown in the app (removed 2026-12-10 at the owner's request); the scheduled watcher logs
// the same alerts once each (helix logs --errors).
export default defineFunction(async (ctx) => {
  const snap = await readSnapshot(ctx as any);
  return { checked_at: new Date().toISOString(), alerts: alertsFor(snap, limitsFrom(ctx.config)) };
});
