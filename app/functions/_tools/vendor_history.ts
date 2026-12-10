import { z } from "zod";
import { defineTool } from "@trayai/helix-sdk";
import { findInvoice, loadInvoices, vendorHistory, vendorsMatching } from "../../lib/desk";

// Read-only: what the invoices on file say about one vendor, and how one invoice compares.
export default defineTool({
  name: "vendor_history",
  description:
    "A vendor's history from the invoices on file over the last N months (default 12): how often they bill, amounts per " +
    "currency (median, range; never converted), how their invoices were handled and why held, bank details used (last 4 only), " +
    "usual line items and fields reviewers corrected. Pass invoice_ref (drive_item_id, invoice number or file name) to also " +
    "compare that invoice: amount against the usual range, days since the previous invoice, bank details and currency against " +
    "earlier ones, and line items never billed before. Use it for any question about whether an invoice or vendor looks normal.",
  input: z.object({
    vendor: z.string().optional().describe("Part of the vendor name; not needed when invoice_ref is given"),
    invoice_ref: z.string().optional(),
    months: z.number().int().min(1).max(60).default(12),
  }),
  handler: async (ctx) => {
    const { vendor, invoice_ref, months } = ctx.input;
    const all = await loadInvoices(ctx as any);
    let invoice;
    if (invoice_ref) {
      const hits = findInvoice(all, invoice_ref);
      if (hits.length !== 1) {
        return { found: false, message: hits.length ? "That matches several invoices; pass a drive_item_id." : "No invoice matches that reference.",
          candidates: hits.slice(0, 10).map((i) => ({ drive_item_id: i.drive_item_id, file_name: i.file_name, vendor: i.summary?.vendor_name ?? null })) };
      }
      invoice = hits[0];
    }
    const name = invoice?.summary?.vendor_name ?? null;
    let target = name ? String(name) : null;
    if (!target) {
      if (!vendor) return { found: false, message: "Give a vendor name or an invoice." };
      const names = vendorsMatching(all, vendor);
      if (names.length !== 1) return { found: false, message: names.length ? "Several vendors match; ask which one." : "No vendor on file matches that name.", vendors: names.slice(0, 20) };
      target = names[0];
    }
    return { found: true, history: vendorHistory(all, target, { invoice, months }) };
  },
});
