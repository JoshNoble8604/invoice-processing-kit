import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
import { APP_USERS } from "./_shared/access";

/** Only people holding one of the app's Helix roles (functions/_shared/access.ts). */
export const access = APP_USERS;

// The invoice PDF, for the viewer beside the fields. Read from SharePoint by item id, so it
// is found wherever the pipeline filed it (WIP, Processed or Exceptions). It is the file as
// received: a repair the pipeline made before reading is not applied here, on purpose — the
// reviewer checks the extraction against the original.
//
// Also the words the recogniser read, with their boxes, from Evidence/<drive_item_id>.json
// (written by FIN-P), so a box drawn on the page can fill a field. Invoices read before that
// file existed have none, and the app then takes a drawn box without filling the value.

export const input = z.object({ drive_item_id: z.string().min(1) });
export const output = z.object({
  ok: z.boolean(),
  content_base64: z.string().default(""),
  name: z.string().default(""),
  message: z.string().default(""),
  words: z.any().nullable().default(null),
});

const MAX_BYTES = 15 * 1024 * 1024;

export default defineFunction<typeof input>(async (ctx) => {
  const driveId = String((ctx.config as any)?.driveId ?? "");
  if (!driveId) return { ok: false, content_base64: "", name: "", message: "driveId is not configured." };
  const sp = ctx.http.authed("sharepoint");
  const base = `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${encodeURIComponent(ctx.input.drive_item_id)}`;
  const meta = await sp.get(base, { timeout: 30_000 });
  if (meta.status !== 200) return { ok: false, content_base64: "", name: "", message: `SharePoint returned HTTP ${meta.status}.` };
  const body = meta.body as any;
  // Only invoices: a file in one of the pipeline's folders, never anything else in the drive
  // (security review F-08). A folder id missing from config refuses rather than allows.
  const c = ctx.config as any;
  const folders = [c?.inboxFolderId, c?.wipFolderId, c?.processedFolderId, c?.exceptionsFolderId].filter(Boolean).map(String);
  if (!folders.includes(String(body?.parentReference?.id ?? ""))) {
    return { ok: false, content_base64: "", name: "", message: "That file is not in the invoice folders." };
  }
  if ((body?.size ?? 0) > MAX_BYTES) return { ok: false, content_base64: "", name: body?.name ?? "", message: "File is too large to preview." };
  const url = body?.["@microsoft.graph.downloadUrl"];
  if (!url) return { ok: false, content_base64: "", name: body?.name ?? "", message: "SharePoint did not return a download URL." };
  const bytes = await ctx.http.get(url, { timeout: 60_000 }).arrayBuffer();
  return { ok: true, content_base64: Buffer.from(bytes).toString("base64"), name: body?.name ?? "", message: "",
    words: await readWords(ctx, sp, driveId) };
});

/** The page words for this invoice, or null when there are none. Never fails the request. */
async function readWords(ctx: any, sp: any, driveId: string): Promise<unknown> {
  const folder = String(ctx.config?.evidenceFolderId ?? "");
  if (!folder) return null;
  try {
    // By path, then its download URL, as for the PDF: /content answers with a redirect.
    const meta = await sp.get(`https://graph.microsoft.com/v1.0/drives/${driveId}/items/${folder}:/${encodeURIComponent(ctx.input.drive_item_id)}.json`, { timeout: 30_000 });
    const url = meta.status === 200 ? (meta.body as any)?.["@microsoft.graph.downloadUrl"] : null;
    if (!url) return null;
    let w: any = await ctx.http.get(url, { timeout: 30_000 }).text();
    // JSON text, possibly wrapped once more in a JSON string by the step that wrote it.
    for (let i = 0; i < 2 && typeof w === "string"; i++) { try { w = JSON.parse(w); } catch { return null; } }
    return w && typeof w === "object" && Array.isArray(w.pages) ? w : null;
  } catch {
    return null;
  }
}

