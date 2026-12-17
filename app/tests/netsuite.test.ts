import { describe, it, expect } from "vitest";
import * as rules from "../lib/validation.js";

// NetSuite checks: the purchase order an invoice names and the vendor master. Rows are shaped
// as the sandbox's SuiteQL returned them on 2026-12-10 (strings, negative header total).
const v: any = rules;

const poRows = (o: Partial<Record<string, string>> = {}) => [
  { id: "28556", tranid: "115", status: "Purchase Order : Pending Receipt", vendor_id: "6644", vendor: "Lumina Analytics Cloud",
    currency: "USD", foreigntotal: "-2400", line: "0", mainline: "T", amount: "-2400", quantitybilled: "0", ...o },
  { id: "28556", tranid: "115", status: "Purchase Order : Pending Receipt", vendor_id: "6644", vendor: "Lumina Analytics Cloud",
    currency: "USD", foreigntotal: "-2400", line: "1", mainline: "F", item: "Macbook - Standard Issue", memo: "Case 1",
    quantity: "1", rate: "2400", amount: "2400", quantitybilled: "0", ...o },
];
const lumina = [{ id: "6644", entityid: "Lumina Analytics Cloud", companyname: "Lumina Analytics Cloud", isinactive: "F", currency: "USD" }];
const record = (over: Record<string, unknown> = {}) => ({
  summary: { vendor_name: "Lumina Analytics Cloud, Inc.", invoice_number: "LAC-1", document_kind: "invoice", currency: "USD", total: 2400, route: "auto_approve", ...over },
  validation: { errors: [], checks: {} },
  review_state: "auto_approved",
});
const fields = (po: string | null, subtotal: number | null = 2400) => ({
  Inv_PO_Number: po === null ? undefined : { v: po, c: 1 }, Inv_Subtotal: subtotal === null ? undefined : { v: subtotal, c: 1 },
});
const codes = (r: any) => r.validation.errors.map((e: any) => e.code);

describe("netsuiteQueries", () => {
  it("looks the PO up by number, prefixes taken off, quotes escaped", () => {
    const q = v.netsuiteQueries({ vendor_name: "O'Brien Supplies Ltd" }, { Inv_PO_Number: { v: "PO# 115" } });
    expect(q.po_number).toBe("115");
    expect(q.po_sql).toContain("UPPER(t.tranid) = UPPER('115')");
    expect(q.vendor_sql).toContain("LIKE '%SUPPLIES%'");
    const q2 = v.netsuiteQueries({ vendor_name: "Ab" }, { Inv_PO_Number: { v: "X'1" } });
    expect(q2.po_sql).toContain("UPPER('X''1')");
    expect(q2.vendor_sql).toContain("WHERE 1 = 0");
  });

  it("asks for nothing when no PO is printed", () => {
    expect(v.netsuiteQueries({ vendor_name: "Lumina" }, {}).po_sql).toContain("WHERE 1 = 0");
  });
});

