// How the pipeline is doing, worked out from the invoices on file: how many went straight
// through, why the rest were held, and how often a person had to correct what was read.
//
// Accuracy can only be measured where a person looked. A field on an invoice that was approved
// automatically was never checked, so it is not counted as right or wrong; every rate below says
// what it was measured on.

import { REVIEW_FLOOR, label, type Invoice } from "./review";

export type Window = "30" | "90" | "all";

const DAY = 86400000;

/** Monday of the week a timestamp falls in, as YYYY-MM-DD (UTC). */
export function weekOf(iso: string | null | undefined): string | null {
  const t = Date.parse(String(iso ?? ""));
  if (isNaN(t)) return null;
  const d = new Date(t);
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back)).toISOString().slice(0, 10);
}

export function inWindow(invoices: Invoice[], w: Window, now = Date.now()): Invoice[] {
  if (w === "all") return invoices;
  const from = now - Number(w) * DAY;
  return invoices.filter((i) => { const t = Date.parse(String(i.processed_at ?? "")); return !isNaN(t) && t >= from; });
}

/** A field as stored: { v, c, by?, ok? }. Line items and notes are not fields. */
const isField = (k: string, e: any) => /^Inv_/.test(k) && k !== "Inv_Line_Items_Review" && e && typeof e === "object" && "v" in e
  && e.v !== null && e.v !== undefined && e.v !== "";

/** Decided by a person: approved or rejected in the review app. */
export const reviewed = (i: Invoice) => (i.validation?.decisions ?? []).length > 0;

const pct = (n: number, d: number) => (d ? n / d : null);

export type FieldStat = { field: string; label: string; read: number; corrected: number; confirmed: number; rate: number | null };
export type WeekStat = { week: string; docs: number; straight: number; stp: number | null; reviewed: number;
  fields: number; corrected: number; accuracy: number | null; meanConfidence: number | null;
  /** Fixes the pipeline applied from what reviewers kept correcting (applyLearnedFixes). */
  learned: number };
export type VendorStat = { vendor: string; docs: number; straight: number; stp: number | null; corrected: number };
export type ReasonStat = { code: string; count: number };

export type Metrics = {
  docs: number;
  straight: number;               // approved automatically, no person
  stp: number | null;
  held: number;                   // stopped for a person, decided or not
  waiting: number;                // stopped and not decided yet
  reviewed: number;               // decided by a person
  fieldsReviewed: number;         // fields on reviewed invoices
  corrected: number;              // of those, corrected by the reviewer
  confirmed: number;              // of those, ticked as right
  accuracy: number | null;        // fields on reviewed invoices left as read
  correctedRate: number | null;
  docsCorrected: number;          // reviewed invoices with at least one correction
  linesCorrected: number;         // reviewed invoices whose line items were corrected
  learned: number;                // fixes the pipeline applied from what reviewers kept correcting
  learnedInvoices: number;        // invoices with at least one
  learnedUndone: number;          // of those fixes, ones a person then changed
  medianHoursToDecision: number | null;
  meanConfidence: number | null;  // every field read, every invoice
  calibration: { high: { read: number; corrected: number }; low: { read: number; corrected: number } };
  reasons: ReasonStat[];
  fields: FieldStat[];
  weeks: WeekStat[];
  vendors: VendorStat[];
};

