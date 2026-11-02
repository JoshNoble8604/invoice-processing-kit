import { z } from "zod";
import { defineTool } from "@trayai/helix-sdk";
import { detail, findInvoice, loadInvoices } from "../../lib/desk";

// Read-only: one invoice with its findings, what to do next, and any matching invoice on file.
export default defineTool({
  name: "get_invoice",
  description:
    "Get one invoice by drive_item_id, invoice number (e.g. INV-0367) or part of its file name: its findings, " +
    "the next step a reviewer should take, invoices on file it duplicates, and past decisions. " +
    "If the reference matches several invoices, returns the candidates instead.",
  input: z.object({ ref: z.string().min(1) }),
  handler: async (ctx) => {
    const all = await loadInvoices(ctx as any);
    const hits = findInvoice(all, ctx.input.ref);
    if (hits.length === 0) return { found: false };
    if (hits.length > 1) return { found: false, ambiguous: hits.slice(0, 10).map((i) => ({ drive_item_id: i.drive_item_id, file_name: i.file_name, review_state: i.review_state })) };
    return { found: true, invoice: detail(hits[0], all) };
  },
});
