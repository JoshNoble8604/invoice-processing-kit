import { describe, it, expect } from "vitest";
import { vendorHistory, vendorsMatching } from "../lib/desk";
import type { Invoice } from "../lib/review";

// "Does this invoice look normal against the vendor's last 12 months?"

let n = 0;
const inv = (date: string, total: number, over: { currency?: string; bank?: string | null; lines?: string[]; state?: string; vendor?: string; errors?: any[] } = {}): Invoice => {
  n++;
  return {
    row_id: String(n), drive_item_id: `d${n}`, file_name: `f${n}.pdf`, review_state: over.state ?? "auto_approved", processed_at: null, ledger: null,
    summary: { vendor_name: over.vendor ?? "Brightwater Supplies Ltd", invoice_number: `BW-${n}`, invoice_date: date, currency: over.currency ?? "GBP",
      total, bank_ref: over.bank === undefined ? "acct:12345678|sort:608371" : over.bank, document_kind: "invoice" },
    fields: { line_items: (over.lines ?? ["Monthly cleaning contract"]).map((d) => ({ description: d, amount: total })) },
    validation: { errors: over.errors ?? [] },
  };
};
const NOW = Date.parse("2026-11-10T00:00:00Z");
const monthly = () => ["2026-06-05", "2026-07-05", "2026-08-05", "2026-09-05", "2026-10-05"].map((d) => inv(d, 1200));

describe("a vendor's history", () => {
  it("sums each currency on its own and finds the usual gap between invoices", () => {
    const h = vendorHistory([...monthly(), inv("2026-10-20", 90, { currency: "USD" })], "Brightwater Supplies Ltd", { now: NOW });
    expect(h.amounts_by_currency).toEqual([
      { currency: "GBP", count: 5, total: 6000, median: 1200, min: 1200, max: 1200 },
      { currency: "USD", count: 1, total: 90, median: 90, min: 90, max: 90 },
    ]);
    expect(h.typical_days_between_invoices).toBeGreaterThanOrEqual(30);
  });

  it("leaves out invoices older than the window, and says they are there", () => {
    const h = vendorHistory([inv("2024-01-01", 99999), ...monthly()], "Brightwater Supplies Ltd", { now: NOW });
    expect(h.bills_in_window).toBe(5);
    expect(h.invoices_on_file).toBe(6);
    expect(h).toMatchObject({ older_than_window: 1, newest_older_invoice_date: "2024-01-01" });
    const target = inv("2026-11-01", 100);
    const c = vendorHistory([inv("2021-03-01", 100), target], "Brightwater Supplies Ltd", { now: NOW, invoice: target }).comparison!;
    expect(c.unusual[0]).toBe("No other invoices from this vendor in the last 12 months to compare with; 1 older one is on file, so a longer window would give a comparison.");
  });

  it("never gives the model a whole account number", () => {
    const h = vendorHistory(monthly(), "Brightwater Supplies Ltd", { now: NOW });
    expect(JSON.stringify(h.bank_details_used)).not.toContain("12345678");
    expect(h.bank_details_used[0].last4).toBe("acct …5678, sort …8371");
  });

  it("finds nothing unusual in a normal month", () => {
    const h = vendorHistory([...monthly(), inv("2026-11-05", 1200)].reverse(), "Brightwater Supplies Ltd",
      { now: NOW, invoice: undefined });
    const target = inv("2026-11-05", 1200);
    const c = vendorHistory([...monthly(), target], "Brightwater Supplies Ltd", { now: NOW, invoice: target }).comparison!;
    expect(c.unusual).toEqual([]);
    expect(c.amount_vs_usual).toMatchObject({ median: 1200, ratio_to_median: 1 });
    expect(h.comparison).toBeNull();
  });

  it("says what is unusual: the amount, new bank details, an early arrival and new line items", () => {
    const target = inv("2026-10-09", 4800, { bank: "acct:99990000|sort:608371", lines: ["Monthly cleaning contract", "Emergency call-out"] });
    const c = vendorHistory([...monthly(), target], "Brightwater Supplies Ltd", { now: NOW, invoice: target }).comparison!;
    expect(c.unusual).toEqual(expect.arrayContaining([
      "Higher than any earlier invoice in GBP (previous highest 1200).",
      "4× the usual amount (median 1200).",
      "Bank details not seen on any earlier invoice from this vendor.",
      "Arrived 4 days after the previous invoice; usually about 31.",
      "1 line item not billed before: Emergency call-out.",
    ]));
    expect(c.bank_details).toEqual({ last4: "acct …0000, sort …8371", seen_before: false, on_approved_invoices: 0 });
  });

  it("says when there is too little history to judge, and that findings outrank history", () => {
    const target = inv("2026-11-05", 1200, { errors: [{ code: "DUPLICATE_INVOICE", message: "x" }] });
    const c = vendorHistory([monthly()[0], target], "Brightwater Supplies Ltd", { now: NOW, invoice: target }).comparison!;
    expect(c.unusual[0]).toMatch(/Only 1 other invoice/);
    expect(c.caution).toMatch(/findings/);
  });

  it("does not compare against rejected invoices or the invoice itself", () => {
    const target = inv("2026-11-05", 1200);
    const h = vendorHistory([...monthly(), inv("2026-10-25", 50000, { state: "rejected" }), target], "Brightwater Supplies Ltd", { now: NOW, invoice: target });
    expect(h.amounts_by_currency[0].max).toBe(1200);
    expect(h.bills_in_window).toBe(5);
  });

  it("matches vendor names loosely and lists them when several fit", () => {
    const all = [...monthly(), inv("2026-10-01", 10, { vendor: "Brightwater Logistics" })];
    expect(vendorsMatching(all, "brightwater").sort()).toEqual(["Brightwater Logistics", "Brightwater Supplies Ltd"]);
    expect(vendorsMatching(all, "BRIGHTWATER supplies")).toEqual(["Brightwater Supplies Ltd"]);
  });
});
