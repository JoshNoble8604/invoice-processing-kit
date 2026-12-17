// What was checked on an invoice, and how each check came out, with the figures behind it.
//
// The findings only say what failed. "No finding" is also what an invoice looks like when it
// was read before a rule existed, or when a check had nothing to work on (no tax rate printed,
// so the tax was never compared). So a check is shown as passed only when the pipeline
// recorded that it ran: validation.checks, written by the rules (invoiceChecksRun in
// lib/validation.js), one letter per check: p passed, w passed with a note, f held.
//
// After a reviewer corrects values, FIN-API re-runs the read's own checks on the corrected
// values and keeps them as validation.after_review.checks; those replace the read's outcome
// for each check they re-ran. The checks against what is on file and the approval limit are
// not re-run there, so the read's outcome stands for them.
//
// Invoices read before the checks were recorded have none, with one exception that is still
// proof: summary.prior_findings is written only by the check against what is on file, so its
// presence says that check ran (when there was a vendor and number to match on).
//
// The ids are the contract with lib/validation.js (INVOICE_CHECK_IDS): new ones may appear,
// none is renamed. An id this file does not know is shown under its own name, never dropped.

import { label, money, type Invoice } from "./review";

export type CheckStatus = "passed" | "noted" | "held";
export type CheckRow = { id: string; title: string; status: CheckStatus; detail: string };
export type ChecksView = {
  /** False when this invoice was read before the pipeline recorded its checks. */
  recorded: boolean;
  rows: CheckRow[];
  /** Checks that did not run on this invoice, with why, when that is known. */
  notRun: Array<{ id: string; title: string; why: string }>;
};

export const CHECK_ORDER = ["is_bill", "required", "page_text", "on_page", "confidence", "currency", "totals", "lines",
  "tax_rate", "dates", "due_date", "vendor", "bill_to", "vat", "iban", "sort_code", "routing", "limit",
  "duplicate", "paid", "bank", "custom", "erp_vendor", "po"];

const TITLES: Record<string, string> = {
  is_bill: "It is a bill", required: "Required fields present", page_text: "The page has readable text",
  on_page: "Payment values found on the page", confidence: "Read confidently", currency: "Currency recognised",
  totals: "Totals add up", lines: "Line items multiply out", tax_rate: "Tax matches its rate",
  dates: "Invoice date is a date", due_date: "Due date fits the terms", vendor: "Vendor is not us",
  bill_to: "Addressed to us", vat: "VAT number check digits", iban: "IBAN check digits", sort_code: "Sort code is six digits",
  routing: "Routing number check digit", limit: "Within the auto-approval limit",
  duplicate: "Not a duplicate", paid: "Not already paid or credited", bank: "Bank details known for this vendor",
  custom: "Your own fields read",
  erp_vendor: "Vendor set up in NetSuite", po: "Matches its purchase order in NetSuite",
};

/** Why a check that matters did not run, when it can be said from the record. */
const WHY_NOT: Record<string, string> = {
  tax_rate: "no tax rate, tax amount and subtotal all printed", totals: "not enough figures printed to add up",
  due_date: "no due date, or the invoice date is only a month", iban: "no IBAN printed", sort_code: "no sort code printed",
  routing: "no routing number printed", bank: "no bank details printed",
  limit: "not payable, or no currency or total to compare",
  duplicate: "no vendor and invoice number to match on", paid: "no vendor and invoice number to match on",
  po: "no PO number printed",
};

// The same kinds as PAYMENT_KINDS in lib/validation.js: a payment settles a bill, it is not one.
const PAYMENT_KINDS = new Set(["receipt", "payment_confirmation"]);
const CODE = { p: "passed", w: "noted", f: "held" } as const;

const fv = (inv: Invoice, k: string) => (inv.fields as any)?.[k]?.v;
const num = (x: unknown) => { const n = typeof x === "number" ? x : Number.parseFloat(String(x ?? "").replace(/[^0-9.\-]/g, "")); return Number.isFinite(n) ? n : null; };