describe("applyNetsuiteFindings", () => {
  it("passes an invoice that matches an open PO from a known vendor", () => {
    const r = v.applyNetsuiteFindings(record(), { po_number: "115", po_rows: poRows(), vendor_rows: lumina }, fields("115"));
    expect(codes(r)).toEqual([]);
    expect(r.review_state).toBe("auto_approved");
    expect(r.validation.checks).toMatchObject({ po: "p", erp_vendor: "p" });
    expect(r.validation.netsuite.po).toMatchObject({ number: "115", status: "Pending Receipt", total: 2400, billed: 0, remaining: 2400 });
    expect(r.validation.netsuite.po.lines[0]).toEqual(["Macbook - Standard Issue", "Case 1", 1, 2400, 2400, 0, 1]);
  });

  it("holds an invoice over what is left on the PO", () => {
    const rows = poRows({ quantitybilled: "0.5" });
    const r = v.applyNetsuiteFindings(record(), { po_number: "115", po_rows: rows, vendor_rows: lumina }, fields("115"));
    expect(codes(r)).toEqual(["PO_AMOUNT_EXCEEDED"]);
    expect(r.validation.errors[0].message).toContain("1200 still to bill on PO 115");
    expect(r.review_state).toBe("pending");
  });

  it("compares the net amount, not the total with tax", () => {
    const r = v.applyNetsuiteFindings(record({ total: 2880 }), { po_number: "115", po_rows: poRows(), vendor_rows: lumina }, fields("115", 2400));
    expect(codes(r)).toEqual([]);
  });

  it("holds a PO that is not in NetSuite, is someone else's, closed, or in another currency", () => {
    expect(codes(v.applyNetsuiteFindings(record(), { po_number: "999", po_rows: [], vendor_rows: lumina }, fields("999")))).toEqual(["PO_NOT_FOUND"]);
    const other = poRows({ vendor: "Wingtip", vendor_id: "14", status: "Purchase Order : Closed", currency: "CAD" });
    expect(codes(v.applyNetsuiteFindings(record(), { po_number: "115", po_rows: other, vendor_rows: lumina }, fields("115"))))
      .toEqual(["PO_VENDOR_MISMATCH", "PO_NOT_OPEN", "PO_CURRENCY_MISMATCH"]);
  });

  it("holds a vendor NetSuite does not have, or has inactive", () => {
    expect(codes(v.applyNetsuiteFindings(record(), { po_number: null, po_rows: [], vendor_rows: [] }, fields(null)))).toEqual(["VENDOR_NOT_IN_NETSUITE"]);
    const inactive = [{ ...lumina[0], isinactive: "T" }];
    expect(codes(v.applyNetsuiteFindings(record(), { po_number: null, po_rows: [], vendor_rows: inactive }, fields(null)))).toEqual(["VENDOR_INACTIVE_IN_NETSUITE"]);
  });

  it("does not hold for a missing PO number alone, and records no PO check", () => {
    const r = v.applyNetsuiteFindings(record(), { po_number: null, po_rows: [], vendor_rows: lumina }, fields(null));
    expect(codes(r)).toEqual([]);
    expect(r.validation.checks.po).toBeUndefined();
  });

  it("fails closed when NetSuite could not be asked", () => {
    const r = v.applyNetsuiteFindings(record(), { error: "NetSuite could not be reached" }, fields("115"));
    expect(codes(r)).toEqual(["NETSUITE_UNAVAILABLE"]);
    expect(r.review_state).toBe("pending");
    expect(v.applyNetsuiteFindings(record(), null, fields("115")).review_state).toBe("pending");
  });

  it("keeps an earlier, costlier reason first", () => {
    const rec = { ...record(), review_state: "pending", validation: { errors: [{ code: "DUPLICATE_INVOICE", message: "Already on file" }], review_reason: "Already on file", checks: {} } };
    const r = v.applyNetsuiteFindings(rec, { po_number: "999", po_rows: [], vendor_rows: lumina }, fields("999"));
    expect(r.validation.review_reason).toBe("Already on file");
  });

  it("leaves receipts, credit notes and documents that are not bills alone", () => {
    const r = v.applyNetsuiteFindings(record({ document_kind: "receipt" }), { po_number: null, po_rows: [], vendor_rows: [] }, fields(null));
    expect(codes(r)).toEqual([]);
  });

  it("does nothing when switched off", () => {
    expect(codes(v.applyNetsuiteFindings(record(), { disabled: true }, fields("115")))).toEqual([]);
  });
});

