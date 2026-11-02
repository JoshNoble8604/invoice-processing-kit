import { describe, it, expect } from "vitest";
import { locate, locateAll, locateLineParts, wordsFromRuns, type PageWords } from "../lib/locate";

describe("finding a field in the PDF's own text", () => {
  // A 600x800 page: "Invoice Number INV-0367" at y=700 (100 from the top), "Total 5,400.00" lower down.
  const runs = [
    { str: "Invoice Number INV-0367", x: 60, baseline: 100, width: 230, fontHeight: 10 },
    { str: "Total 5,400.00", x: 300, baseline: 400, width: 140, fontHeight: 10 },
    { str: "SWIFT:HBUKGB4141B", x: 60, baseline: 700, width: 170, fontHeight: 10 },
  ];
  const words: PageWords = { v: 1, pages: [{ n: 1, w: wordsFromRuns(runs, 600, 800) }] };

  it("splits text runs into words with page-fraction boxes", () => {
    expect(words.pages[0].w.map((w) => w[0])).toEqual(["Invoice", "Number", "INV-0367", "Total", "5,400.00", "SWIFT:HBUKGB4141B"]);
    const inv = words.pages[0].w[2];
    expect(inv[1]).toBeCloseTo((60 + 15 * 10) / 600, 3);
    expect(inv[2]).toBeCloseTo((800 - 700 - 10) / 800, 3);
  });

  it("locates an identifier, a money figure and a value printed against its label", () => {
    expect(locate(words, "INV-0367")).toMatchObject({ page: 1, top: 0.1125 });
    expect(locate(words, 5400)).toMatchObject({ page: 1 });
    expect(locate(words, "HBUKGB4141B")).toMatchObject({ page: 1, left: 0.1 });
    expect(locate(words, "PO-9")).toBeNull();
  });
});

describe("finding a line item on the page", () => {
  // Description over two rows, its amount a row lower beside "Subtotal", the same figure again as the total.
  const w = (t: string, x: number, y: number): [string, number, number, number, number, number] => [t, x, y, 0.05, 0.011, 0.99];
  const words: PageWords = { v: 1, pages: [{ n: 1, w: [
    w("Description", 0.3, 0.36), w("Amount", 0.77, 0.36),
    w("Advisory", 0.04, 0.388), w("Fees", 0.14, 0.388), w("Contract", 0.18, 0.388), w("4471", 0.28, 0.388),
    w("Research", 0.04, 0.4), w("Seat", 0.1, 0.4), w("(01/2022", 0.17, 0.4), w("-", 0.24, 0.405), w("06/2022)", 0.25, 0.4),
    w("Subtotal", 0.04, 0.423), w("73,850.00", 0.815, 0.424),
    w("Total", 0.56, 0.72), w("73,850.00", 0.815, 0.721),
  ] }] };

  it("boxes the description across its rows and, separately, the amount just below it, not the total", () => {
    const [d, amt, ...rest] = locateLineParts(words, { description: "Advisory Fees Contract 4471 Research Seat (01/2022 - 06/2022)", amount: 73850 });
    expect(d).toMatchObject({ page: 1, top: 0.388 });
    expect(d.left + d.width).toBeLessThan(0.4);
    expect(amt).toMatchObject({ page: 1, top: 0.424, left: 0.815 });
    expect(rest).toEqual([]);
  });

  it("finds a tidied description by its opening words, and gives up on a figure alone", () => {
    expect(locateLineParts(words, { description: "Advisory Fees Contract 4471 (services)", amount: null })).toMatchObject([{ page: 1, top: 0.388 }]);
    expect(locateLineParts(words, { description: "Hosting", amount: 73850 })).toEqual([]);
  });

  it("lists every place a figure is printed", () => {
    expect(locateAll(words, 73850).map((b) => b.top)).toEqual([0.424, 0.721]);
  });
});
