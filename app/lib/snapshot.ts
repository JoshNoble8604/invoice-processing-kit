import { callFinApi } from "./finapi";
import type { Snapshot } from "./alerts";

// Everything the alerts look at, read at once. Each source that fails is reported as its error,
// never as "nothing wrong": an alert check that cannot see is itself an alert.
export async function readSnapshot(ctx: any): Promise<Snapshot> {
  const [list, policy, fields, inbox] = await Promise.allSettled([
    callFinApi<any>(ctx, { action: "list" }, 90_000),
    callFinApi<any>(ctx, { action: "policy", user: "" }),
    callFinApi<any>(ctx, { action: "fields", user: "" }),
    readInbox(ctx),
  ]);
  const why = (r: PromiseRejectedResult) => ({ error: String(r.reason?.message ?? r.reason) });
  return {
    list: list.status === "fulfilled"
      ? { ok: list.value?.ok !== false, message: list.value?.message ?? "", truncated: !!list.value?.truncated,
          invoices: Array.isArray(list.value?.invoices) ? list.value.invoices : [],
          in_flight: Array.isArray(list.value?.in_flight) ? list.value.in_flight : [] }
      : why(list),
    policy: policy.status === "fulfilled" ? viewOf(policy.value) : why(policy),
    fields: fields.status === "fulfilled" ? viewOf(fields.value) : why(fields),
    inbox: inbox.status === "fulfilled" ? inbox.value : why(inbox),
  };
}

function viewOf(r: any): { ok: boolean; problem?: string } | null {
  const v = r?.record;
  return v && typeof v.ok === "boolean" ? { ok: v.ok, problem: v.problem ?? "" } : null;
}

/** Files waiting in "New Invoices" (folders and the placeholder files SharePoint adds are skipped). */
async function readInbox(ctx: any): Promise<Array<{ name: string; created: string }> | null> {
  if (String(ctx.config?.fileStore ?? "").trim().toLowerCase() === "netsuite") {
    const r = await callFinApi<any>(ctx, { action: "files", op: "inbox" }, 90_000);
    if (!r?.ok) throw new Error(r?.message || "The inbox could not be read.");
    return Array.isArray(r.files) ? r.files : [];
  }
  const drive = String(ctx.config?.driveId ?? ""), folder = String(ctx.config?.inboxFolderId ?? "");
  if (!drive || !folder) return null;
  const res = await ctx.http.authed("sharepoint").get(
    `https://graph.microsoft.com/v1.0/drives/${drive}/items/${folder}/children?$select=name,createdDateTime,file&$top=200`, { timeout: 30_000 });
  if (res.status !== 200) throw new Error(`SharePoint returned HTTP ${res.status}`);
  const body = typeof res.body === "string" ? JSON.parse(res.body) : res.body;
  return (body?.value ?? []).filter((f: any) => f?.file).map((f: any) => ({ name: String(f.name), created: String(f.createdDateTime) }));
}
