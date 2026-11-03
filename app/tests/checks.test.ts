import { describe, expect, it } from "vitest";
import { latestChecks, readRight, scoreChecks } from "../lib/checks";

const row = (d: string, at: string, labels: unknown, lines = "") => ({ properties: {
  "OK3JJ6-4B6WAQ": d, "KALEVV-RAA2Y3": "a.pdf", "MNPP84-84E649": JSON.stringify(labels), "PXRQBE-REDZRY": lines,
  "Y8GPZL-VKO5VL": "u", "NGNGBB-E3JGR8": at } });

describe("checks of reads", () => {
  it("keeps the newest check per invoice and skips unreadable rows", () => {
    const m = latestChecks([row("d", "2026-10-22T10:00:00Z", { Inv_Total: 1 }), row("d", "2026-10-22T11:00:00Z", { Inv_Total: "5" }),
      { properties: { "OK3JJ6-4B6WAQ": "e", "MNPP84-84E649": "not json" } }]);
    expect(m.size).toBe(1);
    expect(m.get("d")!.labels).toEqual({ Inv_Total: "5" });
  });

  it("scores a field against its label", () => {
    expect(readRight("Inv_Total", { v: 2540.64, c: 1 }, 1)).toBe(true);
    expect(readRight("Inv_Total", { v: 2540.64, c: 1 }, "2,540.64")).toBe(true);
    expect(readRight("Inv_Invoice_Number", { v: "in_114IVHC", c: 0.64 }, "in_114lVHC")).toBe(false);
    // A reviewer's correction shown and confirmed: the read was what it replaced.
    expect(readRight("Inv_Total", { v: "50", by: "human", was: 5 }, 1)).toBe(false);
    expect(readRight("Inv_PO_Number", { v: null, c: null }, null)).toBe(true);
    expect(readRight("Inv_PO_Number", { v: "PO-1", c: 0.9 }, null)).toBe(false);
    expect(readRight("Inv_Invoice_Date", { v: "04-OCT-21", iso: "2021-10-04" }, "2021-10-04")).toBe(true);
  });

  it("scores straight-through invoices apart", () => {
    const invs: any[] = [
      { drive_item_id: "a", review_state: "auto_approved", fields: { Inv_Total: { v: 10 }, Inv_Vendor_Name: { v: "Acme" } } },
      { drive_item_id: "b", review_state: "pending", fields: { Inv_Total: { v: 7 } } },
      { drive_item_id: "c", review_state: "auto_approved", fields: { Inv_Total: { v: 1 } } },
    ];
    const checks = latestChecks([row("a", "t", { Inv_Total: 1, Inv_Vendor_Name: "Acme.io" }), row("b", "t", { Inv_Total: 1 }, "[]")]);
    const s = scoreChecks(invs, checks);
    expect(s).toMatchObject({ invoices: 2, fields: 3, right: 2, autoInvoices: 1, autoFields: 2, autoRight: 1, linesWrong: 1 });
    expect(s.wrong).toEqual([{ drive_item_id: "a", field: "Inv_Vendor_Name" }]);
  });
});

describe("boxes kept with a check", () => {
  it("are read apart from the labels, so they are never scored as a field", async () => {
    const { latestChecks } = await import("../lib/checks");
    const box = { page: 1, left: 0.1, top: 0.2, width: 0.3, height: 0.01 };
    const m = latestChecks([{ properties: { "OK3JJ6-4B6WAQ": "d", "MNPP84-84E649": JSON.stringify({ Inv_Total: 1, _boxes: { "line:0:amount": box } }),
      "NGNGBB-E3JGR8": "2026-11-03T00:00:00Z" } }]);
    expect(m.get("d")!.labels).toEqual({ Inv_Total: 1 });
    expect(m.get("d")!.boxes).toEqual({ "line:0:amount": box });
  });
});
