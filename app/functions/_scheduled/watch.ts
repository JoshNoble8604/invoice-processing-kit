import { defineSchedule } from "@trayai/helix-sdk";
import { alertsFor, limitsFrom, logNew, postNew } from "../../lib/alerts";
import { readSnapshot } from "../../lib/snapshot";

// Every 30 minutes, whether or not anyone has the app open: read the queue, the policy, the
// field settings and the inbox; log each new alert once as an error (helix logs --errors) and
// post it once to the Teams "Invoice Alerts" channel. A post that fails is tried again next run.
// Costs three FIN-API runs and one SharePoint call. A run that cannot read is itself an alert.
export default defineSchedule({
  cron: "*/30 * * * *",
  handler: async (ctx) => {
    const snap = await readSnapshot(ctx as any);
    const alerts = alertsFor(snap, limitsFrom(ctx.config));
    const fresh = await logNew(ctx.kv(), ctx.log, alerts);
    const cfg = ctx.config as Record<string, string>;
    // Teams is optional: with no channel configured the alerts are only logged.
    if (!cfg.alertsTeamId || !cfg.alertsChannelId) {
      ctx.log.info("Alerts checked", { standing: alerts.length, new: fresh.length, posted: 0, teams: "not configured" });
      return;
    }
    const url = `https://graph.microsoft.com/v1.0/teams/${cfg.alertsTeamId}/channels/${encodeURIComponent(cfg.alertsChannelId)}/messages`;
    const posted = await postNew(ctx.kv(), async (html) => {
      const r = await ctx.http.authed("teams").post(url, { body: { body: { contentType: "html", content: html } } });
      if (r.status < 200 || r.status >= 300) throw new Error(`Teams answered ${r.status}`);
    }, alerts, cfg.appUrl).catch((e) => { ctx.log.error("ALERT could not post to Teams", { error: String(e) }); return []; });
    ctx.log.info("Alerts checked", { standing: alerts.length, new: fresh.length, posted: posted.length });
  },
});
