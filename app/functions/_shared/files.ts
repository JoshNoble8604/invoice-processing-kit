// The invoice files when they are not in SharePoint (config fileStore "netsuite", 2026-12-18).
// The app then has no SharePoint auth: it asks FIN-API's "files" action, which asks FIN-FILES,
// and FIN-API builds every request from its own folder ids (lib/validation.js appFileFirst), so
// the app can name an invoice, an archive file or an upload, nothing else. A file comes back as a
// short-lived link, fetched here with a plain GET.
import { randomUUID } from "node:crypto";
import { callFinApi } from "../../lib/finapi";

export type FileStore = "sharepoint" | "netsuite";

/** Which store the files are in: "netsuite" only when config says so. */
export function fileStore(ctx: any): FileStore {
  return String(ctx?.config?.fileStore ?? "").trim().toLowerCase() === "netsuite" ? "netsuite" : "sharepoint";
}

type FileReply = { ok: boolean; message?: string; name?: string; url?: string; files?: Array<{ name: string; created: string }> };

export function askFiles(ctx: any, request: Record<string, unknown>): Promise<FileReply> {
  return callFinApi<FileReply>(ctx, { action: "files", ...request }, 120_000);
}

/** The bytes behind a link FIN-API returned. */
export async function fetchLink(ctx: any, url: string): Promise<Uint8Array> {
  return new Uint8Array(await ctx.http.get(url, { timeout: 60_000 }).arrayBuffer());
}

/**
 * Put a PDF into New Invoices through FIN-API: the bytes go to the app's own file storage for a
 * few minutes, and FIN-FILES fetches them from a signed link. Removed again afterwards.
 */
export async function uploadViaFinApi(ctx: any, name: string, bytes: Uint8Array): Promise<{ ok: true; name: string } | { ok: false; message: string }> {
  const files = ctx.files();
  const path = `uploads/${randomUUID()}.pdf`;
  await files.put(path, bytes, { contentType: "application/pdf" });
  try {
    const link = await files.getDownloadUrl(path, { expiresIn: 900 });
    const r = await askFiles(ctx, { op: "upload", name, url: link.url, expires: Math.floor(new Date(link.expiresAt).getTime() / 1000) });
    return r.ok ? { ok: true, name: String(r.name || name) } : { ok: false, message: r.message || "The file store would not take the file." };
  } finally {
    await files.delete(path).catch(() => {});
  }
}
