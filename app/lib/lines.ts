// Line items as a reviewer edits them: every cell is text while it is being typed, and is
// turned back into numbers only when the decision is sent. FIN-API replaces the stored lines
// with these, keeps the lines that were read, and works out each line's arithmetic again.

export type Line = { description: string; quantity: number | null; unit_price: number | null; amount: number | null };
export type LineRow = { description: string; quantity: string; unit_price: string; amount: string };

const cellText = (n: unknown) => (n === null || n === undefined ? "" : String(n));

/** A money figure as an invoice prints it: 385.6 is "385.60". Anything that is not a number is left as it is. */
export function moneyText(n: unknown): string {
  return typeof n === "number" && isFinite(n) ? n.toFixed(2) : cellText(n);
}

export function toRows(lines: any[]): LineRow[] {
  return lines.map((l) => ({ description: String(l?.description ?? ""), quantity: cellText(l?.quantity),
    unit_price: moneyText(l?.unit_price), amount: moneyText(l?.amount) }));
}

/** '1,200.50', '$1,200.50', '(150.00)', '-150' -> number; '' -> null; anything else -> NaN. */
export function cellNumber(s: string): number | null {
  const t = String(s ?? "").trim();
  if (!t) return null;
  const neg = /^\(.*\)$/.test(t) || /^-/.test(t);
  const digits = t.replace(/[()\s,$£€¥-]/g, "");
  if (!/^\d*\.?\d+$/.test(digits)) return NaN;
  return neg ? -parseFloat(digits) : parseFloat(digits);
}

/**
 * The figure in some words from the page: "$36.00/user" is "36.00", "-$1,980.00" is "-1980.00",
 * "(14.40)" is "-14.40". The words as they are when they hold no figure.
 */
export function moneyIn(text: string): string {
  const m = /\(?-?\s*[$£€¥]?\s*\d[\d,]*(?:\.\d+)?\)?/.exec(String(text ?? ""));
  if (!m) return String(text ?? "").trim();
  const n = cellNumber(m[0].replace(/\s+/g, ""));
  return n === null || isNaN(n) ? String(text ?? "").trim() : (Number.isInteger(n) && !/\./.test(m[0]) ? String(n) : n.toFixed(2));
}

/** The rows as lines, and the rows whose numbers do not read as numbers. */
export function fromRows(rows: LineRow[]): { lines: Line[]; bad: number[] } {
  const bad: number[] = [];
  const lines = rows.map((r, i) => {
    const q = cellNumber(r.quantity), p = cellNumber(r.unit_price), a = cellNumber(r.amount);
    if ([q, p, a].some((n) => n !== null && isNaN(n))) bad.push(i);
    const ok = (n: number | null) => (n === null || isNaN(n) ? null : n);
    return { description: r.description.trim(), quantity: ok(q), unit_price: ok(p), amount: ok(a) };
  });
  return { lines, bad };
}

/** Whether the rows say the same as the lines that were read. */
export function sameAsRead(rows: LineRow[], read: any[]): boolean {
  const { lines } = fromRows(rows);
  const n = (x: unknown) => (typeof x === "number" && isFinite(x) ? x : null);
  return lines.length === read.length && lines.every((l, i) => l.description === String(read[i]?.description ?? "").trim()
    && l.quantity === n(read[i]?.quantity) && l.unit_price === n(read[i]?.unit_price) && l.amount === n(read[i]?.amount));
}

export function linesSum(lines: Line[]): number {
  return Math.round(lines.reduce((s, l) => s + (l.amount ?? 0), 0) * 100) / 100;
}

/** Quantity x unit price against the amount, with the tolerance the pipeline uses. Null when a figure is missing. */
export function lineBalances(l: Line): boolean | null {
  if (l.quantity === null || l.unit_price === null || l.amount === null) return null;
  const expected = Math.round(l.quantity * l.unit_price * 100) / 100;
  return Math.abs(l.amount - expected) <= Math.max(0.02, Math.abs(l.quantity) * 0.005);
}
