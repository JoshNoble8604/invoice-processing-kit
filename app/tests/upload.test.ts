import { describe, it, expect } from "vitest";
import { uploadName } from "../lib/upload";

describe("uploadName", () => {
  it("keeps a plain PDF name", () => expect(uploadName("INV-0042.pdf")).toBe("INV-0042.pdf"));
  it("drops any path", () => expect(uploadName("C:\\Users\\me\\bill.pdf")).toBe("bill.pdf"));
  it("removes characters SharePoint refuses", () => expect(uploadName('a:b*c?"d".pdf')).toBe("a b c d.pdf"));
  it("ends in .pdf", () => expect(uploadName("scan.PDF")).toBe("scan.PDF"));
  it("names a nameless file", () => expect(uploadName(".pdf")).toBe("invoice.pdf"));
  it("adds .pdf when missing", () => expect(uploadName("scan")).toBe("scan.pdf"));
  it("keeps names short", () => expect(uploadName("x".repeat(300) + ".pdf").length).toBeLessThanOrEqual(120));
});
