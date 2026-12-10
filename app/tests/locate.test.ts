import { describe, it, expect } from "vitest";
import { locate, locateAll, locateLineParts, lineParts, pickAt, wordsFromRuns, type PageWords } from "../lib/locate";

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

describe("a wrapped description with its amount on the first row (Fabrikam)", () => {
  const w = (t: string, x: number, y: number): [string, number, number, number, number, number] => [t, x, y, 0.04, 0.011, 0.99];
  // Reading order puts the amount between the description's two rows.
  const words: PageWords = { v: 1, pages: [{ n: 1, w: [
    w("Added", 0.2, 0.5), w("4", 0.25, 0.5), w("members", 0.27, 0.5), w("to", 0.32, 0.5), w("Fabrikam", 0.35, 0.5),
    w("(from", 0.4, 0.5), w("218", 0.45, 0.5), w("members", 0.49, 0.5), w("to", 0.54, 0.5), w("222", 0.57, 0.5),
    w("($9.03)", 0.85, 0.5),
    w("members)", 0.2, 0.513),
  ] }] };

  it("boxes the description across both rows, and the amount on its own", () => {
    const parts = lineParts(words, { description: "Added 4 members to Fabrikam (from 218 members to 222 members)", amount: -9.03 });
    expect(parts.map((p) => p.part)).toEqual(["description", "amount"]);
    const [d, a] = parts.map((p) => p.box);
    expect(d.top).toBe(0.5);
    expect(d.top + d.height).toBeGreaterThan(0.52);
    expect(d.left + d.width).toBeLessThan(0.7);
    expect(a.left).toBe(0.85);
  });
});

describe("a tax rate", () => {
  const w = (t: string, x: number, y: number): [string, number, number, number, number, number] => [t, x, y, 0.03, 0.01, 0.99];
  const words: PageWords = { v: 1, pages: [{ n: 1, w: [w("13", 0.1, 0.1), w("HST", 0.5, 0.6), w("13%", 0.56, 0.6), w("VAT", 0.5, 0.8), w("20", 0.56, 0.8), w("%", 0.6, 0.8)] }] };
  it("is found by its percent sign, never as a bare figure", async () => {
    const { locatePercent } = await import("../lib/locate");
    expect(locatePercent(words, 13)).toMatchObject({ left: 0.56, top: 0.6 });
    expect(locatePercent(words, "20%")).toMatchObject({ left: 0.56, top: 0.8 });
    expect(locatePercent(words, 7)).toBeNull();
  });
});

describe("an address part in its own address", () => {
  const w = (t: string, x: number, y: number): [string, number, number, number, number, number] => [t, x, y, 0.05, 0.01, 0.99];
  const words: PageWords = { v: 1, pages: [{ n: 1, w: [w("San", 0.06, 0.165), w("Francisco", 0.09, 0.165), w("San", 0.06, 0.515), w("Francisco", 0.09, 0.515)] }] };
  it("is found beside its street, not where the vendor printed the same city", async () => {
    const { locateNear, nearAnchor } = await import("../lib/locate");
    const billToStreet = { page: 1, left: 0.06, top: 0.5, width: 0.1, height: 0.01 };
    expect(nearAnchor({ page: 1, left: 0.06, top: 0.165, width: 0.1, height: 0.01 }, billToStreet)).toBe(false);
    expect(locateNear(words, "San Francisco", billToStreet)).toMatchObject({ top: 0.515 });
    expect(locateNear(words, "Oakland", billToStreet)).toBeNull();
  });
});

describe("picking a value by clicking it", () => {
  // A 600x800 page. Font 10px tall (words 12px high); a space is about 3px, a column gap 60px.
  const runs = [
    { str: "Acme Supplies Ltd", x: 60, baseline: 100, width: 170, fontHeight: 10 },
    { str: "Consulting", x: 60, baseline: 300, width: 100, fontHeight: 10 },
    { str: "2", x: 300, baseline: 300, width: 10, fontHeight: 10 },
    { str: "1,116.00", x: 400, baseline: 300, width: 80, fontHeight: 10 },
    { str: "12 High Street", x: 60, baseline: 500, width: 140, fontHeight: 10 },
    { str: "London", x: 60, baseline: 514, width: 60, fontHeight: 10 },
  ];
  const page = { n: 1, w: wordsFromRuns(runs, 600, 800) };
  const pt = (px: number, py: number) => [px / 600, py / 800, 800 / 600] as const;

  it("takes the whole phrase on the line, not just the word under the pointer", () => {
    const p = pickAt(page, ...pt(130, 96))!;
    expect(p.wordText).toBe("Supplies");
    expect(p.text).toBe("Acme Supplies Ltd");
    expect(p.phrase.left).toBeCloseTo(60 / 600, 3);
  });

  it("stops at a column gap, so one cell of a table is picked and not the row", () => {
    expect(pickAt(page, ...pt(440, 296))!.text).toBe("1,116.00");
    expect(pickAt(page, ...pt(80, 296))!.text).toBe("Consulting");
  });

  it("never joins the next line, so a value on two lines needs a box", () => {
    expect(pickAt(page, ...pt(90, 510))!.text).toBe("London");
    expect(pickAt(page, ...pt(90, 496))!.text).toBe("12 High Street");
  });

  it("picks nothing between words", () => {
    expect(pickAt(page, ...pt(350, 296))).toBeNull();
    expect(pickAt(undefined, 0.1, 0.1)).toBeNull();
  });
});
