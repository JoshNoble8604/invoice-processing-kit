import { describe, it, expect } from "vitest";
import { bucketOf, matchesOnFile, nextStep, policyFields, confidenceLine, findings, flaggedFields, heldForConfidence, label, linesFlagged, money, openByCurrency, stats, whyLine, type Invoice } from "../lib/review";

const inv = (p: Partial<Invoice>): Invoice => ({
  row_id: "1", drive_item_id: "d", file_name: "f.pdf", summary: { currency: "USD", total: 100, payable: true },
  fields: {}, validation: { errors: [] }, review_state: "auto_approved", processed_at: null, ledger: null, ...p,
});

describe("buckets", () => {
  it("puts each invoice where a reviewer expects it", () => {
    expect(bucketOf(inv({ review_state: "pending" }))).toBe("needs_review");
    expect(bucketOf(inv({ review_state: "rejected" }))).toBe("rejected");
    expect(bucketOf(inv({ summary: { payable: false } }))).toBe("filed");
    expect(bucketOf(inv({ review_state: "approved" }))).toBe("approved");
    expect(bucketOf(inv({}))).toBe("approved");
  });
});

describe("why it stopped", () => {
  it("leads with the finding that costs money", () => {
    const i = inv({ review_state: "pending", validation: { errors: [
      { code: "OVER_APPROVAL_LIMIT", message: "Total over limit" },
      { code: "DUPLICATE_INVOICE", message: "Already on file as X" },
    ] } });
    expect(findings(i)[0].code).toBe("DUPLICATE_INVOICE");
    expect(whyLine(i)).toEqual({ text: "Already on file as X (+1 more)", tone: "red" });
  });

  it("names low-confidence required fields when there is no error", () => {
    const i = inv({ review_state: "pending", validation: { errors: [], low_confidence_fields: [{ field: "invoice_number", confidence: 0.6, required: true }] } });
    expect(whyLine(i).text).toBe("Low read confidence on invoice number");
  });

  it("is quiet for what needed nobody", () => {
    expect(whyLine(inv({})).text).toBe("Approved automatically");
    expect(whyLine(inv({ summary: { payable: false } })).text).toBe("Filed — nothing to pay");
  });
});

describe("money", () => {
  it("shows each amount in its own currency", () => {
    expect(money(26000, "GBP")).toBe("£26,000.00");
    expect(money(2447.91, "USD")).toBe("$2,447.91");
    expect(money(null, "USD")).toBe("—");
  });

  it("never adds pounds to dollars, and leaves out filed and rejected", () => {
    const rows = [
      inv({ summary: { currency: "USD", total: 100, payable: true } }),
      inv({ summary: { currency: "GBP", total: 50, payable: true } }),
      inv({ summary: { currency: "USD", total: 999, payable: false } }),
      inv({ review_state: "rejected", summary: { currency: "USD", total: 500, payable: true } }),
    ];
    expect(openByCurrency(rows)).toEqual([
      { currency: "USD", total: 100, count: 1 },
      { currency: "GBP", total: 50, count: 1 },
    ]);
  });
});

describe("stats", () => {
  it("counts touchless and money holds", () => {
    const s = stats([inv({}), inv({ review_state: "pending", validation: { errors: [{ code: "ALREADY_PAID" }] } }), inv({ summary: { payable: false } })]);
    expect(s).toMatchObject({ total: 3, needs_review: 1, approved: 1, filed: 1, held_money: 1, touchless_pct: 67 });
  });
});

describe("the detail view", () => {
  it("marks the fields a finding points at, and every bank field when the bank changed", () => {
    const f = flaggedFields(inv({ validation: { errors: [{ field: "total", code: "DOES_NOT_ADD_UP" }, { field: "bank_details", code: "BANK_DETAILS_CHANGED" }] } }));
    expect(f.has("Inv_Total")).toBe(true);
    expect(f.has("Inv_Bank_IBAN")).toBe(true);
  });
  it("labels fields for people", () => { expect(label("Inv_Bank_IBAN")).toBe("Bank IBAN"); });
});