describe("vendor bill on approval", () => {
  const props = (o: Record<string, unknown> = {}) => ({
    "9WE8YL-EPJAO3": "DRIVE1", "WWO2NY-WRVEGO": "inv.pdf", "NGVEEZ-QZYAXK": "approved", "W2WWD3-ZPLB2B": "2026-12-10T20:00:00Z",
    "MYO6LG-5WW64X": JSON.stringify({ invoice_number: "LAC-1", invoice_date: "2026-12-07", due_date: "2027-01-06", document_kind: "invoice", total: 2400, payable: true }),
    "KA4QOA-PX5KWB": JSON.stringify(fields("115", 2400)),
    "OZLW2E-6OGXGW": JSON.stringify({ errors: [], netsuite: v.netsuiteSnapshot({ po_number: "115", po_rows: poRows(), vendor_rows: lumina }, "Lumina Analytics Cloud") }),
    ...o,
  });
  const rowOf = (o: Record<string, unknown> = {}) => v.invoiceRowFor("DRIVE1", [[{ id: "10", properties: props(o) }]]);

  it("finds the newest row for the PDF", () => {
    const older = { id: "11", properties: props({ "W2WWD3-ZPLB2B": "2026-12-01T00:00:00Z", "NGVEEZ-QZYAXK": "pending" }) };
    const r = v.invoiceRowFor("DRIVE1", [[older], { a: { id: "10", properties: props() } }]);
    expect(r.row_id).toBe("10");
    expect(r.review_state).toBe("approved");
    expect(v.invoiceRowFor("OTHER", [[older]])).toBeNull();
  });

  it("bills the whole PO when the invoice is what is left, keyed by the PDF", () => {
    const p = v.netsuiteBillPlan(rowOf());
    expect(p.post).toBe(true);
    expect(p.endpoint).toBe("/services/rest/record/v1/purchaseOrder/28556/!transform/vendorBill");
    expect(p.body).toMatchObject({ externalId: "helix-DRIVE1", tranId: "LAC-1", tranDate: "2026-12-07", dueDate: "2027-01-06" });
    expect(p.body.item).toBeUndefined();
    expect(p.check_sql).toContain("t.externalid = 'helix-DRIVE1'");
  });

  it("bills part of a one-line PO by quantity", () => {
    const p = v.netsuiteBillPlan(rowOf({ "KA4QOA-PX5KWB": JSON.stringify(fields("115", 600)) }));
    expect(p.post).toBe(true);
    expect(p.body.item).toEqual({ items: [{ orderLine: 1, quantity: 0.25 }] });
  });

  it("posts nothing, saying why, when it cannot bill safely", () => {
    expect(v.netsuiteBillPlan(rowOf({ "NGVEEZ-QZYAXK": "awaiting_approval" })).post).toBe(false);
    // Approved by the pipeline (FIN-P) bills the same as approved by a person.
    expect(v.netsuiteBillPlan(rowOf({ "NGVEEZ-QZYAXK": "auto_approved" })).post).toBe(true);
    expect(v.netsuiteBillPlan(rowOf({ "NGVEEZ-QZYAXK": "pending" })).post).toBe(false);
    // A different currency on the PO: no bill, and the reason says so (fail closed).
    const val = JSON.parse(props()["OZLW2E-6OGXGW"] as string);
    val.netsuite.po.currency = "DKK";
    const usd = { ...JSON.parse(props()["MYO6LG-5WW64X"] as string), currency: "USD" };
    const cur = v.netsuiteBillPlan(rowOf({ "OZLW2E-6OGXGW": JSON.stringify(val), "MYO6LG-5WW64X": JSON.stringify(usd) }));
    expect(cur.post).toBe(false);
    expect(cur.reason).toMatch(/is in USD but PO .* is in DKK/);
    // The same currency still bills.
    val.netsuite.po.currency = "usd";
    expect(v.netsuiteBillPlan(rowOf({ "OZLW2E-6OGXGW": JSON.stringify(val), "MYO6LG-5WW64X": JSON.stringify(usd) })).post).toBe(true);
    expect(v.netsuiteBillPlan(rowOf({ "KA4QOA-PX5KWB": JSON.stringify(fields("115", 9000)) })).reason).toMatch(/more than is left/);
    const noPo = v.netsuiteBillPlan(rowOf({ "OZLW2E-6OGXGW": JSON.stringify({ netsuite: { po_number: null, po: null } }) }));
    expect(noPo.post).toBe(false);
    expect(noPo.reason).toMatch(/No purchase order/);
    expect(noPo.check_sql).toContain("helix-DRIVE1");
  });

  it("records the bill found after posting, or NetSuite's reason, and keeps a bill once made", () => {
    const row = rowOf();
    const plan = v.netsuiteBillPlan(row);
    const ok = v.netsuiteBillOutcome(plan, { items: [] }, { items: [{ id: "31357", tranid: "LAC-1", transactionnumber: "VENDBILL17", status: "Bill : Open", foreigntotal: "-2400" }] }, { ok: true }, "T", row);
    expect(ok.bill).toEqual({ id: "31357", number: "VENDBILL17", ref: "LAC-1", status: "Open", total: 2400, at: "T" });
    expect(JSON.parse(ok.validation_json).netsuite.bill.id).toBe("31357");
    expect(ok.message).toBe("NetSuite bill VENDBILL17 (Open)");

    const err = { message: "Bad API request", response: { body: { "o:errorDetails": [{ detail: "You can not initialize vendorbill: invalid reference 28556." }] } } };
    const bad = v.netsuiteBillOutcome(plan, { items: [] }, { items: [] }, { ok: false, error: err }, "T", row);
    expect(bad.bill.error).toMatch(/goods are received/);
    expect(bad.write).toBe(true);

    const billed = { ...row, validation: JSON.parse(ok.validation_json) };
    const later = v.netsuiteBillOutcome(plan, { items: [] }, { items: [] }, { ok: false, error: { message: "timeout" } }, "T2", billed);
    expect(later.write).toBe(false);
    expect(later.bill.id).toBe("31357");
  });
});

describe("NetSuite checks switch (Rules page)", () => {
  const recWith = (mode?: string) => { const r: any = record(); if (mode) r.validation.netsuite_mode = mode; return r; };
  const unknown = { po_number: null, po_rows: [], vendor_rows: [] };
  it("holds by default", () => {
    const r = v.applyNetsuiteFindings(recWith(), unknown, fields(null));
    expect(codes(r)).toContain("VENDOR_NOT_IN_NETSUITE");
    expect(r.review_state).toBe("pending");
  });
  it("warn: shown as a warning, holds nothing", () => {
    const r = v.applyNetsuiteFindings(recWith("warn"), unknown, fields(null));
    expect(codes(r)).not.toContain("VENDOR_NOT_IN_NETSUITE");
    expect(r.validation.warnings.map((w: any) => w.code)).toContain("VENDOR_NOT_IN_NETSUITE");
    expect(r.review_state).toBe("auto_approved");
    expect(r.validation.checks.erp_vendor).toBe("w");
  });
  it("warn: NetSuite being unreachable only warns too", () => {
    const r = v.applyNetsuiteFindings(recWith("warn"), { error: "timeout" }, fields(null));
    expect(codes(r)).toEqual([]);
    expect(r.validation.warnings[0].code).toBe("NETSUITE_UNAVAILABLE");
  });
  it("off: not run at all", () => {
    const r = v.applyNetsuiteFindings(recWith("off"), unknown, fields(null));
    expect(codes(r)).toEqual([]);
    expect(r.validation.checks.erp_vendor).toBeUndefined();
    expect(r.review_state).toBe("auto_approved");
  });
  it("cleanRules accepts hold, warn and off; hold is the default and not stored", () => {
    expect(v.cleanRules({ netsuite: "warn" }).rules).toEqual({ netsuite: "warn" });
    expect(v.cleanRules({ netsuite: "OFF" }).rules).toEqual({ netsuite: "off" });
    expect(v.cleanRules({ netsuite: "hold" }).rules).toBeNull();
    expect(v.cleanRules({ netsuite: "maybe" }).error).toMatch(/hold, warn or off/);
    expect(v.rulesChanges({}, { netsuite: "warn" })).toEqual(["NetSuite checks only warn (were hold)"]);
  });
});

