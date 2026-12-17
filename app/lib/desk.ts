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
    // Last four of each part only: the model never needs the full account (security review F-07).
    bank_ref: s.bank_ref ? mask(s.bank_ref) : null,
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

/* ---- A vendor's history, for "does this look normal?" ----------------------------------
 * What the invoices on file say about one vendor over a window (12 months by default): how
 * often they bill, how much in each currency (never converted), how their invoices were
 * handled, which bank details they have used and which line items they usually bill. Given
 * one invoice, it also says how that invoice compares: amount against the usual range, the
 * gap since the last one, bank details and currency against what was used before, and line
 * items never billed before.
 *
 * Bank details are shown as their last four characters only. The model is told what they
 * are, not given an account number to repeat. The comparison is evidence for a person, never
 * a verdict: a finding on the invoice (a duplicate, a changed account) outranks "looks
 * normal", and the result says so. */

const vKey = (v: unknown) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const dayOf = (inv: Invoice) => {
  const d = Date.parse(String(inv.summary?.invoice_date ?? "")) || Date.parse(String(inv.processed_at ?? ""));
  return Number.isFinite(d) ? d : null;
};
const mask = (ref: unknown) => String(ref ?? "").split("|").map((p) => {
  const [kind, val = ""] = p.split(":");
  return `${kind} …${val.slice(-4)}`;
}).join(", ");
const lineKey = (s: unknown) => String(s ?? "").toLowerCase().replace(/\d+/g, "#").replace(/[^a-z#]+/g, " ").trim();
const median = (xs: number[]) => { const a = [...xs].sort((x, y) => x - y); const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
const r2 = (n: number) => Math.round(n * 100) / 100;

/** The vendors on file whose name contains the query, as written on their invoices. */
export function vendorsMatching(all: Invoice[], query: string): string[] {
  const q = vKey(query);
  const names = new Map<string, string>();
  for (const i of all) {
    const n = i.summary?.vendor_name;
    if (n && vKey(n).includes(q)) names.set(vKey(n), String(n));
  }
  return [...names.values()];
}

export function vendorHistory(all: Invoice[], vendor: string, opts: { invoice?: Invoice; months?: number; now?: number } = {}) {
  const months = opts.months ?? 12;
  const now = opts.now ?? Date.now();
  const since = now - months * 30.44 * 86400000;
  const key = vKey(vendor);
  const mine = all.filter((i) => vKey(i.summary?.vendor_name) === key);
  const target = opts.invoice;
  // The baseline: this vendor's invoices in the window, not the one being judged, not rejected,
  // and only bills (a receipt or credit note is not a charge to compare amounts with).
  const inWindow = mine.filter((i) => { const d = dayOf(i); return d !== null && d >= since; });
  const bills = inWindow.filter((i) => i.drive_item_id !== target?.drive_item_id && i.review_state !== "rejected"
    && !["receipt", "payment_confirmation", "credit_note"].includes(String(i.summary?.document_kind ?? "invoice")));

  const byCurrency = new Map<string, number[]>();
  for (const i of bills) {
    const t = i.summary?.total, c = i.summary?.currency;
    if (typeof t === "number" && c) byCurrency.set(c, [...(byCurrency.get(c) ?? []), t]);
  }
  const amounts = [...byCurrency.entries()].map(([currency, xs]) => ({
    currency, count: xs.length, total: r2(xs.reduce((a, b) => a + b, 0)), median: r2(median(xs)),
    min: r2(Math.min(...xs)), max: r2(Math.max(...xs)),
  }));

  const days = bills.map(dayOf).filter((d): d is number => d !== null).sort((a, b) => a - b);
  const gaps = days.slice(1).map((d, i) => Math.round((d - days[i]) / 86400000)).filter((g) => g > 0);
  const banks = new Map<string, { last4: string; invoices: number; approved: number }>();
  for (const i of mine) {
    const ref = i.summary?.bank_ref;
    if (!ref || i.drive_item_id === target?.drive_item_id) continue;
    const b = banks.get(ref) ?? { last4: mask(ref), invoices: 0, approved: 0 };
    b.invoices++;
    if (i.review_state === "approved" || i.review_state === "auto_approved") b.approved++;
    banks.set(ref, b);
  }
  const lines = new Map<string, number>();
  for (const i of bills) for (const l of ((i.fields as any)?.line_items ?? [])) {
    const k = lineKey(l?.description);
    if (k) lines.set(k, (lines.get(k) ?? 0) + 1);
  }
  const handled: Record<string, number> = {};
  const holds: Record<string, number> = {};
  for (const i of inWindow) {
    if (i.drive_item_id === target?.drive_item_id) continue;
    handled[bucketOf(i)] = (handled[bucketOf(i)] ?? 0) + 1;
    for (const e of i.validation?.errors ?? []) if (e.code) holds[e.code] = (holds[e.code] ?? 0) + 1;
  }
  const corrections: Record<string, number> = {};
  for (const i of mine) for (const [k, f] of Object.entries((i.fields ?? {}) as Record<string, any>)) {
    if (f && typeof f === "object" && f.by === "human") corrections[k] = (corrections[k] ?? 0) + 1;
  }

  const history = {
    vendor: mine[0]?.summary?.vendor_name ?? vendor,
    window_months: months,
    invoices_on_file: mine.length,
    bills_in_window: bills.length,
    // Older invoices exist but fall outside the window: say so, so a longer window can be offered.
    older_than_window: mine.filter((i) => { const d = dayOf(i); return d !== null && d < since; }).length,
    newest_older_invoice_date: (() => {
      const ds = mine.map(dayOf).filter((d): d is number => d !== null && d < since);
      return ds.length ? new Date(Math.max(...ds)).toISOString().slice(0, 10) : null;
    })(),
    amounts_by_currency: amounts,
    typical_days_between_invoices: gaps.length ? Math.round(median(gaps)) : null,
    last_invoice_date: days.length ? new Date(days[days.length - 1]).toISOString().slice(0, 10) : null,
    handled_in_window: handled,
    hold_reasons_in_window: holds,
    bank_details_used: [...banks.values()],
    usual_line_items: [...lines.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([description, times]) => ({ description, times })),
    fields_corrected_by_reviewers: corrections,
    recent: [...mine].sort((a, b) => (dayOf(b) ?? 0) - (dayOf(a) ?? 0)).slice(0, 10).map(brief),
  };
  if (!target) return { ...history, comparison: null };

  const s = target.summary ?? {};
  const sameCur = amounts.find((a) => a.currency === s.currency) ?? null;
  const t = typeof s.total === "number" ? s.total : null;
  const prev = days.filter((d) => d < (dayOf(target) ?? Infinity));
  const gap = prev.length && dayOf(target) !== null ? Math.round(((dayOf(target) as number) - prev[prev.length - 1]) / 86400000) : null;
  const newLines = ((target.fields as any)?.line_items ?? []).map((l: any) => String(l?.description ?? ""))
    .filter((d: string) => d && !lines.has(lineKey(d)));
  const bankKnown = s.bank_ref ? banks.get(s.bank_ref) ?? null : null;
  const notes: string[] = [];
  const older = mine.filter((i) => i.drive_item_id !== target.drive_item_id && (dayOf(i) ?? Infinity) < since).length;
  if (!bills.length) notes.push(`No other invoices from this vendor in the last ${months} months to compare with`
    + (older ? `; ${older} older one${older === 1 ? " is" : "s are"} on file, so a longer window would give a comparison.` : "."));
  else if (bills.length < 3) notes.push(`Only ${bills.length} other invoice${bills.length === 1 ? "" : "s"} to compare with; treat the comparison as thin.`);
  if (s.currency && amounts.length && !sameCur) notes.push(`Billed in ${s.currency}; earlier invoices were in ${amounts.map((a) => a.currency).join(", ")}.`);
  if (t !== null && sameCur && sameCur.count >= 3) {
    if (t > sameCur.max) notes.push(`Higher than any earlier invoice in ${s.currency} (previous highest ${sameCur.max}).`);
    else if (t < sameCur.min) notes.push(`Lower than any earlier invoice in ${s.currency} (previous lowest ${sameCur.min}).`);
    if (sameCur.median > 0 && t / sameCur.median >= 2) notes.push(`${r2(t / sameCur.median)}× the usual amount (median ${sameCur.median}).`);
  }
  if (s.bank_ref && banks.size && !bankKnown) notes.push("Bank details not seen on any earlier invoice from this vendor.");
  else if (bankKnown && !bankKnown.approved) notes.push("Bank details seen before, but never on an approved invoice.");
  const typical = history.typical_days_between_invoices;
  if (gap !== null && typical && gap < typical / 3) notes.push(`Arrived ${gap} days after the previous invoice; usually about ${typical}.`);
  if (newLines.length && lines.size) notes.push(`${newLines.length} line item${newLines.length === 1 ? "" : "s"} not billed before: ${newLines.slice(0, 5).join("; ")}.`);
  const findingsNow = findings(target).map((f) => f.code);
  return {
    ...history,
    comparison: {
      invoice: brief(target),
      amount_vs_usual: t !== null && sameCur ? { total: t, currency: s.currency, median: sameCur.median, min: sameCur.min, max: sameCur.max,
        ratio_to_median: sameCur.median ? r2(t / sameCur.median) : null } : null,
      days_since_previous: gap,
      bank_details: s.bank_ref ? { last4: mask(s.bank_ref), seen_before: !!bankKnown, on_approved_invoices: bankKnown?.approved ?? 0 } : null,
      new_line_items: newLines.slice(0, 10),
      unusual: notes,
      findings_on_this_invoice: findingsNow,
      caution: findingsNow.length
        ? "This invoice has findings; they decide what happens to it whatever the history shows."
        : "History is evidence for a person, not a verdict.",
    },
  };
}
