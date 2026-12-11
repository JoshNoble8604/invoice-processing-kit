import { describe, it, expect } from "vitest";
import { FIELDS, suggestionsFor } from "../lib/suggest";
import type { Check } from "../lib/checks";
import type { Invoice } from "../lib/review";

// Offering a correction reviewers keep making, and never one that touches the money.

let n = 0;
const inv = (fields: Record<string, any>, over: Partial<Invoice> = {}): Invoice => {
  n++;
  return { row_id: String(n), drive_item_id: `d${n}`, file_name: `inv-${n}.pdf`, review_state: "pending", processed_at: null, ledger: null,
    summary: {}, validation: { errors: [], decisions: [] }, fields, ...over };
};
const read = (v: unknown) => ({ v, c: 0.95 });
const fixed = (was: unknown, v: unknown) => ({ v, c: 1, by: "human", was });
const approved = (at: string, corrected: string[] = []) => ({ review_state: "approved",
  validation: { errors: [], decisions: [{ decision: "approve", by: "u1", at, corrected }] } } as Partial<Invoice>);
const OLD = "Ankurage Patrel, LLC", NEW = "Ankurage Patrel and Associates, LLC";

const renamedThreeTimes = () => [1, 2, 3].map((i) => inv(
  { Inv_Vendor_Name: read("Ankurage Patrel"), Inv_Bill_To: fixed(OLD, NEW) }, approved(`2026-11-0${i}T10:00:00Z`, ["Inv_Bill_To"])));

describe("suggesting a correction reviewers keep making", () => {
  it("offers it after the same change on three invoices from the vendor", () => {
    const current = inv({ Inv_Vendor_Name: read("Ankurage Patrel"), Inv_Bill_To: read(OLD) });
    const [s] = suggestionsFor(current, [current, ...renamedThreeTimes()]);
    expect(s).toMatchObject({ field: "Inv_Bill_To", from: OLD, to: NEW, times: 3, against: 0, lastAt: "2026-11-03T10:00:00Z" });
  });

  it("does not offer it after only two", () => {
    const current = inv({ Inv_Vendor_Name: read("Ankurage Patrel"), Inv_Bill_To: read(OLD) });
    expect(suggestionsFor(current, renamedThreeTimes().slice(0, 2))).toEqual([]);
  });

  it("counts a check of the read as a correction too", () => {
    const viaCheck = inv({ Inv_Vendor_Name: read("Ankurage Patrel"), Inv_Bill_To: read(OLD) }, { review_state: "auto_approved" });
    const checks = new Map<string, Check>([[viaCheck.drive_item_id, { drive_item_id: viaCheck.drive_item_id, file_name: "", labels: { Inv_Bill_To: NEW },
      lines: null, boxes: {}, checked_by: "u2", checked_at: "2026-11-05T09:00:00Z" }]]);
    const current = inv({ Inv_Vendor_Name: read("Ankurage Patrel"), Inv_Bill_To: read(OLD) });
    const [s] = suggestionsFor(current, [...renamedThreeTimes().slice(0, 2), viaCheck], checks);
    expect(s).toMatchObject({ times: 3, lastAt: "2026-11-05T09:00:00Z" });
  });

  it("holds back when people kept the read value often enough to doubt the change", () => {
    const kept = inv({ Inv_Vendor_Name: read("Ankurage Patrel"), Inv_Bill_To: read(OLD) }, approved("2026-11-04T00:00:00Z"));
    const current = inv({ Inv_Vendor_Name: read("Ankurage Patrel"), Inv_Bill_To: read(OLD) });
    // 3 for, 1 against: under three to one.
    expect(suggestionsFor(current, [...renamedThreeTimes(), kept])).toEqual([]);
  });

  it("ignores invoices nobody looked at, and rejections", () => {
    const auto = inv({ Inv_Vendor_Name: read("Ankurage Patrel"), Inv_Bill_To: read(OLD) }, { review_state: "auto_approved" });
    const rejected = inv({ Inv_Vendor_Name: read("Ankurage Patrel"), Inv_Bill_To: read(OLD) },
      { review_state: "rejected", validation: { errors: [], decisions: [{ decision: "reject", by: "u", at: "x" }] } });
    const current = inv({ Inv_Vendor_Name: read("Ankurage Patrel"), Inv_Bill_To: read(OLD) });
    expect(suggestionsFor(current, [...renamedThreeTimes(), auto, rejected])).toHaveLength(1);
  });

  it("only learns from the same vendor, compared loosely", () => {
    const current = inv({ Inv_Vendor_Name: read("ANKURAGE  PATREL."), Inv_Bill_To: read(OLD) });
    expect(suggestionsFor(current, renamedThreeTimes())).toHaveLength(1);
    const other = inv({ Inv_Vendor_Name: read("Someone Else Ltd"), Inv_Bill_To: read(OLD) });
    expect(suggestionsFor(other, renamedThreeTimes())).toEqual([]);
  });

  it("does not offer a change on a field a person already changed here", () => {
    const current = inv({ Inv_Vendor_Name: read("Ankurage Patrel"), Inv_Bill_To: fixed(OLD, "Something typed") });
    expect(suggestionsFor(current, renamedThreeTimes())).toEqual([]);
  });

  it("never suggests bank details, numbers, amounts, dates, currency or tax ids, however often they were changed", () => {
    for (const k of ["Inv_Bank_IBAN", "Inv_Bank_Account_Number", "Inv_Bank_Sort_Code", "Inv_Bank_Routing_Number", "Inv_Bank_SWIFT",
      "Inv_Bank_Name", "Inv_Invoice_Number", "Inv_Total", "Inv_Subtotal", "Inv_Tax_Amount", "Inv_Due_Date", "Inv_Invoice_Date",
      "Inv_Currency", "Inv_Vendor_VAT_Number", "Inv_Vendor_Tax_ID", "Inv_PO_Number"]) {
      expect(FIELDS.has(k)).toBe(false);
      const history = [1, 2, 3, 4].map((i) => inv({ Inv_Vendor_Name: read("V"), [k]: fixed("A", "B") }, approved(`2026-11-0${i}`, [k])));
      expect(suggestionsFor(inv({ Inv_Vendor_Name: read("V"), [k]: read("A") }), history)).toEqual([]);
    }
  });
});
