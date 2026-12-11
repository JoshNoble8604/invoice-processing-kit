import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
import { MAX_UPLOAD_BYTES, uploadName } from "../lib/upload";
import { callFinApi } from "../lib/finapi";
import { APP_USERS } from "./_shared/access";

/** Only people holding one of the app's Helix roles (functions/_shared/access.ts). */
export const access = APP_USERS;

// "Upload invoice": for people with no access to the SharePoint inbox (a customer trying the
// demo). The PDF is put into New Invoices, the same folder an emailed or dropped invoice lands
// in, so it goes through exactly the same pipeline: FIN-0 claims it and hands it to FIN-P,
// started here by a sweep for this one file (and by SharePoint's change notification).
// Nothing here reads or routes the invoice.
//
// The bytes go to a SharePoint upload session: the session is created through the credential
// broker (a JSON request), and the URL it returns is pre-authorised for that one file, so the
// PDF itself is sent with a plain PUT and never passes through the broker.
//
// About 4 MB at most: the request carries the file base64-encoded and a function invocation
// is limited to about 6 MB in all.


export const input = z.object({
  file_name: z.string().min(1).max(200),
  content_base64: z.string().min(8).max(Math.ceil(MAX_UPLOAD_BYTES / 3) * 4 + 8),
});
export const output = z.object({ ok: z.boolean(), name: z.string().default(""), message: z.string().default("") });

export default defineFunction<typeof input>(async (ctx) => {
  const c = ctx.config as any;
  const driveId = String(c?.driveId ?? ""), inbox = String(c?.inboxFolderId ?? "");
  if (!driveId || !inbox) return { ok: false, name: "", message: "The inbox folder is not configured." };

  const bytes = Buffer.from(ctx.input.content_base64, "base64");
  if (bytes.length === 0) return { ok: false, name: "", message: "The file is empty." };
  if (bytes.length > MAX_UPLOAD_BYTES) return { ok: false, name: "", message: "The file is over 4 MB. Send a smaller PDF." };
  // Only PDFs: the pipeline ignores anything else in the inbox, so refuse it here with a reason.
  if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") return { ok: false, name: "", message: "That is not a PDF." };

  const name = uploadName(ctx.input.file_name);
  const session = await ctx.http.authed("sharepoint").post(
    `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${inbox}:/${encodeURIComponent(name)}:/createUploadSession`,
    { body: { item: { "@microsoft.graph.conflictBehavior": "rename" } }, headers: { "content-type": "application/json" }, timeout: 30_000 },
  ) as any;
  const sBody = typeof session?.body === "string" ? JSON.parse(session.body || "{}") : session?.body;
  const uploadUrl = sBody?.uploadUrl;
  if (session?.status !== 200 || !uploadUrl) {
    ctx.log.error("Upload session refused", { status: session?.status });
    return { ok: false, name, message: `SharePoint would not take the file (HTTP ${session?.status ?? "?"}).` };
  }

  const res = await ctx.http.put(uploadUrl, {
    body: bytes,
    headers: { "Content-Range": `bytes 0-${bytes.length - 1}/${bytes.length}` },
    timeout: 60_000,
    throwHttpErrors: false,
  });
  if (res.status !== 200 && res.status !== 201) {
    ctx.log.error("Upload failed", { status: res.status });
    return { ok: false, name, message: `The upload failed (HTTP ${res.status}).` };
  }
  const item = (await res.json().catch(() => ({}))) as any;
  const stored = String(item?.name ?? name);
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
});
