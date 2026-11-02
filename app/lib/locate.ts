// Where a field's value is printed, worked out in the browser from the PDF's own text, for
// invoices read before FIN-P kept field positions. The same rules as the pipeline's
// locateField (WF-I's validation script in the Tray project): the first run of words on one page that
// spells the value with spacing and punctuation ignored, a money figure in any way an invoice
// prints it, a value printed against its label ('SWIFT:HBUK...'). Null when it is not found:
// no box is better than a box in the wrong place.

export type Box = { page: number; left: number; top: number; width: number; height: number };
/** [text, left, top, width, height, confidence], fractions of the page — the Evidence file's shape. */
export type Word = [string, number, number, number, number, number | null];
export type PageWords = { v: number; pages: Array<{ n: number; w: Word[] }> };

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const r4 = (n: number) => Math.round(n * 10000) / 10000;

function union(page: number, run: Word[]): Box {
  let l = 1, t = 1, r = 0, b = 0;
  for (const [, x, y, w, h] of run) { l = Math.min(l, x); t = Math.min(t, y); r = Math.max(r, x + w); b = Math.max(b, y + h); }
  return { page, left: r4(l), top: r4(t), width: r4(r - l), height: r4(b - t) };
}

function targets(value: unknown): string[] {
  if (typeof value === "number" && isFinite(value)) {
    const fixed = Math.abs(value).toFixed(2);
    const grouped = fixed.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    // A bare "0" or "20" could be any number on the page; short figures only in money form.
    return [grouped, fixed, String(Math.abs(value)), grouped.replace(/\.00$/, "")].filter((t) => norm(t).length >= 3);
  }
  return [String(value ?? "")];
}

export function locate(words: PageWords | null, value: unknown): Box | null {
  return locateAll(words, value, true)[0] ?? null;
}

/** Every place the value is printed, in reading order, for the first way of writing it found. */
export function locateAll(words: PageWords | null, value: unknown, firstOnly = false): Box[] {
  if (!words || value === null || value === undefined || value === "") return [];
  for (const t of targets(value)) {
    const target = norm(t);
    if (!target) continue;
    const found: Box[] = [];
    for (const page of words.pages) {
      const ws = page.w;
      for (let i = 0; i < ws.length; i++) {
        const n = norm(ws[i][0]);
        if (!n) continue;
        if (n.length > target.length && n.endsWith(target) && /[:#]/.test(ws[i][0])) {
          found.push(union(page.n, [ws[i]]));
          if (firstOnly) return found;
          continue;
        }
        if (!target.startsWith(n)) continue;
        let acc = "";
        const run: Word[] = [];
        for (let j = i; j < ws.length; j++) {
          const m = norm(ws[j][0]);
          run.push(ws[j]);
          if (!m) continue;
          acc += m;
          if (acc === target) { found.push(union(page.n, run)); break; }
          if (!target.startsWith(acc)) break;
        }
        if (firstOnly && found.length) return found;
      }
    }
    if (found.length) return found;
  }
  return [];
}

/**
 * Where each part of a line item was printed: its description, then its quantity, unit price and
 * amount where each is printed on the description's rows or just below them. One box per part,
 * not one around the whole line: Fabrikam prints a two-row description with the amount a row
 * lower, beside "Subtotal", and a single box around both took in the label and the empty page
 * between. The same figure printed again further down (the total) is never taken. A description
 * the model tidied is found by its longest opening words (two or more, eight letters or more).
 * Empty when the description is not on the page: a figure alone could be any figure.
 */
export function locateLineParts(words: PageWords | null,
  line: { description?: unknown; quantity?: unknown; unit_price?: unknown; amount?: unknown } | null): Box[] {
  if (!words || !line) return [];
  const text = String(line.description ?? "").trim();
  if (!text) return [];
  let desc = locate(words, text);
  const tokens = text.split(/\s+/);
  for (let k = tokens.length - 1; !desc && k >= 2; k--) {
    const head = tokens.slice(0, k).join(" ");
    if (norm(head).length >= 8) desc = locate(words, head);
  }
  if (!desc) return [];
  const d = desc, row = 0.015, taken: Box[] = [d];
  const overlaps = (x: Box) => taken.some((t) => x.left < t.left + t.width && t.left < x.left + x.width
    && x.top < t.top + t.height && t.top < x.top + x.height);
  for (const v of [line.amount, line.unit_price, line.quantity]) {
    const near = locateAll(words, v)
      .filter((b) => b.page === d.page && !overlaps(b))
      .map((b) => ({ b, mid: b.top + b.height / 2 }))
      .filter(({ mid }) => mid >= d.top - row && mid <= d.top + d.height + 2.5 * row)
      .sort((x, y) => Math.abs(x.mid - d.top) - Math.abs(y.mid - d.top))[0];
    if (near) taken.push(near.b);
  }
  return taken;
}

/** A run of text on a page as pdf.js places it, already in the page's own top-down pixels. */
export type TextRun = { str: string; x: number; baseline: number; width: number; fontHeight: number };

/**
 * One page's text runs as words with boxes, in fractions of the page. A run may hold several
 * words; each gets its share of the run's width by characters, close enough to draw a box.
 */
export function wordsFromRuns(runs: TextRun[], pageWidth: number, pageHeight: number): Word[] {
  const out: Word[] = [];
  if (!pageWidth || !pageHeight) return out;
  for (const r of runs) {
    const str = r.str ?? "";
    if (!str.trim()) continue;
    const top = Math.max(0, (r.baseline - r.fontHeight) / pageHeight);
    const h = (r.fontHeight * 1.2) / pageHeight;
    const perChar = str.length ? r.width / str.length : 0;
    let at = 0;
    for (const part of str.split(/(\s+)/)) {
      if (part && !/^\s+$/.test(part)) {
        out.push([part, r4((r.x + at * perChar) / pageWidth), r4(top), r4((part.length * perChar) / pageWidth), r4(h), 1]);
      }
      at += part.length;
    }
  }
  return out;
}