describe("rereadNetsuite (Read it again after a correction)", () => {
  const stored = (errors: any[], after?: any) => JSON.stringify({ errors, warnings: [], checks: { erp_vendor: "f" }, ...(after ? { after_review: after } : {}) });
  const summary = JSON.stringify({ vendor_name: "Lumina Analytics Cloud", document_kind: "invoice", currency: "USD", total: 2400 });
  const nsOk = { po_number: "115", po_rows: poRows(), vendor_rows: lumina };
  const old = { field: "vendor_name", code: "VENDOR_NOT_IN_NETSUITE", message: "Lumnia is not a vendor in NetSuite" };
  const other = { field: "total", code: "TOTAL_MISMATCH", message: "sums" };

  it("drops the old NetSuite hold once the corrected vendor is found", () => {
    const r = v.rereadNetsuite(stored([old, other], { errors: [old, other], warnings: [], checks: {} }), summary, JSON.stringify(fields("115")), nsOk, null);
    const out = JSON.parse(r.validation_json);
    expect(out.after_review.errors.map((e: any) => e.code)).toEqual(["TOTAL_MISMATCH"]);
    expect(out.errors.map((e: any) => e.code)).toEqual(["TOTAL_MISMATCH"]);
    expect(out.after_review.checks.erp_vendor).toBe("p");
    expect(out.netsuite.vendor.id).toBe("6644");
    expect(r.held).toEqual([]);
  });
  it("holds when NetSuite could not be asked (fail closed)", () => {
    const r = v.rereadNetsuite(stored([], { errors: [], warnings: [], checks: {} }), summary, "{}", { error: "timeout" }, null);
    expect(r.held).toEqual(["NETSUITE_UNAVAILABLE"]);
    expect(JSON.parse(r.validation_json).after_review.errors[0].code).toBe("NETSUITE_UNAVAILABLE");
  });
  it("a new finding on a wrong PO holds the invoice", () => {
    const r = v.rereadNetsuite(stored([]), summary, JSON.stringify(fields("999")), { po_number: "999", po_rows: [], vendor_rows: lumina }, null);
    expect(JSON.parse(r.validation_json).errors.map((e: any) => e.code)).toEqual(["PO_NOT_FOUND"]);
  });
  it("follows the Rules page switch: warn moves findings to warnings, off removes them", () => {
    const warn = JSON.parse(v.rereadNetsuite(stored([old]), summary, "{}", { error: "x" }, { netsuite: "warn" }).validation_json);
    expect(warn.errors).toEqual([]);
    expect(warn.warnings[0].code).toBe("NETSUITE_UNAVAILABLE");
    const off = JSON.parse(v.rereadNetsuite(stored([old]), summary, "{}", { error: "x" }, { netsuite: "off" }).validation_json);
    expect(off.errors).toEqual([]);
    expect(off.checks.erp_vendor).toBeUndefined();
  });
  it("returns '' when the stored findings cannot be read", () => {
    expect(v.rereadNetsuite("not json", summary, "{}", nsOk, null).validation_json).toBe("");
  });
});

describe("netsuitePaymentUpdates (FIN-NSPAY)", () => {
  const row = (id: number, drive: string, bill: any) => ({ id: String(id), properties: {
    "9WE8YL-EPJAO3": drive, "W2WWD3-ZPLB2B": "2026-12-10T10:00:00Z", "WWO2NY-WRVEGO": drive + ".pdf", "NGVEEZ-QZYAXK": "approved",
    "MYO6LG-5WW64X": "{}", "KA4QOA-PX5KWB": "{}", "OZLW2E-6OGXGW": JSON.stringify({ errors: [], netsuite: bill ? { bill } : {} }) } });
  const pages = [[row(1, "A", { id: "900", status: "Open" }), row(2, "B", null), row(3, "C", { id: "901", status: "Paid In Full", paid: true, paid_at: "x" })]];
  it("marks a bill paid once, and leaves unchanged bills alone", () => {
    const r = v.netsuitePaymentUpdates(pages, [{ id: "900", status: "Bill : Paid In Full" }, { id: "901", status: "Bill : Paid In Full" }], "2026-12-11T00:00:00Z");
    expect(r.updates.map((u: any) => u.row_id)).toEqual(["1"]);
    const bill = JSON.parse(r.updates[0].validation_json).netsuite.bill;
    expect(bill).toMatchObject({ id: "900", status: "Paid In Full", paid: true, paid_at: "2026-12-11T00:00:00Z" });
  });
  it("marks a bill NetSuite no longer has as missing, once", () => {
    const r = v.netsuitePaymentUpdates(pages, [{ id: "901", status: "Bill : Paid In Full" }]);
    expect(r.updates.map((u: any) => u.status)).toEqual(["not found in NetSuite"]);
  });
  it("changes nothing when NetSuite did not answer", () => {
    expect(v.netsuitePaymentUpdates(pages, undefined)).toMatchObject({ ok: false, updates: [] });
  });
});