export function metrics(invoices: Invoice[]): Metrics {
  const docs = invoices.length;
  let straight = 0, held = 0, waiting = 0, nReviewed = 0, fieldsReviewed = 0, corrected = 0, confirmed = 0;
  let docsCorrected = 0, linesCorrected = 0, confSum = 0, confN = 0, learned = 0, learnedInvoices = 0, learnedUndone = 0;
  const hours: number[] = [];
  const calibration = { high: { read: 0, corrected: 0 }, low: { read: 0, corrected: 0 } };
  const reasons = new Map<string, number>();
  const fields = new Map<string, FieldStat>();
  const weeks = new Map<string, WeekStat & { confSum: number; confN: number }>();
  const vendors = new Map<string, VendorStat>();

  for (const inv of invoices) {
    const f = (inv.fields ?? {}) as Record<string, any>;
    const isStraight = inv.review_state === "auto_approved";
    const isReviewed = reviewed(inv);
    if (isStraight) straight++; else held++;
    if (inv.review_state === "pending" || inv.review_state === "awaiting_approval") waiting++;
    if (!isStraight) for (const e of inv.validation?.errors ?? []) reasons.set(e.code ?? "OTHER", (reasons.get(e.code ?? "OTHER") ?? 0) + 1);

    const wk = weekOf(inv.processed_at) ?? "unknown";
    const w = weeks.get(wk) ?? { week: wk, docs: 0, straight: 0, stp: null, reviewed: 0, fields: 0, corrected: 0, accuracy: null,
      meanConfidence: null, learned: 0, confSum: 0, confN: 0 };
    w.docs++; if (isStraight) w.straight++; if (isReviewed) w.reviewed++;

    const vName = String(inv.summary?.vendor_name ?? "Unknown");
    const v = vendors.get(vName) ?? { vendor: vName, docs: 0, straight: 0, stp: null, corrected: 0 };
    v.docs++; if (isStraight) v.straight++;

    let docCorrections = 0, docLearned = 0;
    // A learned fix is marked on its field (learned) or listed for the lines (line_items_learned).
    for (const e of Object.values(f)) if (e && typeof e === "object" && !Array.isArray(e) && e.learned) {
      docLearned++; if (e.by === "human") learnedUndone++;
    }
    if (Array.isArray(f.line_items_learned)) {
      docLearned += f.line_items_learned.length;
      if (f.Inv_Line_Items_Review?.by === "human") learnedUndone += f.line_items_learned.length;
    }
    if (docLearned) { learned += docLearned; learnedInvoices++; w.learned += docLearned; }
    for (const [k, e] of Object.entries(f)) {
      if (!isField(k, e)) continue;
      // The confidence it was read at: a confirmed field keeps it as oc, a corrected one is a person's.
      const c = typeof e.oc === "number" ? e.oc : e.by === "human" ? null : typeof e.c === "number" ? e.c : null;
      if (c !== null) { confSum += c; confN++; w.confSum += c; w.confN++; }
      if (!isReviewed) continue;
      const fixed = e.by === "human";
      fieldsReviewed++; w.fields++;
      if (fixed) { corrected++; w.corrected++; docCorrections++; v.corrected++; }
      if (e.ok === "human") confirmed++;
      const s = fields.get(k) ?? { field: k, label: label(k), read: 0, corrected: 0, confirmed: 0, rate: null };
      s.read++; if (fixed) s.corrected++; if (e.ok === "human") s.confirmed++;
      fields.set(k, s);
      // Was the confidence a fair warning? Compared on what the field was read at, before the person touched it.
      // A correction keeps it as wc (from 2026-10-21; earlier corrections did not keep it and are left out).
      const before = typeof e.oc === "number" ? e.oc : fixed ? (typeof e.wc === "number" ? e.wc : null) : typeof e.c === "number" ? e.c : null;
      if (before !== null) {
        const bucket = before >= REVIEW_FLOOR ? calibration.high : calibration.low;
        bucket.read++; if (fixed) bucket.corrected++;
      }
    }
    if (isReviewed) {
      nReviewed++;
      if (docCorrections) docsCorrected++;
      if (f.Inv_Line_Items_Review?.by === "human") linesCorrected++;
      const first = [...(inv.validation?.decisions ?? [])].sort((a, b) => String(a.at).localeCompare(String(b.at)))[0];
      const h = (Date.parse(String(first?.at)) - Date.parse(String(inv.processed_at))) / 3600000;
      if (isFinite(h) && h >= 0) hours.push(h);
    }
    weeks.set(wk, w);
    vendors.set(vName, v);
  }

  hours.sort((a, b) => a - b);
  const median = hours.length ? (hours.length % 2 ? hours[(hours.length - 1) / 2] : (hours[hours.length / 2 - 1] + hours[hours.length / 2]) / 2) : null;

  return {
    docs, straight, stp: pct(straight, docs), held, waiting, reviewed: nReviewed,
    fieldsReviewed, corrected, confirmed,
    accuracy: fieldsReviewed ? 1 - corrected / fieldsReviewed : null,
    correctedRate: pct(corrected, fieldsReviewed),
    docsCorrected, linesCorrected, learned, learnedInvoices, learnedUndone,
    medianHoursToDecision: median,
    meanConfidence: confN ? confSum / confN : null,
    calibration,
    reasons: [...reasons.entries()].map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count),
    fields: [...fields.values()].map((s) => ({ ...s, rate: pct(s.corrected, s.read) }))
      .sort((a, b) => b.corrected - a.corrected || (b.rate ?? 0) - (a.rate ?? 0) || b.read - a.read),
    weeks: [...weeks.values()].map(({ confSum: cs, confN: cn, ...w }) => ({ ...w, stp: pct(w.straight, w.docs),
      accuracy: w.fields ? 1 - w.corrected / w.fields : null, meanConfidence: cn ? cs / cn : null }))
      .sort((a, b) => a.week.localeCompare(b.week)),
    vendors: [...vendors.values()].map((v) => ({ ...v, stp: pct(v.straight, v.docs) }))
      .sort((a, b) => b.docs - a.docs || a.vendor.localeCompare(b.vendor)),
  };
}
