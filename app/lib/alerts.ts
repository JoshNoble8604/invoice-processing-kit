// Alerts: what someone should look at without being asked. The scheduled watcher
// (functions/_scheduled/watch.ts) logs each one once as an error, so `helix logs --errors`
// shows it, and the app shows the same list as a banner (GET /alerts). No outside service:
// a Teams, Slack or email hook can read GET /alerts later.

export type Alert = { id: string; level: "error" | "warn"; text: string; file?: string };

type Row = {
  drive_item_id: string;
  file_name: string;
  review_state?: string | null;
  processed_at?: string | null;
  parse_error?: boolean;
  validation?: any;
};
type InFlight = { drive_item_id: string; file_name: string; status: string; claimed_at?: string; note?: string };

/** What the watcher could read. A source that could not be read carries its error instead. */
export type Snapshot = {
  list: { ok: boolean; message?: string; invoices: Row[]; in_flight: InFlight[]; truncated?: boolean } | { error: string };
  policy: { ok: boolean; problem?: string } | { error: string } | null;
  fields: { ok: boolean; problem?: string } | { error: string } | null;
  inbox: Array<{ name: string; created: string }> | { error: string } | null;
};

export type Limits = { stallMinutes: number; inboxMinutes: number; waitDays: number; failedDays: number; rejectDays: number };

/** Defaults; each can be set in helix.config.ts config (alertStallMinutes and so on). */
export function limitsFrom(config: any): Limits {
  const n = (k: string, d: number) => { const v = Number(config?.[k]); return v > 0 ? v : d; };
  return {
    // FIN-P reads a file in a few minutes; Tray's own step retries can stretch that, never to 45.
    stallMinutes: n("alertStallMinutes", 45),
    // FIN-0 sweeps hourly and on SharePoint's change notice, so a file waiting 2 hours was missed.
    inboxMinutes: n("alertInboxMinutes", 120),
    waitDays: n("alertWaitDays", 3),
    // A failed file stays an alert this long, or until it is read again.
    failedDays: n("alertFailedDays", 7),
    // A rejection still open after this long is chased, so none is left with nobody acting on it.
    rejectDays: n("alertRejectionDays", 3),
  };
}

export const LOGGED_KEY = "alerts:logged";
const OPEN = new Set(["pending", "awaiting_approval"]);
const ago = (now: number, at?: string | null) => { const t = Date.parse(String(at ?? "")); return isNaN(t) ? NaN : now - t; };
const err = (x: unknown): x is { error: string } => !!x && typeof x === "object" && "error" in (x as any);

