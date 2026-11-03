// A person's check of what was read from an invoice, kept apart from the live record in the
// Tray table invoice_checks (plan D1). A check never approves, rejects or moves anything; it
// says, field by field, what the page actually says, so every read can be scored against it,
// including the ones approved with no person.
//
// A label is 1 (the value shown was right), the correct value as a string, or null (the
// value is not on the page). The newest check of an invoice is the one that counts.

import { DATE_FIELDS, type Invoice } from "./review";

export type Label = 1 | string | null;
export type LineLabel = { description: string; quantity: number | null; unit_price: number | null; amount: number | null };
export type CheckBox = { page: number; left: number; top: number; width: number; height: number };
export type Check = { drive_item_id: string; file_name: string; labels: Record<string, Label>; lines: LineLabel[] | null;
  /** Where the person drew a field or a line part (line:<n>:<part>) while checking; kept in the labels cell as _boxes. */
  boxes: Record<string, CheckBox>;
  checked_by: string; checked_at: string };

// invoice_checks columns, by id: the Tray table keeps them as "Column 1".. "Column 6".
const COL = { drive: "OK3JJ6-4B6WAQ", name: "KALEVV-RAA2Y3", labels: "MNPP84-84E649", lines: "PXRQBE-REDZRY",
  by: "Y8GPZL-VKO5VL", at: "NGNGBB-E3JGR8" };

const json = (s: unknown) => { try { return JSON.parse(String(s ?? "")); } catch { return null; } };

/** Rows of invoice_checks as FIN-API returns them -> the newest check per invoice. */
export function latestChecks(rows: Array<{ id?: string; properties?: Record<string, unknown> }>): Map<string, Check> {
  const out = new Map<string, Check>();
  for (const r of rows ?? []) {
    const p = r?.properties ?? {};
    const d = String(p[COL.drive] ?? "");
    const labels = json(p[COL.labels]);
    if (!d || !labels || typeof labels !== "object" || Array.isArray(labels)) continue;
    const lines = json(p[COL.lines]);
    const { _boxes, ...fieldLabels } = labels as Record<string, unknown>;
    const boxes = _boxes && typeof _boxes === "object" && !Array.isArray(_boxes) ? _boxes as Record<string, CheckBox> : {};
    const c: Check = { drive_item_id: d, file_name: String(p[COL.name] ?? ""), labels: fieldLabels as Record<string, Label>, boxes,
      lines: Array.isArray(lines) ? lines : null,
      checked_by: String(p[COL.by] ?? ""), checked_at: String(p[COL.at] ?? "") };
    const prev = out.get(d);
    if (!prev || c.checked_at > prev.checked_at) out.set(d, c);
  }
  return out;
}

const norm = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, " ").toLowerCase();
const num = (v: unknown) => { const n = Number.parseFloat(String(v ?? "").replace(/[^0-9.\-]/g, "")); return Number.isFinite(n) ? n : null; };

/** What the pipeline read for a field: before a reviewer corrected it, if one did. */
export function readValue(f: any): unknown {
  return f && typeof f === "object" ? (f.by === "human" ? f.was : f.v) : undefined;
}

/** Did the pipeline read this field right, by this label? Dates compare on the day they were read as. */
export function readRight(key: string, f: any, label: Label): boolean {
  const shown = f && typeof f === "object" ? f.v : undefined;
  const read = readValue(f);
  if (label === 1) return f?.by !== "human" || norm(f.was) === norm(shown);
  if (label === null) return read === null || read === undefined || read === "";
  if (DATE_FIELDS.has(key) && /^\d{4}-\d{2}-\d{2}$/.test(label)) return f?.by !== "human" && f?.iso === label;
  const a = num(read), b = num(label);
  if (a !== null && b !== null && /^[\s$£€¥0-9.,\-()]+$/.test(String(read)) && /^[\s$£€¥0-9.,\-()]+$/.test(label)) return Math.abs(a - b) < 0.005;
  return norm(read) === norm(label);
}

export type CheckScore = { invoices: number; fields: number; right: number; wrong: Array<{ drive_item_id: string; field: string }>;
  autoInvoices: number; autoFields: number; autoRight: number; linesWrong: number };

/** How the reads score against the checks on file, overall and on what went straight through. */
export function scoreChecks(invoices: Invoice[], checks: Map<string, Check>): CheckScore {
  const s: CheckScore = { invoices: 0, fields: 0, right: 0, wrong: [], autoInvoices: 0, autoFields: 0, autoRight: 0, linesWrong: 0 };
  for (const inv of invoices) {
    const c = checks.get(inv.drive_item_id);
    if (!c) continue;
    const auto = inv.review_state === "auto_approved";
    s.invoices++; if (auto) s.autoInvoices++;
    if (c.lines) s.linesWrong++;
    for (const [k, label] of Object.entries(c.labels)) {
      const f = (inv.fields ?? {})[k];
      const ok = readRight(k, f, label);
      s.fields++; if (ok) s.right++; else s.wrong.push({ drive_item_id: inv.drive_item_id, field: k });
      if (auto) { s.autoFields++; if (ok) s.autoRight++; }
    }
  }
  return s;
}
