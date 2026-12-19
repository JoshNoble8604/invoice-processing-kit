import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
import { MAX_UPLOAD_BYTES, uploadName } from "../lib/upload";
import { callFinApi } from "../lib/finapi";
import { APP_USERS } from "./_shared/access";
import { refuseCrossSite } from "./_shared/request";
import { putInInbox } from "./_shared/inbox";

/** Only people holding one of the app's Helix roles (functions/_shared/access.ts). */
export const access = APP_USERS;

// "Upload invoice": for people with no access to the SharePoint inbox (a customer trying the
// demo). The PDF is put into New Invoices, the same folder an emailed or dropped invoice lands
// in, so it goes through exactly the same pipeline: FIN-0 claims it and hands it to FIN-P,
// started here by a sweep for this one file (and by SharePoint's change notification).
// Nothing here reads or routes the invoice.
//
// The bytes go to a SharePoint upload session (functions/_shared/inbox.ts).
//
// About 4 MB at most: the request carries the file base64-encoded and a function invocation
// is limited to about 6 MB in all.


export const input = z.object({
  file_name: z.string().min(1).max(200),
  content_base64: z.string().min(8).max(Math.ceil(MAX_UPLOAD_BYTES / 3) * 4 + 8),
});
export const output = z.object({ ok: z.boolean(), name: z.string().default(""), message: z.string().default("") });

export default defineFunction<typeof input>(async (ctx) => {
  refuseCrossSite(ctx as any);
  const c = ctx.config as any;
  if (String(c?.fileStore ?? "").toLowerCase() !== "netsuite" && (!c?.driveId || !c?.inboxFolderId)) return { ok: false, name: "", message: "The inbox folder is not configured." };

  const bytes = Buffer.from(ctx.input.content_base64, "base64");
  if (bytes.length === 0) return { ok: false, name: "", message: "The file is empty." };
  if (bytes.length > MAX_UPLOAD_BYTES) return { ok: false, name: "", message: "The file is over 4 MB. Send a smaller PDF." };
  // Only PDFs: the pipeline ignores anything else in the inbox, so refuse it here with a reason.
  if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") return { ok: false, name: "", message: "That is not a PDF." };

  const name = uploadName(ctx.input.file_name);
  const put = await putInInbox(ctx, name, bytes);
  if (!put.ok) return { ok: false, name, message: put.message };
  const stored = put.name;
  ctx.log.info("Invoice uploaded", { name: stored, by: ctx.identity?.user?.id ?? null });
  // Start the pickup now rather than waiting on SharePoint's change notification, which can
  // lag by minutes. FIN-0 claims a file with If-Match, so a late notification cannot process
  // it twice. A failed sweep is not a failed upload: the notification still picks it up.
  try {
    await callFinApi(ctx as any, { action: "sweep", only_names: [stored] }, 60_000);
  } catch (e: any) {
    ctx.log.warn("Sweep after upload failed; the change notification will pick it up", { error: String(e?.message ?? e) });
  }
  return { ok: true, name: stored, message: "" };
}, { input });
