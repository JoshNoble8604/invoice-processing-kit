// What the invoice-desk agent's tools read: the same FIN-API "list" the queue shows, reduced to
// what a model needs, and worked out with the same rules as the screens (lib/review.ts) so the
// agent and the queue never disagree about why an invoice is held or what to do next.

import { callFinApi, type FinApiContext } from "./finapi";
import { bucketOf, findings, isWithdrawn, matchesOnFile, nextStep, whyLine, type Invoice } from "./review";

export async function loadInvoices(ctx: FinApiContext): Promise<Invoice[]> {
  const data = await callFinApi<any>(ctx, { action: "list" }, 90_000);
  if (data?.ok === false) throw new Error(data?.message || "FIN-API could not list invoices.");
  return (Array.isArray(data?.invoices) ? data.invoices : []).filter((i: Invoice) => !isWithdrawn(i));
}

/** One line per invoice for a list. */
export function brief(inv: Invoice) {
  const s = inv.summary ?? {};
  return {
    drive_item_id: inv.drive_item_id,
    file_name: inv.file_name,
    vendor: s.vendor_name ?? null,
    invoice_number: s.invoice_number ?? null,
    total: s.total ?? null,
    currency: s.currency ?? null,
    due_date: s.due_date ?? null,
    bucket: bucketOf(inv),
    why: whyLine(inv).text,
  };
}

/** Everything a person would weigh before deciding one invoice. */
export function detail(inv: Invoice, all: Invoice[]) {
  const s = inv.summary ?? {};
  return {
    ...brief(inv),
    review_state: inv.review_state,
    decisions_so_far: inv.validation?.decisions?.length ?? 0,
    invoice_date: s.invoice_date ?? null,
    balance_due: s.balance_due ?? null,
    payable: s.payable ?? null,
    bank_ref: s.bank_ref ?? null,
    findings: findings(inv).map((f) => ({ code: f.code, field: f.field, message: f.message })),
    low_confidence_fields: (inv.validation?.low_confidence_fields ?? []).map((l) => ({ field: l.field, confidence: l.confidence })),
    next_step: nextStep(inv),
    on_file: matchesOnFile(inv, all).map(brief),
    decisions: (inv.validation?.decisions ?? []).map((d) => ({ decision: d.decision, by: d.by, at: d.at, note: d.note })),
  };
}

/** Find an invoice by drive item id, invoice number or part of the file name. */
export function findInvoice(all: Invoice[], ref: string): Invoice[] {
  const q = ref.trim().toLowerCase();
  const exact = all.filter((i) => i.drive_item_id.toLowerCase() === q);
  if (exact.length) return exact;
  const byNumber = all.filter((i) => String(i.summary?.invoice_number ?? "").toLowerCase() === q);
  if (byNumber.length) return byNumber;
  return all.filter((i) => i.file_name.toLowerCase().includes(q));
}
