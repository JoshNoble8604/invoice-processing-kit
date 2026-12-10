import { defineFunction } from "@trayai/helix-sdk";
import { alertsFor, limitsFrom } from "../lib/alerts";
import { readSnapshot } from "../lib/snapshot";

// What needs attention now: files that failed or stalled, invoices waiting too long, an inbox
// nobody is sweeping, broken approval policy or field settings, a queue too long to show.
// Shown as a banner in the app; the scheduled watcher logs the same alerts once each.
export default defineFunction(async (ctx) => {
  const snap = await readSnapshot(ctx as any);
  return { checked_at: new Date().toISOString(), alerts: alertsFor(snap, limitsFrom(ctx.config)) };
});
