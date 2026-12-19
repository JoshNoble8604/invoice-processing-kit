import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
import { APP_USERS } from "./_shared/access";
import { refuseCrossSite } from "./_shared/request";
import { askFiles, fileStore } from "./_shared/files";

/** Only people holding one of the app's Helix roles (functions/_shared/access.ts). */
export const access = APP_USERS;

// An archived invoice's full row, from its archive file. FIN-RETAIN copies a settled invoice's
// row to SharePoint 90 days after it was last read and cuts the table row down (fields_json then
// names the file as _archived). The detail view calls this to show the boxes, confidences and
// full findings again. Only archive files: the path must look like one (lib/validation.js
// isArchivePath, same rule) and the file is read from this environment's archive folder
// (config archiveFolderId), nothing else.

export const ARCHIVE_PATH = /^Invoice Archive\/(\d{4}|undated)\/[A-Za-z0-9_-]{1,80}-row\d{1,12}\.json$/;

export const input = z.object({ path: z.string().regex(ARCHIVE_PATH) });
export const output = z.object({
  ok: z.boolean(),
  message: z.string().default(""),
  fields: z.any().nullable().default(null),
  validation: z.any().nullable().default(null),
  archived_at: z.string().default(""),
});

export default defineFunction<typeof input>(async (ctx) => {
  refuseCrossSite(ctx as any);
  const none = { fields: null, validation: null, archived_at: "" };
  if (!ARCHIVE_PATH.test(String(ctx.input.path ?? ""))) return { ok: false, message: "Not an archive file.", ...none };
  if (fileStore(ctx) === "netsuite") {
    // FIN-API reads only under its own archive folder (appFileFirst, the same path rule).
    const r = await askFiles(ctx, { op: "archive", path: ctx.input.path });
    if (!r.ok || !r.url) return { ok: false, message: r.message || "The archive file was not found.", ...none };
    return readArchiveRow(await ctx.http.get(r.url, { timeout: 30_000 }).text());
  }
  const driveId = String((ctx.config as any)?.driveId ?? "");
  const folderId = String((ctx.config as any)?.archiveFolderId ?? "");
  if (!driveId || !folderId) return { ok: false, message: "driveId or archiveFolderId is not configured.", fields: null, validation: null, archived_at: "" };
  // The schema already holds the path to ARCHIVE_PATH; checked again so a change there can never
  // open other files on the drive to this route.
  if (!ARCHIVE_PATH.test(String(ctx.input.path ?? ""))) return { ok: false, message: "Not an archive file.", fields: null, validation: null, archived_at: "" };
  const sp = ctx.http.authed("sharepoint");
  const path = ctx.input.path.replace(/^Invoice Archive\//, "").split("/").map(encodeURIComponent).join("/");
  const meta = await sp.get(`https://graph.microsoft.com/v1.0/drives/${driveId}/items/${folderId}:/${path}`, { timeout: 30_000 });
  const url = meta.status === 200 ? (meta.body as any)?.["@microsoft.graph.downloadUrl"] : null;
  // Only a file in one of the archive folder's year folders: never one elsewhere on the drive.
  if (url) {
    const folder = await sp.get(`https://graph.microsoft.com/v1.0/drives/${driveId}/items/${folderId}`, { timeout: 30_000 });
    const root = folder.status === 200 ? `${(folder.body as any)?.parentReference?.path ?? ""}/${(folder.body as any)?.name ?? ""}` : "";
    const year = ctx.input.path.split("/")[1];
    const parent = String((meta.body as any)?.parentReference?.path ?? "");
    const inArchive = !!root && parent === `${root}/${year}`;
    if (!inArchive) return { ok: false, message: "Not an archive file.", fields: null, validation: null, archived_at: "" };
  }
  if (!url) return { ok: false, message: `The archive file was not found (SharePoint ${meta.status}).`, fields: null, validation: null, archived_at: "" };
  return readArchiveRow(await ctx.http.get(url, { timeout: 30_000 }).text());
}, { input });

function readArchiveRow(text: string) {
  let row: any = text;
  for (let i = 0; i < 2 && typeof row === "string"; i++) {
    try { row = JSON.parse(row); } catch { return { ok: false, message: "The archive file is not readable.", fields: null, validation: null, archived_at: "" }; }
  }
  const parse = (s: unknown) => { try { return typeof s === "string" ? JSON.parse(s) : null; } catch { return null; } };
  return { ok: true, message: "", fields: parse(row?.fields_json), validation: parse(row?.validation_json), archived_at: String(row?.archived_at ?? "") };
}
