import { z } from "zod";
import { defineTool } from "@trayai/helix-sdk";
import { brief, loadInvoices } from "../../lib/desk";

// Read-only: the queue as the app shows it, optionally narrowed.
export default defineTool({
  name: "list_invoices",
  description:
    "List invoices on file with vendor, number, total, due date, bucket and why each is held. " +
    "Buckets: needs_review (a person must check the read), needs_approval (read cleanly, held only for the amount), " +
    "approved, filed (nothing to pay), rejected. Withdrawn invoices are left out.",
  input: z.object({
    bucket: z.enum(["needs_review", "needs_approval", "approved", "filed", "rejected"]).optional(),
    vendor: z.string().optional().describe("Part of the vendor name"),
    limit: z.number().int().min(1).max(100).default(25),
  }),
  handler: async (ctx) => {
    const { bucket, vendor, limit } = ctx.input;
    const rows = (await loadInvoices(ctx as any)).map(brief)
      .filter((r) => !bucket || r.bucket === bucket)
      .filter((r) => !vendor || String(r.vendor ?? "").toLowerCase().includes(vendor.toLowerCase()));
    return { count: rows.length, invoices: rows.slice(0, limit) };
  },
});
