// Where a field's value is printed, worked out in the browser from the PDF's own text, for
// invoices read before FIN-P kept field positions. The same rules as the pipeline's
// locateField (lib/validation.js in the Pharma repo): the first run of words on one page that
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

/**
 * Where a tax rate is printed: "13%" as one word, or "13" followed by "%". A bare 13 could be
 * any figure on the page, so it is never taken alone (Lakeside Promotions's HST 13% showed as not found).
 */
export function locatePercent(words: PageWords | null, value: unknown): Box | null {
  const rate = Number.parseFloat(String(value ?? "").replace(/%/g, ""));
  if (!words || !Number.isFinite(rate)) return null;
  for (const page of words.pages) {
    const ws = page.w;
    for (let i = 0; i < ws.length; i++) {
      const m = /^[(\[]?(\d+(?:\.\d+)?)(%?)[)\],;:]*$/.exec(ws[i][0]);
      if (!m || Number.parseFloat(m[1]) !== rate) continue;
      if (m[2]) return union(page.n, [ws[i]]);
      if (ws[i + 1] && /^%/.test(ws[i + 1][0])) return union(page.n, [ws[i], ws[i + 1]]);
    }
  }
  return null;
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
 * Whether a box can be an address part's, given its own address's anchor (the street, or the
 * bill-to name): on the rows just below it, in its column. The pipeline (addressPartAccept in the
 * Pharma rules) places parts this way now; before, 98 of 398 bill-to address boxes on file sat on
 * the vendor's letterhead because the vendor printed the same city first.
 */
export function nearAnchor(box: Box, anchor: Box): boolean {
  return box.page === anchor.page && box.top >= anchor.top - 0.005 && box.top <= anchor.top + 0.12
    && box.left >= anchor.left - 0.05 && box.left <= anchor.left + 0.45;
}

/** An address part's place near its anchor, or null: never one in another address. */
export function locateNear(words: PageWords | null, value: unknown, anchor: Box): Box | null {
  return locateAll(words, value).find((b) => nearAnchor(b, anchor)) ?? null;
}

/** The parts of a line item a reviewer can box, in the order they are found. */
export type LinePart = "description" | "quantity" | "unit_price" | "amount";

/**
 * Where each part of a line item was printed: its description, then its amount, unit price and
 * quantity where each is printed on the description's rows or just below them. One box per part,
 * not one around the whole line: Wingtip prints a two-row description with the amount a row
 * lower, beside "Subtotal", and a single box around both took in the label and the empty page
 * between. The same figure printed again further down (the total) is never taken. A description
 * the model tidied is found by its longest opening words (two or more, eight letters or more).
 * A description that wraps is boxed across its rows even when the amount, printed on its first
 * row, comes between them in reading order (Fabrikam: "... 218 members to 222" ($9.03) "members)").
 * Empty when the description is not on the page: a figure alone could be any figure.
 */
export function lineParts(words: PageWords | null,
  line: { description?: unknown; quantity?: unknown; unit_price?: unknown; amount?: unknown } | null): Array<{ part: LinePart; box: Box }> {
  if (!words || !line) return [];
  const text = String(line.description ?? "").trim();
  if (!text) return [];
  const tokens = text.split(/\s+/);
  let desc = locate(words, text), used = tokens.length;
  for (let k = tokens.length - 1; !desc && k >= 2; k--) {
    const head = tokens.slice(0, k).join(" ");
    if (norm(head).length >= 8) { desc = locate(words, head); used = k; }
  }
  if (!desc) return [];
  const row = 0.015;
  // The rest of a wrapped description: on the rows just below, starting within its column.
  if (used < tokens.length) {
    const head = desc;
    const rest = locateAll(words, tokens.slice(used).join(" ")).find((b) => b.page === head.page
      && b.top > head.top + head.height / 2 && b.top <= head.top + head.height + 2.5 * row
      && b.left >= head.left - 0.02 && b.left <= head.left + head.width);
    if (rest) {
      const l = Math.min(head.left, rest.left), t = head.top;
      const r = Math.max(head.left + head.width, rest.left + rest.width), b = rest.top + rest.height;
      desc = { page: head.page, left: r4(l), top: r4(t), width: r4(r - l), height: r4(b - t) };
    }
  }
  const d = desc, out: Array<{ part: LinePart; box: Box }> = [{ part: "description", box: d }];
  const overlaps = (x: Box) => out.some(({ box: t }) => x.left < t.left + t.width && t.left < x.left + x.width
    && x.top < t.top + t.height && t.top < x.top + x.height);
  for (const part of ["amount", "unit_price", "quantity"] as const) {
    const near = locateAll(words, line[part])
      .filter((b) => b.page === d.page && !overlaps(b))
      .map((b) => ({ b, mid: b.top + b.height / 2 }))
      .filter(({ mid }) => mid >= d.top - row && mid <= d.top + d.height + 2.5 * row)
      .sort((x, y) => Math.abs(x.mid - d.top) - Math.abs(y.mid - d.top))[0];
    if (near) out.push({ part, box: near.b });
  }
  return out;
}

/** The boxes of lineParts alone. */
export function locateLineParts(words: PageWords | null,
  line: { description?: unknown; quantity?: unknown; unit_price?: unknown; amount?: unknown } | null): Box[] {
  return lineParts(words, line).map((p) => p.box);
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

/**
 * What a click at (x, y) on a page picks, in fractions of the page: the word under the point,
 * and the phrase it sits in, meaning the words either side of it on the same line with no
 * more than a space between them. A column gap ends a phrase, so one cell of a table is
 * picked and not the row. A value printed over more than one line is never one phrase. The
 * reviewer draws a box for that, which is why dragging stays. `aspect` is the page's height
 * over its width, so a gap can be measured against the height of the text.
 */
export function pickAt(page: { n: number; w: Word[] } | undefined, x: number, y: number, aspect = 11 / 8.5):
  { word: Box; phrase: Box; text: string; wordText: string } | null {
  if (!page?.w.length) return null;
  const slack = 0.002;
  let hit = -1, best = Infinity;
  page.w.forEach(([, l, t, w, h], i) => {
    if (x < l - slack || x > l + w + slack || y < t - slack || y > t + h + slack) return;
    const area = w * h;
    if (area < best) { best = area; hit = i; }
  });
  if (hit < 0) return null;
  const at = page.w[hit];
  const cy = (wd: Word) => wd[2] + wd[4] / 2;
  const sameLine = (wd: Word) => Math.abs(cy(wd) - cy(at)) < Math.min(wd[4], at[4]) * 0.5;
  const line = page.w.filter(sameLine).sort((a, b) => a[1] - b[1]);
  let i = line.indexOf(at), j = i;
  // A space is under the height of the text, even where the text layer spreads a run evenly
  // over its characters; a column gap is several times it.
  const close = (a: Word, b: Word) => b[1] - (a[1] + a[3]) <= Math.max(a[4], b[4]) * aspect;
  while (i > 0 && close(line[i - 1], line[i])) i--;
  while (j < line.length - 1 && close(line[j], line[j + 1])) j++;
  const run = line.slice(i, j + 1);
  return { word: union(page.n, [at]), phrase: union(page.n, run), text: run.map((wd) => wd[0]).join(" "), wordText: at[0] };
}
