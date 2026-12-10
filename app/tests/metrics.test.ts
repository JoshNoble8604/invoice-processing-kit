import { describe, it, expect } from "vitest";
import { inWindow, metrics, weekOf } from "../lib/metrics";

const inv = (p: any): any => ({ row_id: "1", drive_item_id: p.id ?? "d", file_name: "f.pdf", summary: { vendor_name: p.vendor ?? "Acme" },
  fields: p.fields ?? {}, validation: { errors: p.errors ?? [], decisions: p.decisions ?? [] }, review_state: p.state ?? "auto_approved",
  processed_at: p.at ?? "2026-10-14T10:00:00Z", ledger: null });

describe("pipeline metrics", () => {
  const auto = inv({ id: "a", fields: { Inv_Total: { v: 10, c: 0.99 } } });
  const held = inv({ id: "b", state: "pending", errors: [{ code: "OVER_APPROVAL_LIMIT" }] });
  const reviewedInv = inv({ id: "c", state: "approved", vendor: "Wingtip", at: "2026-10-20T08:00:00Z",
    errors: [{ code: "DOES_NOT_ADD_UP" }],
    decisions: [{ decision: "approve", by: "u", at: "2026-10-20T10:00:00Z" }],
    fields: { Inv_Total: { v: "50", c: 1, by: "human", was: 5, wc: 0.6 }, Inv_Vendor_Name: { v: "Wingtip", c: 1, ok: "human", oc: 0.7 },
      Inv_Invoice_Number: { v: "1", c: 0.95 }, Inv_Line_Items_Review: { by: "human" }, line_items: [] } });
  const m = metrics([auto, held, reviewedInv]);

  it("counts straight-through and holds over every document", () => {
    expect(m).toMatchObject({ docs: 3, straight: 1, held: 2, waiting: 1, reviewed: 1 });
    expect(m.stp).toBeCloseTo(1 / 3);
    expect(m.reasons).toEqual([{ code: "OVER_APPROVAL_LIMIT", count: 1 }, { code: "DOES_NOT_ADD_UP", count: 1 }]);
  });

  it("measures corrections only on invoices a person reviewed", () => {
    expect(m).toMatchObject({ fieldsReviewed: 3, corrected: 1, confirmed: 1, docsCorrected: 1, linesCorrected: 1 });
    expect(m.accuracy).toBeCloseTo(2 / 3);
    expect(m.fields[0]).toMatchObject({ field: "Inv_Total", corrected: 1, read: 1, rate: 1 });
    expect(m.medianHoursToDecision).toBe(2);
  });

  it("compares corrections with the confidence each field was read at", () => {
    expect(m.calibration).toEqual({ high: { read: 1, corrected: 0 }, low: { read: 2, corrected: 1 } });
    // A person's value is not a read: its confidence of 1 never counts toward read confidence.
    expect(m.meanConfidence).toBeCloseTo((0.99 + 0.7 + 0.95) / 3);
  });

  it("groups by the Monday of the week read, and by vendor", () => {
    expect(weekOf("2026-10-14T10:00:00Z")).toBe("2026-10-12");
    expect(m.weeks.map((w) => [w.week, w.docs, w.reviewed])).toEqual([["2026-10-12", 2, 0], ["2026-10-19", 1, 1]]);
    expect(m.vendors[0]).toMatchObject({ vendor: "Acme", docs: 2, straight: 1 });
  });

  it("limits to a period", () => {
    expect(inWindow([auto, reviewedInv], "30", Date.parse("2026-11-15T00:00:00Z")).map((i) => i.drive_item_id)).toEqual(["c"]);
  });
});

describe("learned fixes in the metrics", () => {
  it("counts the fixes the pipeline applied, by week, and the ones people then changed", () => {
    const applied = inv({ id: "l1", fields: { Inv_Bill_To: { v: "New", c: 1, learned: { was: "Old", times: 3 } },
      line_items_learned: [{ rule: "drop", rows: 1, times: 3 }] } });
    const undone = inv({ id: "l2", state: "approved", at: "2026-10-20T08:00:00Z", decisions: [{ decision: "approve", by: "u", at: "2026-10-20T09:00:00Z" }],
      fields: { Inv_Bill_To: { v: "Old", c: 1, by: "human", was: "New", learned: { was: "Old", times: 3 } } } });
    const m = metrics([applied, undone, inv({ id: "plain" })]);
    expect(m).toMatchObject({ learned: 3, learnedInvoices: 2, learnedUndone: 1 });
    expect(m.weeks.map((w) => [w.week, w.learned])).toEqual([["2026-10-12", 2], ["2026-10-19", 1]]);
  });
});