/** The outcome letters for this invoice: the read's, then a reviewer's re-check over them. */
function outcomes(inv: Invoice): { letters: Record<string, string>; recorded: boolean } {
  const v: any = inv.validation ?? {};
  const read = v.checks && typeof v.checks === "object" ? v.checks as Record<string, string> : null;
  const after = v.after_review?.checks && typeof v.after_review.checks === "object" ? v.after_review.checks as Record<string, string> : {};
  const letters: Record<string, string> = { ...(read ?? {}), ...after };
  if (!read) {
    // Read before checks were recorded: only the on-file check can be proved to have run.
    const s: any = inv.summary ?? {};
    const codes = new Set((v.errors ?? []).map((e: any) => e.code));
    const heldBy = (list: string[]) => (list.some((c) => codes.has(c)) ? "f" : "p");
    const kind = String(s.document_kind ?? "invoice");
    // What priorFindings matches on (summaryKey): without it, it returned before checking anything.
    const keyed = !!(s.invoice_key || (s.vendor_name && s.invoice_number));
    if (s.prior_findings && keyed && !PAYMENT_KINDS.has(kind) && kind !== "credit_note") {
      letters.duplicate ??= heldBy(["DUPLICATE_INVOICE", "POSSIBLE_DUPLICATE"]);
      letters.paid ??= heldBy(["ALREADY_PAID", "PARTLY_PAID", "CREDIT_NOTE_ON_FILE"]);
    }
    if (s.prior_findings && keyed && s.bank_ref) letters.bank ??= heldBy(["BANK_DETAILS_CHANGED", "NEW_BANK_DETAILS"]);
  }
  return { letters, recorded: !!read };
}