describe("retentionPlan (FIN-RETAIN, 7 years then archive)", () => {
  const r = (id: number, drive: string, at: string, state: string) => ({ id: String(id), properties: {
    "9WE8YL-EPJAO3": drive, "W2WWD3-ZPLB2B": at, "NGVEEZ-QZYAXK": state, "WWO2NY-WRVEGO": drive + ".pdf", "MYO6LG-5WW64X": "{}" } });
  const now = "2033-06-01T00:00:00Z";
  it("archives every row of a settled invoice whose newest row is over 7 years old", () => {
    const p = v.retentionPlan([[r(1, "A", "2026-01-01T00:00:00Z", "pending"), r(2, "A", "2026-02-01T00:00:00Z", "approved"), r(3, "B", "2027-01-01T00:00:00Z", "approved")]], now);
    expect(p.archive.map((a: any) => a.row_id)).toEqual(["1", "2"]);
    expect(p.archive[0].path).toBe("Invoice Archive/2026/A-row1.json");
    expect(JSON.parse(p.archive[1].content)).toMatchObject({ row_id: "2", drive_item_id: "A", review_state: "approved" });
  });
  it("never archives an open invoice, however old, and keeps a recently re-read one", () => {
    const p = v.retentionPlan([[r(1, "A", "2020-01-01T00:00:00Z", "pending"), r(2, "C", "2020-01-01T00:00:00Z", "approved"), r(3, "C", "2030-01-01T00:00:00Z", "approved")]], now);
    expect(p.archive).toEqual([]);
    expect(p.held_open).toBe(1);
  });
  it("takes at most the limit, oldest first", () => {
    const rows = [r(5, "E", "2021-01-01T00:00:00Z", "filed"), r(4, "D", "2020-01-01T00:00:00Z", "filed")];
    const p = v.retentionPlan([rows], now, 7, 1);
    expect(p.archive.map((a: any) => a.row_id)).toEqual(["4"]);
    expect(p.due).toBe(2);
  });
});