describe("marking what failed, and finding doubtful reads", () => {
  it("marks every field a finding names, and all of Pay to for a bank finding", () => {
    const f = flaggedFields(inv({ validation: { errors: [
      { field: "bill_to", code: "X" }, { field: "payment_terms", code: "X" }, { field: "bank_swift", code: "NOT_ON_PAGE" },
      { field: "bank_details", code: "NEW_BANK_DETAILS" }] } }));
    for (const k of ["Inv_Bill_To", "Inv_Payment_Terms", "Inv_Bank_SWIFT", "Inv_Bank_Account_Number", "Inv_Bank_Name"]) expect(f.has(k)).toBe(true);
  });

  it("does not mark the invoice number red because the document is a duplicate", () => {
    expect(flaggedFields(inv({ validation: { errors: [{ field: "invoice_number", code: "DUPLICATE_INVOICE" },
      { field: "invoice_number", code: "ALREADY_PAID" }] } })).size).toBe(0);
  });

  it("puts a document that is not a bill in the banner, first, without marking a field", () => {
    const i = inv({ validation: { errors: [{ field: "total", code: "OVER_APPROVAL_LIMIT" }, { field: "document_kind", code: "NOT_A_BILL" }] } });
    expect(flaggedFields(i).size).toBe(0);
    expect(findings(i)[0].code).toBe("NOT_A_BILL");
  });

  it("leaves low confidence to the amber marking", () => {
    const f = flaggedFields(inv({ validation: { errors: [], low_confidence_fields: [{ field: "total", confidence: 0.6, required: true }] } }));
    expect(f.size).toBe(0);
  });

  it("outlines the line items when the lines do not add up", () => {
    expect(linesFlagged(inv({ validation: { errors: [{ field: "subtotal", code: "DOES_NOT_ADD_UP" }] } }))).toBe(true);
    expect(linesFlagged(inv({ validation: { errors: [{ field: "vendor_name", code: "VENDOR_IS_CUSTOMER" }] } }))).toBe(false);
  });

  it("puts a held invoice on the Low confidence tab only when the read is in doubt", () => {
    const held = (v: Invoice["validation"]) => inv({ review_state: "pending", validation: v });
    expect(heldForConfidence(held({ errors: [], low_confidence_fields: [{ field: "total", confidence: 0.6, required: true }] }))).toBe(true);
    expect(heldForConfidence(held({ errors: [{ field: "bank_iban", code: "NOT_ON_PAGE" }] }))).toBe(true);
    expect(heldForConfidence(held({ errors: [{ field: "invoice_number", code: "DUPLICATE_INVOICE" }] }))).toBe(false);
    expect(heldForConfidence(held({ errors: [], low_confidence_fields: [{ field: "po_number", confidence: 0.5, required: false }] }))).toBe(false);
    expect(heldForConfidence(inv({ review_state: "approved", validation: { errors: [], low_confidence_fields: [{ field: "total", confidence: 0.6, required: true }] } }))).toBe(false);
  });

  it("says what is in doubt", () => {
    const i = inv({ review_state: "pending", validation: { errors: [{ field: "bank_iban", code: "NOT_ON_PAGE" }],
      low_confidence_fields: [{ field: "total", confidence: 0.62, required: true }] } });
    expect(confidenceLine(i).text).toBe("Read below 85%: Total 62% · Not found on the page: Bank IBAN");
  });
});

describe("red for the read, the banner for policy", () => {
  it("leaves an over-limit total uncoloured, and offers to confirm a value not found on the page", async () => {
    const { confirmableFlags } = await import("../lib/review");
    const i = inv({ validation: { errors: [{ field: "total", code: "OVER_APPROVAL_LIMIT" }, { field: "invoice_number", code: "NOT_ON_PAGE" },
      { field: "bank_iban", code: "NOT_ON_PAGE" }] } });
    expect(flaggedFields(i).has("Inv_Total")).toBe(false);
    expect([...confirmableFlags(i)]).toEqual(["Inv_Invoice_Number"]);
  });
});

describe("approval-only holds, matches on file and what to do", () => {
  const inv = (errors: any[], extra: any = {}): any => ({ drive_item_id: "a", file_name: "a.pdf", review_state: "pending",
    summary: { vendor_name: "Wingtip", total: 73850, currency: "USD", invoice_key: "wingtip|1150528" }, fields: {},
    validation: { errors, warnings: [], low_confidence_fields: [] }, ...extra });
  const limit = { field: "total", code: "OVER_APPROVAL_LIMIT", message: "over" };

  it("puts a clean read held only for its amount in Needs approval, and anything else in Needs review", () => {
    expect(bucketOf(inv([limit]))).toBe("needs_approval");
    expect(bucketOf(inv([limit, { field: "total", code: "DOES_NOT_ADD_UP" }]))).toBe("needs_review");
    expect(bucketOf(inv([limit], { validation: { errors: [limit], low_confidence_fields: [{ field: "total", confidence: 0.5, required: true }] } }))).toBe("needs_review");
  });

  it("marks the field a hold is about, unless it is already red", () => {
    expect([...policyFields(inv([limit]))]).toEqual(["Inv_Total"]);
    expect([...policyFields(inv([{ field: "invoice_number", code: "DUPLICATE_INVOICE" }]))]).toEqual(["Inv_Invoice_Number"]);
  });

  it("finds the invoice on file by its key or by the file the finding names", () => {
    const dup = inv([{ field: "invoice_number", code: "DUPLICATE_INVOICE", message: "Already on file as old.pdf — do not pay twice" }]);
    const same: any = { drive_item_id: "b", file_name: "other.pdf", summary: { invoice_key: "wingtip|1150528" } };
    const named: any = { drive_item_id: "c", file_name: "old.pdf", summary: {} };
    const gone: any = { drive_item_id: "d", file_name: "old.pdf", review_state: "withdrawn", summary: {} };
    expect(matchesOnFile(dup, [dup, same, named, gone]).map((m) => m.drive_item_id)).toEqual(["b", "c"]);
  });

  it("says what to do", () => {
    expect(nextStep(inv([limit]))).toBe("Read cleanly. Approve if this $73,850.00 with Wingtip is expected, otherwise reject.");
    expect(nextStep(inv([{ field: "invoice_number", code: "DUPLICATE_INVOICE" }]))).toMatch(/^Compare it with the invoice on file/);
    expect(nextStep(inv([limit], { review_state: "approved" }))).toBeNull();
  });
});

describe("line keys", () => {
  it("names a line by its place in the list", () => {
    expect(label("line:0")).toBe("Line 1");
    expect(label("Inv_Bank_IBAN")).toBe("Bank IBAN");
  });
});

describe("a field's value as the panel shows it", () => {
  it("shows an amount with two decimals and leaves anything else alone", async () => {
    const { fieldText } = await import("../lib/review");
    expect(fieldText("Inv_Total", 385.6)).toBe("385.60");
    expect(fieldText("Inv_Total", "385.6")).toBe("385.60");
    expect(fieldText("Inv_Invoice_Number", "0042")).toBe("0042");
    expect(fieldText("Inv_Tax_Rate", 20)).toBe("20");
  });
});