/** The figures or facts behind a check, from the invoice as it stands. */
function detailFor(id: string, status: CheckStatus, inv: Invoice, all: Invoice[]): string {
  const s: any = inv.summary ?? {};
  const cur = s.currency ?? null;
  const m = (k: string) => money(num(fv(inv, k)) ?? undefined, cur);
  // A held check is explained by its finding, shown with the findings; here it points there.
  const finding = (codes: string[]) => (inv.validation?.errors ?? []).find((e) => codes.includes(e.code ?? ""))?.message;
  switch (id) {
    case "totals": {
      if (status === "held") return finding(["DOES_NOT_ADD_UP", "SUSPECTED_MISREAD"]) ?? "The figures do not add up.";
      const sub = num(fv(inv, "Inv_Subtotal")), tax = num(fv(inv, "Inv_Tax_Amount")), ship = num(fv(inv, "Inv_Shipping"));
      const disc = num(fv(inv, "Inv_Discount")), total = num(fv(inv, "Inv_Total"));
      const lines = Array.isArray((inv.fields as any)?.line_items) ? (inv.fields as any).line_items : [];
      const summed = lines.map((l: any) => num(l?.amount)).filter((n: number | null): n is number => n !== null);
      const parts: string[] = [];
      if (summed.length && sub !== null) parts.push(`${summed.length} line${summed.length === 1 ? "" : "s"} add up to the subtotal ${money(sub, cur)}`);
      if (total !== null) {
        const terms = [sub !== null ? `subtotal ${money(sub, cur)}` : summed.length ? `lines ${money(summed.reduce((a: number, b: number) => a + b, 0), cur)}` : null,
          disc ? `discount ${money(-Math.abs(disc), cur)}` : null, tax !== null ? `tax ${money(tax, cur)}` : null, ship ? `shipping ${money(ship, cur)}` : null].filter(Boolean);
        if (terms.length) parts.push(`${terms.join(" + ")} = total ${money(total, cur)}`);
      }
      const bal = num(fv(inv, "Inv_Balance_Due"));
      if (total !== null && bal !== null) parts.push(`balance due ${money(bal, cur)}`);
      return (parts.join("; ") || "The printed figures reconcile.") + (status === "noted" ? ". With a note: see the notes below." : ".");
    }
    case "tax_rate": {
      if (status === "held") return finding(["TAX_RATE_MISMATCH"]) ?? "The tax does not match its rate.";
      return `${String(fv(inv, "Inv_Tax_Rate")).replace(/%$/, "")}% of ${m("Inv_Subtotal")} is ${m("Inv_Tax_Amount")}.`;
    }
    case "due_date": {
      if (status === "held") return finding(["DUE_BEFORE_INVOICE", "DUE_DATE_IMPLAUSIBLE", "DUE_DATE_TERMS_MISMATCH"]) ?? "The due date does not fit.";
      const a = Date.parse(String(s.invoice_date ?? "")), b = Date.parse(String(s.due_date ?? ""));
      const days = Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) / 86400000) : null;
      const terms = fv(inv, "Inv_Payment_Terms");
      return `${days !== null ? `Due ${days} day${days === 1 ? "" : "s"} after the invoice date` : "Due date read"}${terms ? `; terms printed as “${terms}”` : ""}${status === "noted" ? " (not exactly the terms, but within them)" : ""}.`;
    }
    case "duplicate": {
      if (status === "held") return finding(["DUPLICATE_INVOICE", "POSSIBLE_DUPLICATE"]) ?? "Matches an invoice on file.";
      const vendor = s.vendor_name ?? "this vendor";
      const same = all.filter((o) => o.drive_item_id !== inv.drive_item_id && o.review_state !== "withdrawn"
        && o.summary?.invoice_key && String(o.summary.invoice_key).split("|")[0] === String(s.invoice_key ?? "").split("|")[0]).length;
      return `No other invoice ${s.invoice_number ?? ""} from ${vendor} on file, and none for the same amount under a look-alike number`
        + (same ? ` (${same} other invoice${same === 1 ? "" : "s"} from ${vendor} compared).` : ".");
    }
    case "paid":
      return status === "held" ? finding(["ALREADY_PAID", "PARTLY_PAID", "CREDIT_NOTE_ON_FILE"]) ?? "A payment or credit is on file against it."
        : "No receipt or credit note on file against this invoice.";
    case "bank":
      return status === "held" ? finding(["BANK_DETAILS_CHANGED", "NEW_BANK_DETAILS"]) ?? "The bank details are not confirmed."
        : `Same bank details as an approved earlier invoice from ${s.vendor_name ?? "this vendor"}.`;
    case "custom": {
      if (status === "held") return finding(["CUSTOM_FIELD_MISSING", "CUSTOM_FIELD_UNSURE"]) ?? "A required field of your own was not read.";
      const mine = Object.keys((inv.fields as any) ?? {}).filter((k) => /^Custom_/.test(k));
      if (status === "noted") return `Every required field of your own was found; ${(inv.validation?.low_confidence_fields ?? []).filter((l) => /^Custom_/.test(l.field)).map((l) => label(l.field)).join(", ")} not clearly.`;
      return mine.length ? `${mine.map(label).join(", ")} found on the page.` : "No field of your own is printed on this invoice; none is required.";
    }
    case "limit":
      return status === "held" ? finding(["OVER_APPROVAL_LIMIT", "NO_APPROVAL_LIMIT"]) ?? "Over the limit."
        : `${money(s.total, cur)} is within the auto-approval limit for ${cur ?? "its currency"}.`;
    case "on_page":
      return status === "held" ? finding(["NOT_ON_PAGE"]) ?? "A value was not found on the page."
        : status === "noted" ? "Found on the page; no currency is printed, read as USD because both parties are in the US."
        : "The vendor, number, dates, total, currency and any bank details were each found on the page.";
    case "confidence": {
      const low = inv.validation?.low_confidence_fields ?? [];
      if (status === "held") return `Read below 85%: ${low.filter((l) => l.required).map((l) => `${label(l.field)} ${Math.round(l.confidence * 100)}%`).join(", ")}.`;
      if (status === "noted") return `Every value that decides the payment read at 85% or better; ${low.map((l) => label(l.field)).join(", ")} lower.`;
      return "Every value that decides the payment was read at 85% or better.";
    }
    case "erp_vendor": {
      if (status === "held") return finding(["VENDOR_NOT_IN_NETSUITE", "VENDOR_INACTIVE_IN_NETSUITE", "NETSUITE_UNAVAILABLE"]) ?? "";
      const nv = inv.validation?.netsuite?.vendor;
      return nv ? `${nv.name ?? "The vendor"} is vendor ${nv.id} in NetSuite${nv.terms ? `, terms ${nv.terms}` : ""}.` : "Found in NetSuite.";
    }
    case "po": {
      if (status === "held") return finding(["PO_NOT_FOUND", "PO_VENDOR_MISMATCH", "PO_NOT_OPEN", "PO_CURRENCY_MISMATCH", "PO_AMOUNT_EXCEEDED"]) ?? "";
      const p = inv.validation?.netsuite?.po;
      return p ? `PO ${p.number} is ${p.status.toLowerCase()} with ${p.vendor ?? "this vendor"}: ${money(p.total, p.currency)} ordered, ${money(p.billed, p.currency)} billed, ${money(p.remaining, p.currency)} left, which covers this invoice.` : "";
    }
    case "iban": return status === "held" ? finding(["IBAN_CHECKSUM"]) ?? "" : `IBAN ${fv(inv, "Inv_Bank_IBAN")} passes its check digits.`;
    case "routing": return status === "held" ? finding(["ROUTING_CHECKSUM"]) ?? "" : `Routing number ${fv(inv, "Inv_Bank_Routing_Number")} passes its check digit.`;
    case "sort_code": return status === "held" ? finding(["BAD_SORT_CODE"]) ?? "" : `Sort code ${fv(inv, "Inv_Bank_Sort_Code")} is six digits.`;
    case "vat": return status === "held" ? finding(["VAT_CHECKSUM"]) ?? "" : `UK VAT number ${fv(inv, "Inv_Vendor_VAT_Number")} passes HMRC's check.`;
    case "vendor": return status === "held" ? finding(["VENDOR_IS_CUSTOMER"]) ?? "" : `${s.vendor_name ?? "The vendor"} is neither us nor the bill-to.`;
    case "bill_to": return status === "held" ? finding(["BILLED_TO_OTHER_COMPANY"]) ?? "" : `Addressed to ${fv(inv, "Inv_Bill_To") ?? "us"}, one of our company names.`;
    case "currency": return status === "held" ? finding(["UNKNOWN_CURRENCY"]) ?? "" : `${cur ?? fv(inv, "Inv_Currency")}.`;
    case "required": return status === "held" ? finding(["MISSING_REQUIRED"]) ?? "" : "Vendor, invoice number, invoice date, total and currency are all present.";
    case "dates": return status === "held" ? finding(["BAD_DATE"]) ?? "" : `${fv(inv, "Inv_Invoice_Date")} read as ${s.invoice_date ?? "a date"}${status === "noted" ? " (day and month order assumed; see the notes)" : ""}.`;
    case "lines": return status === "noted" ? "A line's quantity × unit price differs from its amount; see the notes." : "Every line's quantity × unit price equals its amount.";
    case "is_bill": return status === "held" ? finding(["NOT_A_BILL"]) ?? "" : `Read as ${String(s.document_kind ?? "an invoice").replace(/_/g, " ")}.`;
    case "page_text": return status === "held" ? "No readable text: nothing could be checked against the page." : "The values were checked against the page's text.";
    default: return "";
  }
}

/** What was checked on this invoice, in a fixed order, with the figures behind each check. */
export function checksView(inv: Invoice, all: Invoice[] = []): ChecksView {
  const { letters, recorded } = outcomes(inv);
  const ids = [...CHECK_ORDER.filter((id) => id in letters), ...Object.keys(letters).filter((id) => !CHECK_ORDER.includes(id))];
  const rows: CheckRow[] = ids.flatMap((id) => {
    const status = CODE[letters[id] as keyof typeof CODE];
    if (!status) return [];
    return [{ id, title: TITLES[id] ?? id.replace(/_/g, " "), status, detail: detailFor(id, status, inv, all) }];
  });
  const notRun = recorded ? Object.keys(WHY_NOT).filter((id) => !(id in letters)).map((id) => ({ id, title: TITLES[id], why: WHY_NOT[id] })) : [];
  return { recorded, rows, notRun };
}
