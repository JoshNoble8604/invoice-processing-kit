import { describe, it, expect, vi } from "vitest";
vi.mock("pdfjs-dist", () => ({ GlobalWorkerOptions: {}, getDocument: () => ({ promise: new Promise(() => {}) }) }));
import { renderToString } from "react-dom/server";
import Detail from "../app/Detail";

describe("detail view", () => {
  it("offers Correct beside a field read below the floor", () => {
    const inv: any = { row_id: "1", drive_item_id: "d", file_name: "n.pdf", review_state: "pending", processed_at: null, ledger: null,
      summary: { vendor_name: "Contoso", currency: "USD", total: 10 },
      fields: { Inv_Invoice_Number: { v: "in_114", c: 0.64 }, Inv_Vendor_Name: { v: "Contoso", c: 1 } },
      validation: { errors: [], warnings: [], low_confidence_fields: [{ field: "invoice_number", confidence: 0.64, required: true }] } };
    const html = renderToString(<Detail invoice={inv} onBack={() => {}} onDecided={async () => {}} />);
    expect(html).toContain("✓ Correct");
  });

  it("offers Correct beside a red value the page check could not find", () => {
    const inv: any = { row_id: "1", drive_item_id: "d", file_name: "n.pdf", review_state: "pending", processed_at: null, ledger: null,
      summary: { vendor_name: "Acme", currency: "USD", total: 10 },
      fields: { Inv_PO_Number: { v: "PO-9", c: null }, Inv_Vendor_Name: { v: "Acme", c: 1 } },
      validation: { errors: [{ field: "po_number", code: "NOT_ON_PAGE" }], warnings: [] } };
    expect(renderToString(<Detail invoice={inv} onBack={() => {}} onDecided={async () => {}} />)).toContain("✓ Correct");
  });

  it("lets a pending invoice's line items be edited, and shows what they add up to", () => {
    const inv: any = { row_id: "1", drive_item_id: "d", file_name: "n.pdf", review_state: "pending", processed_at: null, ledger: null,
      summary: { vendor_name: "Contoso", currency: "USD", total: 2400 },
      fields: { Inv_Subtotal: { v: 2400, c: 1 }, line_items: [{ description: "Plan", quantity: 1, unit_price: 20, amount: 20 }] },
      validation: { errors: [{ field: "subtotal", code: "DOES_NOT_ADD_UP" }], warnings: [] } };
    const html = renderToString(<Detail invoice={inv} onBack={() => {}} onDecided={async () => {}} />);
    expect(html).toContain('aria-label="Line 1 amount"');
    expect(html).toContain("+ Add a line");
    expect(html).toMatch(/Lines add up to .*20\.00.*subtotal .*2,400\.00/);
  });

  it("shows settled line items as text", () => {
    const inv: any = { row_id: "1", drive_item_id: "d", file_name: "n.pdf", review_state: "approved", processed_at: null, ledger: null,
      summary: { vendor_name: "Contoso", currency: "USD" },
      fields: { line_items: [{ description: "Plan", quantity: 1, unit_price: 20, amount: 20 }], Inv_Line_Items_Review: { by: "human" } },
      validation: { errors: [{ field: "subtotal", code: "DOES_NOT_ADD_UP" }], warnings: [] } };
    const html = renderToString(<Detail invoice={inv} onBack={() => {}} onDecided={async () => {}} />);
    expect(html).not.toContain('aria-label="Line 1 amount"');
    expect(html).toContain("corrected");
    expect(html).not.toContain("don&#x27;t add up");
  });

  it("shows addresses part by part, and each date as read beside the date as printed", () => {
    const inv: any = { row_id: "1", drive_item_id: "d", file_name: "g.pdf", review_state: "pending", processed_at: null, ledger: null,
      summary: { vendor_name: "Fabrikam", currency: "USD", invoice_date: "2021-12-31", date_order: "assumed month/day" },
      fields: { Inv_Invoice_Date: { v: "12/31/2021", c: 1, iso: "2021-12-31" },
        Inv_Vendor_Address_Postal_Code: { v: "33913", c: 1 }, Inv_Vendor_Address_City: { v: "Springfield", c: 1 } },
      validation: { errors: [], warnings: [] } };
    const html = renderToString(<Detail invoice={inv} onBack={() => {}} onDecided={async () => {}} />);
    expect(html).toContain("Vendor address");
    expect(html).toContain(">Postal code<");
    const text = html.replace(/<!-- -->/g, "");
    expect(text).toContain("Printed “12/31/2021”, read as 31 Dec 2021");
    expect(html).toMatch(/type="date"[^>]*value="2021-12-31"/);
    expect(html).toContain("day and month order assumed");
  });

  it("picks the currency from a list, keeping the printed symbol as the first choice", () => {
    const inv: any = { row_id: "1", drive_item_id: "d", file_name: "g.pdf", review_state: "pending", processed_at: null, ledger: null,
      summary: { vendor_name: "Fabrikam", currency: "USD" }, fields: { Inv_Currency: { v: "$", c: 1 } },
      validation: { errors: [], warnings: [] } };
    const html = renderToString(<Detail invoice={inv} onBack={() => {}} onDecided={async () => {}} />);
    expect(html).toMatch(/<select[^>]*>.*\$ \(as printed\).*>USD<.*>GBP</);
  });
});