describe("archivePlan (FIN-RETAIN daily: archive after 90 days, delete archived rows after 7 years)", () => {
  const fields = JSON.stringify({
    Inv_Vendor_Name: { v: "Acme", c: 0.99, bb: { page: 1, left: 0.1, top: 0.1, width: 0.2, height: 0.05 }, by: "human", was: "Acme Inc" },
    Inv_Total: { v: 120, c: 0.97, bb: { page: 1, left: 0.5, top: 0.8, width: 0.1, height: 0.03 } },
    line_items: [{ description: "Widgets", quantity: 2, unit_price: 60, amount: 120, bb: { page: 1 } }],
  });
  const r = (id: number, drive: string, at: string, state: string, extra: Record<string, string> = {}) => ({ id: String(id), properties: {
    "9WE8YL-EPJAO3": drive, "W2WWD3-ZPLB2B": at, "NGVEEZ-QZYAXK": state, "WWO2NY-WRVEGO": drive + ".pdf", "MYO6LG-5WW64X": "{\"total\":120}",
    "KA4QOA-PX5KWB": fields, "OZLW2E-6OGXGW": JSON.stringify({ errors: [{ code: "X", field: "f", message: "long text" }], decisions: [{ by: "u" }] }), ...extra } });
  const now = "2027-06-01T00:00:00Z";

  it("archives a settled invoice 90 days after its newest row, and cuts the row down", () => {
    const p = v.archivePlan([[r(1, "A", "2027-01-01T00:00:00Z", "approved"), r(2, "B", "2027-05-01T00:00:00Z", "approved")]], now);
    expect(p.archive.map((a: any) => a.row_id)).toEqual(["1"]);
    const a = p.archive[0];
    expect(a.path).toBe("Invoice Archive/2027/A-row1.json");
    expect(JSON.parse(a.content)).toMatchObject({ row_id: "1", fields_json: fields });
    const f = JSON.parse(a.fields_json);
    expect(f._archived).toBe(a.path);
    expect(f.Inv_Vendor_Name).toEqual({ v: "Acme", by: "human", was: "Acme Inc" });
    expect(f.Inv_Total).toEqual({ v: 120 });
    expect(f.line_items).toEqual([{ description: "Widgets", quantity: 2, unit_price: 60, amount: 120 }]);
    const val = JSON.parse(a.validation_json);
    expect(val).toEqual({ _archived: a.path, decisions: [{ by: "u" }], errors: [{ code: "X", field: "f" }] });
    expect(a.fields_json.length).toBeLessThan(fields.length);
  });

  it("keeps what the checks against invoices on file and the learning read", () => {
    const a = v.archivePlan([[r(1, "A", "2027-01-01T00:00:00Z", "approved")]], now).archive[0];
    const before = v.listedRow(r(1, "A", "2027-01-01T00:00:00Z", "approved"));
    const after = v.listedRow(r(1, "A", "2027-01-01T00:00:00Z", "approved", { "KA4QOA-PX5KWB": a.fields_json, "OZLW2E-6OGXGW": a.validation_json }));
    expect(after.summary_json).toBe(before.summary_json);
    expect(after.party).toEqual(before.party);
    expect(after.review_state).toBe("approved");
  });

  it("never archives an open invoice or one with an open rejection, and does not archive twice", () => {
    const rej = JSON.stringify({ rejection: { status: "open" } });
    const p = v.archivePlan([[r(1, "A", "2026-01-01T00:00:00Z", "pending"), r(2, "B", "2026-01-01T00:00:00Z", "rejected", { "OZLW2E-6OGXGW": rej }),
      r(3, "C", "2026-01-01T00:00:00Z", "approved", { "KA4QOA-PX5KWB": "{\"_archived\":\"x\"}" })]], now);
    expect(p.archive).toEqual([]);
    expect(p.held_open).toBe(2);
    expect(p.expire).toEqual([]);
  });

  it("deletes archived rows only after seven years", () => {
    const archived = { "KA4QOA-PX5KWB": "{\"_archived\":\"Invoice Archive/2019/C-row3.json\"}" };
    const p = v.archivePlan([[r(3, "C", "2019-01-01T00:00:00Z", "approved", archived), r(4, "D", "2019-01-01T00:00:00Z", "approved")]], now);
    expect(p.expire).toEqual(["3"]);
    expect(p.archive.map((a: any) => a.row_id)).toEqual(["4"]);
  });

  it("takes the limit oldest first and says there is more", () => {
    const p = v.archivePlan([[r(5, "E", "2026-02-01T00:00:00Z", "filed"), r(4, "D", "2026-01-01T00:00:00Z", "filed")]], now, { limit: 1 });
    expect(p.archive.map((a: any) => a.row_id)).toEqual(["4"]);
    expect(p.more).toBe(true);
  });

  it("only lets the app read archive files", () => {
    expect(v.isArchivePath("Invoice Archive/2027/A_b-1-row12.json")).toBe(true);
    for (const bad of ["Invoice Archive/../x.json", "New Invoices/a.pdf", "Invoice Archive/2027/a.json", "Invoice Archive/2027/a-row1.json?x"]) expect(v.isArchivePath(bad)).toBe(false);
  });
});

describe("FIN-REJECT: drafting a rejected invoice's follow-up", () => {
  const row = (rej: any, state = "rejected") => ({ row_id: "1", drive_item_id: "d", file_name: "inv.pdf", review_state: state,
    summary: { vendor_name: "Acme Ltd", invoice_number: "A-1", total: 120, currency: "GBP", bank_ref: "acct:12345678" },
    fields: { Inv_PO_Number: { v: "PO7" }, Inv_Bank_Account_Number: { v: "12345678" } }, validation: { rejection: rej } });
  const open = (code: string) => ({ id: "rej-1", code, status: "open", note: "Total is 10 more than the lines" });
  it("briefs the model with the task, the note and the invoice, never the bank details", () => {
    const b = v.rejectionBrief(row(open("math")));
    expect(b).toMatchObject({ draft: true, internal: false, to_hint: "Acme Ltd (accounts receivable)" });
    expect(b.brief).toContain("Total is 10 more than the lines");
    expect(b.brief).toContain("PO number: PO7");
    expect(b.brief).not.toContain("12345678");
  });
  it("bank details: an internal call-back task only", () => {
    const b = v.rejectionBrief(row(open("bank_details")));
    expect(b.internal).toBe(true);
    expect(b.brief).toMatch(/INTERNAL ONLY.*never one printed on this invoice/);
    expect(b.to_hint).toMatch(/AP manager/);
  });
  it("nothing to draft: no agent task, not rejected, or already resolved", () => {
    expect(v.rejectionBrief(row(open("read_wrong")))).toMatchObject({ draft: false, message: "Nothing to draft for this reason." });
    expect(v.rejectionBrief(row(open("math"), "pending")).draft).toBe(false);
    expect(v.rejectionBrief(row({ ...open("math"), status: "resolved" })).message).toMatch(/already resolved/);
  });
  it("takes the model's JSON apart, or says it was unusable", () => {
    const b = { draft: true, to_hint: "Acme" };
    expect(v.rejectionDraftCheck({ response: 'Here: {"subject":"Invoice A-1","body":"Hello, please send a corrected invoice."}' }, b))
      .toMatchObject({ ok: true, subject: "Invoice A-1", to_hint: "Acme" });
    expect(v.rejectionDraftCheck({ response: "sorry" }, b)).toMatchObject({ ok: false, message: "The model did not return a usable draft." });
  });
});