export function alertsFor(s: Snapshot, limits: Limits, now = Date.now()): Alert[] {
  const out: Alert[] = [];

  if (err(s.list)) {
    out.push({ id: "finapi:down", level: "error", text: `The invoice service (FIN-API) did not answer: ${s.list.error}` });
  } else if (!s.list.ok) {
    out.push({ id: "finapi:refused", level: "error", text: `The invoice service (FIN-API) refused the list: ${s.list.message || "no reason given"}` });
  } else {
    for (const f of s.list.in_flight) {
      const age = ago(now, f.claimed_at);
      const st = String(f.status).toLowerCase();
      if (st === "failed" && !(age > limits.failedDays * 86_400_000)) {
        out.push({ id: `failed:${f.drive_item_id}:${f.claimed_at ?? ""}`, level: "error", file: f.drive_item_id,
          text: `${f.file_name} could not be read: ${f.note || "no reason given"}. It is in Exceptions.` });
      }
      if (st === "processing" && age > limits.stallMinutes * 60_000) {
        out.push({ id: `stalled:${f.drive_item_id}:${f.claimed_at ?? ""}`, level: "error", file: f.drive_item_id,
          text: `${f.file_name} has been reading for ${Math.round(age / 60_000)} minutes. Check FIN-P's runs; the file is still in WIP.` });
      }
    }
    const waiting = s.list.invoices.filter((r) => OPEN.has(String(r.review_state)) && ago(now, r.processed_at) > limits.waitDays * 86_400_000);
    if (waiting.length) {
      const oldest = waiting.reduce((a, b) => (Date.parse(String(a.processed_at)) <= Date.parse(String(b.processed_at)) ? a : b));
      const days = Math.floor(ago(now, oldest.processed_at) / 86_400_000);
      // One alert per day the count is standing, so it is logged again each day it is not cleared.
      out.push({ id: `waiting:${new Date(now).toISOString().slice(0, 10)}`, level: "warn",
        text: `${waiting.length} invoice${waiting.length === 1 ? " has" : "s have"} waited more than ${limits.waitDays} days for a person; the oldest, ${oldest.file_name}, ${days} days.` });
    }
    const stale = s.list.invoices.map((r) => ({ r, rej: r.validation?.rejection }))
      .filter((x) => x.rej && x.rej.status === "open" && ago(now, x.rej.at) > limits.rejectDays * 86_400_000);
    if (stale.length) {
      const o = stale.reduce((a, b) => (String(a.rej.at) <= String(b.rej.at) ? a : b));
      const days = Math.floor(ago(now, o.rej.at) / 86_400_000);
      out.push({ id: `rejections:${new Date(now).toISOString().slice(0, 10)}`, level: "warn", file: o.r.drive_item_id,
        text: `${stale.length} rejection${stale.length === 1 ? " has" : "s have"} been open more than ${limits.rejectDays} days; the oldest, ${o.r.file_name} (${o.rej.label || o.rej.code}), ${days} days, is with ${o.rej.owner || "any " + (o.rej.owner_role || "manager")}.` });
    }
    const unreadable = s.list.invoices.filter((r) => r.parse_error);
    if (unreadable.length) {
      out.push({ id: `unreadable:${unreadable.map((r) => r.drive_item_id).sort().join(",")}`, level: "warn",
        text: `${unreadable.length} invoice record${unreadable.length === 1 ? " is" : "s are"} damaged and show without fields: ${unreadable.slice(0, 3).map((r) => r.file_name).join(", ")}${unreadable.length > 3 ? "…" : ""}.` });
    }
    if (s.list.truncated) {
      out.push({ id: "list:truncated", level: "error",
        text: "The queue is longer than FIN-API reads in one go, so the oldest invoices are not shown. Withdraw finished rows or raise the page count (OPERATIONS.md, Scale)." });
    }
  }

  if (err(s.policy)) out.push({ id: "policy:unread", level: "warn", text: `The approval policy could not be read: ${s.policy.error}` });
  else if (s.policy && !s.policy.ok) out.push({ id: `policy:broken:${s.policy.problem ?? ""}`, level: "error",
    text: `Approvals are stopped: the approval policy failed its check (${s.policy.problem || "no reason given"}). An admin saves it again on the Approval policy page.` });

  if (err(s.fields)) out.push({ id: "fields:unread", level: "warn", text: `The field settings could not be read: ${s.fields.error}` });
  else if (s.fields && !s.fields.ok) out.push({ id: `fields:broken:${s.fields.problem ?? ""}`, level: "error",
    text: `Every new invoice is held: the field settings failed their check (${s.fields.problem || "no reason given"}). An admin saves them again on the Fields page.` });

  if (err(s.inbox)) out.push({ id: "inbox:unread", level: "warn", text: `The New Invoices folder could not be listed: ${s.inbox.error}` });
  else if (s.inbox) {
    const stuck = s.inbox.filter((f) => ago(now, f.created) > limits.inboxMinutes * 60_000);
    if (stuck.length) {
      out.push({ id: `inbox:stuck:${new Date(now).toISOString().slice(0, 13)}`, level: "error",
        text: `${stuck.length} file${stuck.length === 1 ? " has" : "s have"} sat in New Invoices for over ${Math.round(limits.inboxMinutes / 60)} hours, so intake has stopped: check FIN-0's runs and FIN-RENEW (the SharePoint subscription).` });
    }
  }
  return out;
}

type Kv = { getItem(k: string): Promise<unknown>; setItem(k: string, v: unknown): Promise<void> };
type Log = { error(m: string, d?: object): void; warn(m: string, d?: object): void };

/** Log each alert the first time it is seen; returns the ones logged now. */
export async function logNew(kv: Kv, log: Log, alerts: Alert[]): Promise<Alert[]> {
  const seen = new Set(((await kv.getItem(LOGGED_KEY)) as string[] | null) ?? []);
  const fresh = alerts.filter((a) => !seen.has(a.id));
  for (const a of fresh) log[a.level]("ALERT " + a.text, { alert: a.id, file: a.file });
  // Keep only alerts still standing, so one that clears and comes back is logged again.
  if (fresh.length || seen.size !== alerts.length) await kv.setItem(LOGGED_KEY, alerts.map((a) => a.id));
  return fresh;
}

export const POSTED_KEY = "alerts:posted";

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** One Teams message (HTML) for the alerts that are new this run. */
export function teamsMessage(alerts: Alert[], appUrl?: string): string {
  const items = alerts.map((a) => `<li>${a.level === "error" ? "🔴" : "🟠"} ${esc(a.text)}</li>`).join("");
  const head = `<b>Invoice pipeline: ${alerts.length} new alert${alerts.length === 1 ? "" : "s"}</b>`;
  return head + `<ul>${items}</ul>` + (appUrl ? `<a href="${esc(appUrl)}">Open Invoice review</a>` : "");
}

/**
 * Post each alert to Teams the first time it is seen. Only a post that succeeded is remembered,
 * so a failed post is tried again next run instead of being lost (fail closed). Alerts that have
 * cleared are forgotten, so one that comes back is posted again.
 */
export async function postNew(kv: Kv, send: (html: string) => Promise<void>, alerts: Alert[], appUrl?: string): Promise<Alert[]> {
  const posted = new Set(((await kv.getItem(POSTED_KEY)) as string[] | null) ?? []);
  const fresh = alerts.filter((a) => !posted.has(a.id));
  const standing = alerts.map((a) => a.id).filter((id) => posted.has(id));
  if (fresh.length) {
    await send(teamsMessage(fresh, appUrl)); // throws on failure: nothing is marked
    standing.push(...fresh.map((a) => a.id));
  }
  if (fresh.length || standing.length !== posted.size) await kv.setItem(POSTED_KEY, standing);
  return fresh;
}
