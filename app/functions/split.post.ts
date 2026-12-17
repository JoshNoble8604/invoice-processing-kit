import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
import { PDFDocument } from "pdf-lib";
import { callFinApi } from "../lib/finapi";
import { checkParts, MAX_PARTS, pagesText, partName, splitNote } from "../lib/split";
import { APP_USERS } from "./_shared/access";
import { refuseCrossSite } from "./_shared/request";
import { putInInbox, readInvoicePdf } from "./_shared/inbox";

/** Only people holding one of the app's Helix roles (functions/_shared/access.ts). */
export const access = APP_USERS;

// Split a PDF that holds several invoices (FIN-P holds it with SEVERAL_DOCUMENTS). The reviewer
// confirms the page ranges; each part goes to New Invoices, where it is picked up and read like
// any other invoice, and the original is closed as rejected, reason "split", settled at once.
//
// Fails closed: the original is only closed when every part reached New Invoices. When a part
// fails, nothing is closed and the reviewer is told which parts are already there, so a retry
// does not read them twice unnoticed (the duplicate check would also hold them).
//
// The split runs here because Tray has no connector that splits a PDF; reading, checking and
// routing the parts stays in the Tray pipeline.

export const input = z.object({
  drive_item_id: z.string().min(1),
  parts: z.array(z.object({ from: z.number().int().min(1), to: z.number().int().min(1) })).min(2).max(MAX_PARTS),
  // The invoice as the reviewer opened it; FIN-API refuses the closing decision if it has changed.
  expect: z.object({ review_state: z.string(), decisions: z.number().int().min(0) }).optional(),
});

export const output = z.object({
  ok: z.boolean(),
  message: z.string().default(""),
  names: z.array(z.string()).default([]),
});

export default defineFunction<typeof input>(async (ctx) => {
  refuseCrossSite(ctx as any);
  const who = (ctx as any).userId ?? (ctx as any).identity?.user?.id ?? "unidentified session";
  const pdf = await readInvoicePdf(ctx, ctx.input.drive_item_id);
  if (!pdf.ok) return { ok: false, message: pdf.message, names: [] };

  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(pdf.bytes, { ignoreEncryption: false });
  } catch (e: any) {
    return { ok: false, message: `The PDF could not be opened to split it (${String(e?.message ?? e).slice(0, 120)}).`, names: [] };
  }
  const checked = checkParts(ctx.input.parts, doc.getPageCount());
  if (!checked.ok) return { ok: false, message: checked.message, names: [] };
  const parts = checked.parts;

  const names: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const out = await PDFDocument.create();
    const pages = await out.copyPages(doc, Array.from({ length: p.to - p.from + 1 }, (_, k) => p.from - 1 + k));
    pages.forEach((pg) => out.addPage(pg));
    const bytes = await out.save();
    const put = await putInInbox(ctx, partName(pdf.name, i, parts.length, p), bytes);
    if (!put.ok) {
      const done = names.length ? ` Already in New Invoices: ${names.join(", ")}.` : "";
      ctx.log.error("Split: a part did not reach New Invoices", { drive_item_id: ctx.input.drive_item_id, part: i + 1, message: put.message });
      return { ok: false, message: `Part ${i + 1} (${pagesText(p)}) did not reach New Invoices: ${put.message} The original is not closed.${done}`, names };
    }
    names.push(put.name);
  }

  // Every part is in New Invoices: close the original, attributed to the reviewer.
  let closed: any;
  try {
    closed = await callFinApi<any>(ctx as any, {
      action: "decide", drive_item_id: ctx.input.drive_item_id, decision: "reject", reason: "split",
      note: splitNote(parts, names), corrections: {}, boxes: {}, confirmed: [],
      ...(ctx.input.expect ? { expect: ctx.input.expect } : {}), decided_by: who,
    });
  } catch (e: any) {
    closed = { ok: false, message: String(e?.message ?? e) };
  }
  try {
    await callFinApi(ctx as any, { action: "sweep", only_names: names }, 60_000);
  } catch (e: any) {
    ctx.log.warn("Sweep after split failed; the change notification will pick the parts up", { error: String(e?.message ?? e) });
  }
  ctx.log.info("Invoice split", { drive_item_id: ctx.input.drive_item_id, parts: names.length, by: who, closed: closed?.ok !== false });
  if (closed?.ok === false) {
    return { ok: false, names, message: `The ${names.length} parts are in New Invoices, but the original was not closed: ${closed?.message ?? "FIN-API refused"}. Do not split it again: reject it as "Something else", noting it was split.` };
  }
  return { ok: true, names, message: `Split into ${names.length} invoices. Each is being read and will appear in the queue.` };
}, { input });