describe("FIN-NSIN: invoices from NetSuite tickets", () => {
  const C = v.NETSUITE_INTAKE_COLUMNS;
  it("asks only for PDFs in the watched folders, and refuses a folder that is not a number", () => {
    const sql = v.netsuiteIntakeSql(["-10", "481", "1; DROP"]);
    expect(sql).toMatch(/f\.filetype = 'PDF' AND f\.folder IN \(-10, 481\)/);
    expect(v.netsuiteIntakeSql([])).toMatch(/IN \(-10\)/);
    expect(v.netsuiteIntakeSql(["x"])).toMatch(/IN \(-10\)/);
  });
  it("names the SharePoint file after the NetSuite file, safely", () => {
    expect(v.netsuiteIntakeName("1911", "sample_invoice.pdf")).toBe("NS 1911 - sample_invoice.pdf");
    expect(v.netsuiteIntakeName("7", 'a/b:c*"d')).toBe("NS 7 - b c d.pdf");
    expect(v.netsuiteIntakeName("7", "x".repeat(300)).length).toBeLessThanOrEqual(120);
  });
  it("takes each file once, oldest first, at most the limit, and skips an oversized one", () => {
    const rows = [{ file_id: "12", file_name: "b.pdf", file_size: "10" }, { file_id: "11", file_name: "a.pdf", file_size: "10", case_ref: "Case 42", message_id: "9" },
      { file_id: "13", file_name: "big.pdf", file_size: String(30 * 1048576) }, { file_id: "10", file_name: "old.pdf" }, { file_id: "14", file_name: "c.pdf" }];
    const taken = [{ "1": { id: "1", properties: { [C.file_id]: "10" } } }];
    const plan = v.netsuiteIntakePlan(rows, taken, { limit: 2 });
    expect(plan.take.map((t: any) => t.file_id)).toEqual(["11", "12"]);
    expect(plan.take[0]).toMatchObject({ case_ref: "Case 42", message_id: "9", name: "NS 11 - a.pdf" });
    expect(plan.skipped).toEqual([{ file_id: "13", file_name: "big.pdf", reason: "Over 20 MB" }]);
    expect(plan.waiting).toBe(1);
  });
  it("writes one netsuite_intake row per file", () => {
    const props = v.netsuiteIntakeRow({ file_id: "11", file_name: "a.pdf", case_ref: "Case 42", message_id: "9" }, "taken", "DRIVE1", "", "2026-12-10T00:00:00Z");
    const by = Object.fromEntries(props.map((p: any) => [p.key, p.value]));
    expect(by[C.file_id]).toBe("11");
    expect(by[C.drive_item_id]).toBe("DRIVE1");
    expect(by[C.outcome]).toBe("taken");
    expect(props).toHaveLength(8);
  });
});

describe("NetSuite file content (FIN-NSIN, RESTlet or SOAP)", () => {
  const pdf = "JVBERi0xLjQK" + "A".repeat(20);
  it("takes the RESTlet's PDF when its major version matches", () => {
    const r = v.netsuiteFileContent({ ok: true, version: "1.2.0", content_base64: pdf }, null);
    expect(r).toMatchObject({ ok: true, via: "restlet", content: pdf });
  });
  it("refuses a RESTlet of another major version, and says which to deploy", () => {
    const r = v.netsuiteFileContent({ ok: true, version: "2.0.0", content_base64: pdf }, null);
    expect(r.ok).toBe(false);
    expect(r.why).toMatch(/version 2\.0\.0.*needs 1\.x/);
    expect(v.netsuiteFileContent({ ok: true, content_base64: pdf }, null).ok).toBe(false);
  });
  it("passes on the RESTlet's own refusal", () => {
    expect(v.netsuiteFileContent({ ok: false, error: "File 7 is not in an invoice folder." }, null).why).toMatch(/not in an invoice folder/);
    expect(v.netsuiteFileContent("<html>", null).why).toMatch(/JSON/);
  });
  it("falls back to the SOAP record, and only a PDF counts", () => {
    expect(v.netsuiteFileContent(null, { content: pdf.slice(0, 10) + "\n" + pdf.slice(10) })).toMatchObject({ ok: true, via: "soap", content: pdf });
    expect(v.netsuiteFileContent(null, { content: "UEsDBA==" }).why).toMatch(/not a PDF/);
    expect(v.netsuiteFileContent(null, null).why).toMatch(/no file content/);
  });
  it("the RESTlet in the repo is the version this build expects", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../netsuite/invoice-restlet/src/FileCabinet/SuiteScripts/TrayInvoiceProcessing/invoice_restlet.js", import.meta.url), "utf8");
    expect(src).toContain(`const VERSION = '${v.NETSUITE_RESTLET_VERSION}';`);
    expect(src.match(/version: VERSION/g)?.length).toBe(3); // GET, get_file, attach_to_bill
  });
});

