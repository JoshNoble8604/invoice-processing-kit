// Splitting a PDF that holds several invoices (functions/split.post.ts). FIN-P holds such a PDF
// with SEVERAL_DOCUMENTS and keeps where each document starts (validation.split); the reviewer
// confirms or changes the page ranges, and each part goes back to New Invoices to be read on its
// own. Pure: no I/O, so the rules are tested here.

import { uploadName } from "./upload";

export type Part = { from: number; to: number };

export const MAX_PARTS = 20;

/**
 * The parts as given, if they cover every page once, in order, with at least two of them.
 * Otherwise why not. Pages are counted from 1.
 */
export function checkParts(parts: Part[], pageCount: number): { ok: true; parts: Part[] } | { ok: false; message: string } {
  if (!Array.isArray(parts) || parts.length < 2) return { ok: false, message: "Give at least two parts to split it into." };
  if (parts.length > MAX_PARTS) return { ok: false, message: `At most ${MAX_PARTS} parts.` };
  if (!(pageCount >= 2)) return { ok: false, message: "A one-page PDF cannot be split." };
  let next = 1;
  for (const p of parts) {
    if (!Number.isInteger(p.from) || !Number.isInteger(p.to) || p.from > p.to) return { ok: false, message: `Pages ${p.from}-${p.to} are not a range.` };
    if (p.from !== next) return { ok: false, message: p.from < next ? `Page ${p.from} is in two parts.` : `Page ${next} is in no part.` };
    next = p.to + 1;
  }
  if (next - 1 !== pageCount) return { ok: false, message: next - 1 > pageCount ? `The PDF has only ${pageCount} pages.` : `Pages ${next}-${pageCount} are in no part.` };
  return { ok: true, parts: parts.map((p) => ({ from: p.from, to: p.to })) };
}

export const pagesText = (p: Part) => (p.from === p.to ? `page ${p.from}` : `pages ${p.from}-${p.to}`);

/** The file name of one part: the original's, saying which part and pages it is. */
export function partName(original: string, i: number, n: number, p: Part): string {
  const stem = uploadName(original).replace(/\.pdf$/i, "").slice(0, 80).trim();
  return uploadName(`${stem} (part ${i + 1} of ${n}, ${pagesText(p)}).pdf`);
}

/** The note the original is closed with: what it was split into. */
export function splitNote(parts: Part[], names: string[]): string {
  return `Split into ${parts.length} invoices: ` + parts.map((p, i) => `${pagesText(p)} as ${names[i]}`).join("; ");
}
