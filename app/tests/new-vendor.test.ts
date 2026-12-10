import { describe, it, expect } from "vitest";
import * as rules from "../lib/validation.js";

// The first bill from a vendor nobody has approved anything from waits for a person.
const v: any = rules;

describe("a vendor nobody has approved anything from (NEW_VENDOR)", () => {
  const summary = (s: Record<string, unknown>) => ({ document_kind: "invoice", currency: "GBP", ...s });
  const bill = (key: string, more: Record<string, unknown> = {}) => summary({ invoice_key: key, total: 10, ...more });
  const rec = (s: any) => ({ summary: s, validation: { errors: [] }, review_state: "auto_approved" });
  const codes = (r: any) => r.validation.errors.map((e: any) => e.code);

  it("holds the first bill from a vendor, with no bank details printed", () => {
    const r = v.applyPriorFindings(rec(bill("fresh|1")), [], "s");
    expect(r.review_state).toBe("pending");
    expect(codes(r)).toEqual(["NEW_VENDOR"]);
  });

  it("still holds while the vendor's only earlier bills are waiting or rejected", () => {
    const priors = [
      { drive_item_id: "p", file_name: "p", review_state: "pending", summary: bill("fresh|0") },
      { drive_item_id: "q", file_name: "q", review_state: "rejected", summary: bill("fresh|9") },
    ];
    expect(codes(v.applyPriorFindings(rec(bill("fresh|1")), priors, "s"))).toEqual(["NEW_VENDOR"]);
  });

  it("lets the next bill through once one from the vendor is approved", () => {
    const priors = [{ drive_item_id: "p", file_name: "p", review_state: "approved", summary: bill("fresh|0") }];
    expect(v.applyPriorFindings(rec(bill("fresh|1")), priors, "s").review_state).toBe("auto_approved");
  });

  it("is said once when the bank-details hold already applies, and never for receipts or credits", () => {
    expect(codes(v.applyPriorFindings(rec(bill("fresh|1", { bank_ref: "GB00X" })), [], "s"))).toEqual(["NEW_BANK_DETAILS"]);
    expect(codes(v.applyPriorFindings(rec(bill("fresh|1", { document_kind: "receipt" })), [], "s"))).not.toContain("NEW_VENDOR");
    expect(codes(v.applyPriorFindings(rec(bill("fresh|1", { document_kind: "credit_note" })), [], "s"))).not.toContain("NEW_VENDOR");
  });

  it("does not re-hold history on a backfill", () => {
    const rows = [{ row_id: 1, drive_item_id: "a", file_name: "a", review_state: "auto_approved", summary: { ...bill("fresh|1"), document_kind: "invoice", currency: "USD" } }];
    expect(v.backfillPriorFindings(rows)).toEqual([]);
  });
});