describe("Putting the invoice PDF on its bill (FIN-NSB: RESTlet, or SOAP without one)", () => {
  const soap = { pdf_folder_id: "644" };
  it("plans an attach only when a bill exists, the invoice's file is known, and a route is set up", () => {
    const p = v.netsuiteAttachPlan({ id: "4412" }, "01VOMRFFNHRIKJGYNIMJCJX747OJUPUQU6", "Acme INV-77.pdf", soap);
    expect(p).toEqual({ ok: true, via: "soap", bill_id: "4412", drive_item_id: "01VOMRFFNHRIKJGYNIMJCJX747OJUPUQU6", file_name: "Acme INV-77 (47OJUPUQU6).pdf", folder_id: "644" });
    expect(v.netsuiteAttachPlan({ error: "x" }, "01ABC", "a.pdf", soap).ok).toBe(false);
    expect(v.netsuiteAttachPlan({ id: "1" }, "", "a.pdf", soap).ok).toBe(false);
  });
  it("prefers the RESTlet when it is set up, and does nothing with neither", () => {
    expect(v.netsuiteAttachPlan({ id: "1" }, "01X", "a.pdf", { restlet_url: "https://x/restlet", pdf_folder_id: "644" }).via).toBe("restlet");
    const none = v.netsuiteAttachPlan({ id: "1" }, "01X", "a.pdf", { restlet_url: "", pdf_folder_id: "" });
    expect(none).toMatchObject({ ok: false, via: "" });
    expect(v.netsuiteAttachPlan({ id: "1" }, "01X", "a.pdf", { pdf_folder_id: "Invoice PDFs" }).ok).toBe(false);
    expect(v.netsuiteAttachPlan({ id: "1" }, "01X", "a.pdf").ok).toBe(false);
  });
  it("names the file safely, and within NetSuite's length", () => {
    const p = v.netsuiteAttachPlan({ id: "1" }, "01X", 'a/b\\c:"d"*?.PDF');
    expect(p.file_name).toBe("c d (01X).pdf");
    expect(v.netsuiteAttachPlan({ id: "1" }, "01X", "x".repeat(400) + ".pdf").file_name.length).toBeLessThanOrEqual(174);
    expect(v.netsuiteAttachPlan({ id: "1" }, "01X", "").file_name).toBe("invoice (01X).pdf");
  });
  const ev = { drive_item_id: "01X", file_name: "a.pdf", by: "u1", role: "user" };
  const at = { bill_id: "4412", drive_item_id: "01X", file_name: "a (01X).pdf" };
  it("records attached, with the bill and file", () => {
    const e = v.netsuiteAttachEvent({ ok: true, version: "1.0.0", file_id: "903" }, ev, at, "2026-12-11T00:00:00Z");
    expect(e).toMatchObject({ action: "netsuite_attach", outcome: "attached", by: "u1", role: "user", drive_item_id: "01X" });
    expect(e.detail).toMatch(/bill 4412 .*file 903/);
  });
  it("records failed for a refusal, an error, or another RESTlet version", () => {
    expect(v.netsuiteAttachEvent({ ok: false, error: "No folder is set" }, ev, at).detail).toMatch(/No folder is set/);
    expect(v.netsuiteAttachEvent({ ok: true, version: "2.0.0", file_id: "1" }, ev, at).outcome).toBe("failed");
    expect(v.netsuiteAttachEvent(null, ev, at).detail).toMatch(/did not reply/);
    expect(v.netsuiteAttachEvent({ response: { body: { title: "Forbidden" } } }, ev, at).detail).toMatch(/Forbidden/);
  });
  it("records the SOAP route: linked, or which half failed", () => {
    const file = { isSuccess: "true", record: { internalId: "2936", recordType: "file" } };
    const update = { isSuccess: "true", record: { internalId: "4412", recordType: "vendorBill" } };
    const e = v.netsuiteAttachEvent({ via: "soap", file, update }, ev, at);
    expect(e.outcome).toBe("attached");
    expect(e.detail).toMatch(/bill 4412 .*file 2936, Invoice PDF field/);
    const noFile = v.netsuiteAttachEvent({ via: "soap", error: { message: "A file with the same name already exists" } }, ev, at);
    expect(noFile.outcome).toBe("failed");
    expect(noFile.detail).toMatch(/File Cabinet: A file with the same name/);
    const noField = v.netsuiteAttachEvent({ via: "soap", file, error: { message: "Invalid custbody_fin_invoice_pdf" } }, ev, at);
    expect(noField).toMatchObject({ outcome: "failed" });
    expect(noField.detail).toMatch(/file 2936\) but .*Invalid custbody/);
    expect(v.netsuiteAttachEvent({ via: "soap", file: { message: "soapenv:Server.userException" } }, ev, at).outcome).toBe("failed");
    const refused = { response: { body: { writeResponse: { status: { attributes: { isSuccess: "false" },
      statusDetail: [{ code: "INVALID_KEY_OR_REF", message: "Invalid folder reference key 999." }] } } } }, message: "isSuccess false" };
    expect(v.netsuiteAttachEvent({ via: "soap", file: refused }, ev, at).detail).toMatch(/Invalid folder reference key 999/);
  });
});
