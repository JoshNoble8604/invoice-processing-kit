import { defineSchedule } from "@trayai/helix-sdk";
import { alertsFor, limitsFrom, logNew } from "../../lib/alerts";
import { readSnapshot } from "../../lib/snapshot";

// Every 30 minutes, whether or not anyone has the app open: read the queue, the policy, the
// field settings and the inbox, and log each new alert once as an error (helix logs --errors).
// Costs three FIN-API runs and one SharePoint call. A run that cannot read is itself logged.
export default defineSchedule({
  cron: "*/30 * * * *",
  handler: async (ctx) => {
    const snap = await readSnapshot(ctx as any);
    const alerts = alertsFor(snap, limitsFrom(ctx.config));
    const fresh = await logNew(ctx.kv(), ctx.log, alerts);
    ctx.log.info("Alerts checked", { standing: alerts.length, new: fresh.length });
  },
});
