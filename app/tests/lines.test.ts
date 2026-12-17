import { describe, it, expect } from "vitest";
import { cellNumber, fromRows, lineBalances, linesSum, sameAsRead, toRows } from "../lib/lines";

describe("editing line items", () => {
  const read = [{ description: "Plan", quantity: 1, unit_price: 20, amount: 20, expected: 20, balances: true }];

  it("reads cells the way invoices print numbers", () => {
    expect(cellNumber("1,200.50")).toBe(1200.5);
    expect(cellNumber("$1,200.50")).toBe(1200.5);
    expect(cellNumber("(150.00)")).toBe(-150);
    expect(cellNumber("-14.40")).toBe(-14.4);
    expect(cellNumber("")).toBeNull();
    expect(cellNumber("abc")).toBeNaN();
  });

  it("knows when nothing changed, and when something did", () => {
    expect(sameAsRead(toRows(read), read)).toBe(true);
    const rows = toRows(read); rows[0].amount = "25";
    expect(sameAsRead(rows, read)).toBe(false);
    expect(sameAsRead([...toRows(read), { description: "Seats", quantity: "", unit_price: "", amount: "5" }], read)).toBe(false);
  });

  it("turns rows into lines, naming rows whose numbers are not numbers", () => {
    const { lines, bad } = fromRows([{ description: " Seats ", quantity: "4", unit_price: "595", amount: "2,380.75" },
      { description: "Fee", quantity: "", unit_price: "", amount: "x" }]);
    expect(lines[0]).toEqual({ description: "Seats", quantity: 4, unit_price: 595, amount: 2380.75 });
    expect(lines[1].amount).toBeNull();
    expect(bad).toEqual([1]);
    expect(linesSum(lines)).toBe(2380.75);
    expect(lineBalances(lines[0])).toBe(false);
    expect(lineBalances(lines[1])).toBeNull();
  });
});

describe("amounts as they are printed", () => {
  it("shows two decimals on line amounts and unit prices (Relecloud $385.60)", () => {
    const rows = toRows([{ description: "Seats", quantity: 4, unit_price: 96.4, amount: 385.6 }]);
    expect(rows[0]).toMatchObject({ quantity: "4", unit_price: "96.40", amount: "385.60" });
    expect(sameAsRead(rows, [{ description: "Seats", quantity: 4, unit_price: 96.4, amount: 385.6 }])).toBe(true);
  });
});

describe("a figure from the words in a drawn box", () => {
  it("takes the money out of the words around it", async () => {
    const { moneyIn } = await import("../lib/lines");
    expect(moneyIn("$36.00/user")).toBe("36.00");
    expect(moneyIn("-$1,980.00")).toBe("-1980.00");
    expect(moneyIn("(14.40)")).toBe("-14.40");
    expect(moneyIn("113 Control users")).toBe("113");
    expect(moneyIn("each")).toBe("each");
  });
});
