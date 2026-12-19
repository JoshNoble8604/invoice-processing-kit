// Putting a PDF into New Invoices (the inbox folder), as Upload invoice and Split do. The bytes go to
// a SharePoint upload session: the session is created through the credential broker (a JSON
// request), and the URL it returns is pre-authorised for that one file, so the PDF itself is sent
// with a plain PUT and never passes through the broker. A name already there is renamed, not replaced.
// With fileStore "netsuite" both go through FIN-API instead (functions/_shared/files.ts).
import { askFiles, fetchLink, fileStore, uploadViaFinApi } from "./files";

export async function putInInbox(ctx: any, name: string, bytes: Uint8Array): Promise<{ ok: true; name: string } | { ok: false; message: string }> {
  if (fileStore(ctx) === "netsuite") return uploadViaFinApi(ctx, name, bytes);
  const c = ctx.config as any;
  const driveId = String(c?.driveId ?? ""), inbox = String(c?.inboxFolderId ?? "");
  if (!driveId || !inbox) return { ok: false, message: "The inbox folder is not configured." };
  const session = await ctx.http.authed("sharepoint").post(
    `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${inbox}:/${encodeURIComponent(name)}:/createUploadSession`,
    { body: { item: { "@microsoft.graph.conflictBehavior": "rename" } }, headers: { "content-type": "application/json" }, timeout: 30_000 },
  ) as any;
  const sBody = typeof session?.body === "string" ? JSON.parse(session.body || "{}") : session?.body;
  const uploadUrl = sBody?.uploadUrl;
  if (session?.status !== 200 || !uploadUrl) {
    ctx.log.error("Upload session refused", { status: session?.status });
    return { ok: false, message: `SharePoint would not take the file (HTTP ${session?.status ?? "?"}).` };
  }
  const res = await ctx.http.put(uploadUrl, {
    body: bytes,
    headers: { "Content-Range": `bytes 0-${bytes.length - 1}/${bytes.length}` },
    timeout: 60_000,
    throwHttpErrors: false,
  });
  if (res.status !== 200 && res.status !== 201) {
    ctx.log.error("Upload failed", { status: res.status });
    return { ok: false, message: `The upload failed (HTTP ${res.status}).` };
  }
  const item = (await res.json().catch(() => ({}))) as any;
  return { ok: true, name: String(item?.name ?? name) };
}

export const MAX_PDF_BYTES = 15 * 1024 * 1024;

/**
 * An invoice PDF by SharePoint item id, wherever the pipeline filed it (New Invoices, WIP,
 * Processed or Exceptions). Only a file in one of those folders, never anything else in the drive
 * (security review F-08): a folder id missing from config refuses rather than allows.
 */
export async function readInvoicePdf(ctx: any, driveItemId: string): Promise<{ ok: true; bytes: Uint8Array; name: string } | { ok: false; name: string; message: string }> {
  if (fileStore(ctx) === "netsuite") {
    const r = await askFiles(ctx, { op: "pdf", drive_item_id: driveItemId });
    if (!r.ok || !r.url) return { ok: false, name: String(r.name ?? ""), message: r.message || "The PDF could not be read." };
    const bytes = await fetchLink(ctx, r.url);
    if (bytes.length > MAX_PDF_BYTES) return { ok: false, name: String(r.name ?? ""), message: "File is too large to preview." };
    return { ok: true, bytes, name: String(r.name ?? "") };
  }
  const c = ctx.config as any;
  const driveId = String(c?.driveId ?? "");
  if (!driveId) return { ok: false, name: "", message: "driveId is not configured." };
  const sp = ctx.http.authed("sharepoint");
  const meta = await sp.get(`https://graph.microsoft.com/v1.0/drives/${driveId}/items/${encodeURIComponent(driveItemId)}`, { timeout: 30_000 });
  if (meta.status !== 200) return { ok: false, name: "", message: `SharePoint returned HTTP ${meta.status}.` };
  const body = meta.body as any;
  const folders = [c?.inboxFolderId, c?.wipFolderId, c?.processedFolderId, c?.exceptionsFolderId].filter(Boolean).map(String);
  if (!folders.includes(String(body?.parentReference?.id ?? ""))) return { ok: false, name: "", message: "That file is not in the invoice folders." };
  const name = String(body?.name ?? "");
  if ((body?.size ?? 0) > MAX_PDF_BYTES) return { ok: false, name, message: "File is too large to preview." };
  const url = body?.["@microsoft.graph.downloadUrl"];
  if (!url) return { ok: false, name, message: "SharePoint did not return a download URL." };
  const bytes = new Uint8Array(await ctx.http.get(url, { timeout: 60_000 }).arrayBuffer());
  return { ok: true, bytes, name };
}
