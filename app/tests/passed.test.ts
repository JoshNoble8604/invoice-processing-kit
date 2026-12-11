import { describe, it, expect } from "vitest";
import * as v from "../lib/validation.js";
import { CHECK_ORDER, checksView } from "../lib/passed";
import type { Invoice } from "../lib/review";

// What the review screen says was checked. A check is passed only when the pipeline recorded it.

const fields = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, x]) => [k, { v: x, c: 0.95 }]));
const base = (over: Partial<Invoice> = {}): Invoice => ({
  row_id: "1", drive_item_id: "d1", file_name: "Coho Consulting 210303.pdf", review_state: "auto_approved", processed_at: null, ledger: null,
  summary: { vendor_name: "Coho Consulting One Ltd", invoice_number: "210303", invoice_key: "calibreone|210303", currency: "GBP",
    total: 26000, invoice_date: "2021-03-16", due_date: "2021-03-30", bank_ref: "iban:GB48HBUK40241792066823" },
  fields: { ...fields({ Inv_Subtotal: 21666.67, Inv_Tax_Rate: 20, Inv_Tax_Amount: 4333.33, Inv_Total: 26000, Inv_Balance_Due: 26000,
    Inv_Payment_Terms: "Net 14 days", Inv_Bank_IBAN: "GB48HBUK40241792066823", Inv_Invoice_Date: "16/03/2021" }),
    line_items: [{ description: "Retainer fee", amount: 21666.67 }] },
  validation: { errors: [], warnings: [], checks: { totals: "p", tax_rate: "p", due_date: "p", iban: "p", duplicate: "p", paid: "p", bank: "p", limit: "p" } } as any,
  ...over,
});

describe("what was checked", () => {
  it("knows every check id the pipeline can record (lib/validation.js INVOICE_CHECK_IDS)", () => {
    expect(CHECK_ORDER).toEqual(v.INVOICE_CHECK_IDS);
  });

  it("shows each recorded check with the figures behind it", () => {
    const view = checksView(base());
    expect(view.recorded).toBe(true);
    const by = Object.fromEntries(view.rows.map((r) => [r.id, r]));
    expect(by.totals.status).toBe("passed");
    expect(by.totals.detail).toContain("1 line add up to the subtotal £21,666.67");
    expect(by.totals.detail).toContain("subtotal £21,666.67 + tax £4,333.33 = total £26,000.00");
    expect(by.tax_rate.detail).toBe("20% of £21,666.67 is £4,333.33.");
    expect(by.due_date.detail).toBe("Due 14 days after the invoice date; terms printed as “Net 14 days”.");
    expect(by.limit.detail).toBe("£26,000.00 is within the auto-approval limit for GBP.");
    expect(view.rows.map((r) => r.id)).toEqual(["totals", "tax_rate", "due_date", "iban", "limit", "duplicate", "paid", "bank"]);
  });

  it("says what did not run instead of showing it as passed", () => {
    const view = checksView(base({ validation: { errors: [], checks: { totals: "p" } } as any }));
    expect(view.rows.map((r) => r.id)).toEqual(["totals"]);
    expect(view.notRun.map((n) => n.id)).toContain("tax_rate");
    expect(view.notRun.find((n) => n.id === "bank")!.why).toBe("no bank details printed");
  });

  it("points a held check at its finding", () => {
    const view = checksView(base({ validation: { errors: [{ code: "DUPLICATE_INVOICE", message: "Already on file as X.pdf — do not pay twice" }],
      checks: { duplicate: "f" } } as any }));
    expect(view.rows[0]).toMatchObject({ id: "duplicate", status: "held", detail: "Already on file as X.pdf — do not pay twice" });
  });

  it("uses a reviewer's re-check for the checks it re-ran, and the read's for the rest", () => {
    const view = checksView(base({ validation: { errors: [], checks: { totals: "f", limit: "p" },
      after_review: { checks: { totals: "p" } } } as any }));
    expect(view.rows.find((r) => r.id === "totals")!.status).toBe("passed");
    expect(view.rows.find((r) => r.id === "limit")!.status).toBe("passed");
  });

  it("shows nothing as passed on an invoice read before checks were recorded, except what prior_findings proves", () => {
    const old = checksView(base({ validation: { errors: [] } as any }));
    expect(old.recorded).toBe(false);
    expect(old.rows).toEqual([]);
    expect(old.notRun).toEqual([]);
    const withPrior = checksView(base({ validation: { errors: [] } as any,
      summary: { ...base().summary, prior_findings: { duplicates: [] } } }));
    expect(withPrior.rows.map((r) => [r.id, r.status])).toEqual([["duplicate", "passed"], ["paid", "passed"], ["bank", "passed"]]);
  });

  it("does not claim the on-file checks for a receipt, which is never matched as a bill", () => {
    const receipt = checksView(base({ validation: { errors: [] } as any,
      summary: { ...base().summary, document_kind: "receipt", bank_ref: null, prior_findings: {} } }));
    expect(receipt.rows).toEqual([]);
  });

  it("shows an id it does not know yet under its own name rather than dropping it", () => {
    const view = checksView(base({ validation: { errors: [], checks: { new_rule: "p" } } as any }));
    expect(view.rows[0]).toMatchObject({ id: "new_rule", title: "new rule", status: "passed" });
  });
});
