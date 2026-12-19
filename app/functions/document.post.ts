import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
import { APP_USERS } from "./_shared/access";
import { refuseCrossSite } from "./_shared/request";
import { readInvoicePdf } from "./_shared/inbox";
import { askFiles, fileStore } from "./_shared/files";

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

export default defineFunction<typeof input>(async (ctx) => {
  refuseCrossSite(ctx as any);
  const pdf = await readInvoicePdf(ctx, ctx.input.drive_item_id);
  if (!pdf.ok) return { ok: false, content_base64: "", name: pdf.name, message: pdf.message };
  const driveId = String((ctx.config as any)?.driveId ?? "");
  return { ok: true, content_base64: Buffer.from(pdf.bytes).toString("base64"), name: pdf.name, message: "",
    words: await readWords(ctx, fileStore(ctx) === "netsuite" ? null : ctx.http.authed("sharepoint"), driveId) };
}, { input });

/** The page words for this invoice, or null when there are none. Never fails the request. */
async function readWords(ctx: any, sp: any, driveId: string): Promise<unknown> {
  if (fileStore(ctx) === "netsuite") {
    try {
      const r = await askFiles(ctx, { op: "words", drive_item_id: ctx.input.drive_item_id });
      return r.ok && r.url ? parseWords(await ctx.http.get(r.url, { timeout: 30_000 }).text()) : null;
    } catch { return null; }
  }
  const folder = String(ctx.config?.evidenceFolderId ?? "");
  if (!folder) return null;
  try {
    // By path, then its download URL, as for the PDF: /content answers with a redirect.
    const meta = await sp.get(`https://graph.microsoft.com/v1.0/drives/${driveId}/items/${folder}:/${encodeURIComponent(ctx.input.drive_item_id)}.json`, { timeout: 30_000 });
    const url = meta.status === 200 ? (meta.body as any)?.["@microsoft.graph.downloadUrl"] : null;
    if (!url) return null;
    return parseWords(await ctx.http.get(url, { timeout: 30_000 }).text());
  } catch {
    return null;
  }
}

/** JSON text, possibly wrapped once more in a JSON string by the step that wrote it. */
function parseWords(text: string): unknown {
  let w: any = text;
  for (let i = 0; i < 2 && typeof w === "string"; i++) { try { w = JSON.parse(w); } catch { return null; } }
  return w && typeof w === "object" && Array.isArray(w.pages) ? w : null;
}

