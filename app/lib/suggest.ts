// A correction reviewers keep making, offered on the next invoice from the same vendor.
//
// When reviewers have changed the same field from the same read value to the same new value
// on at least three invoices from one vendor ("Ankurage Patrel, LLC" -> "Ankurage Patrel and
// Associates, LLC"), the next invoice from that vendor that reads the old value gets the new
// one offered beside the field. It is only offered: a person clicks to use it and still
// approves or saves as usual, so the record says a person made the change.
//
// WHICH FIELDS. Only fields that name or address a party, and the payment terms. Never bank
// details, invoice numbers, amounts, dates, currency or tax numbers. A value that decides where
// money goes or how much must be read from the page every time: a suggestion there is how a
// changed bank account or a wrong total would come to look normal. FIELDS is an allowlist, so a
// field added to the read later is never suggested until someone decides it is safe.
//
// EVIDENCE. A correction counts once per invoice, from either place a person records one: a
// decision's corrections (fields_json keeps the read value as `was`, marked by: "human") and a
// check of the read (invoice_checks, a label that differs from what was read). A person who
// looked at the same read value and kept it counts against: checked as right, or approved
// without changing it. Auto-approved invoices count for nothing either way: nobody looked.
// Offered only when at least MIN_TIMES invoices agree and they outnumber everything that
// disagrees by more than three to one (3 for and 1 against is not enough; 4 and 1 is).

import { readValue, type Check } from "./checks";
import type { Invoice } from "./review";

export const MIN_TIMES = 3;

/** The fields a suggestion may fill. Party names, addresses and terms; nothing about the money. */
export const FIELDS = new Set([
  "Inv_Vendor_Name", "Inv_Bill_To", "Inv_Payment_Terms",
  ...["Vendor", "Bill_To", "Remit_To", "Ship_To"].flatMap((r) =>
    ["Street", "City", "Region", "Postal_Code", "Country"].map((p) => `Inv_${r}_Address_${p}`)),
]);

export type Suggestion = {
  field: string;
  /** The value as read on this invoice, which reviewers have changed before. */
  from: string;
  to: string;
  /** Invoices where a person made this change. */
  times: number;
  /** Invoices where a person kept the read value, or changed it to something else. */
  against: number;
  lastAt: string | null;
  files: string[];
};

const norm = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, " ").toLowerCase();
/** A vendor as read, compared loosely: case, spacing and punctuation do not make another vendor. */
const vendorKey = (v: unknown) => norm(v).replace(/[^a-z0-9]/g, "");

type Seen = { drive: string; file: string; outcome: "changed" | "kept"; to?: string; at: string | null };

/** What people did with each field's read value on one invoice. */
function observations(inv: Invoice, check: Check | undefined): Map<string, Seen> {
  const out = new Map<string, Seen>();
  const fields = (inv.fields ?? {}) as Record<string, any>;
  const decisions = inv.validation?.decisions ?? [];
  const lastDecision = decisions[decisions.length - 1];
  for (const k of FIELDS) {
    const f = fields[k];
    if (!f || typeof f !== "object") continue;
    const read = readValue(f);
    if (read === null || read === undefined || norm(read) === "") continue;
    const base = { drive: inv.drive_item_id, file: inv.file_name };
    // A decision's correction: the field now holds a person's value, the read one kept as `was`.
    if (f.by === "human" && norm(f.v) !== norm(read)) {
      const at = [...decisions].reverse().find((d) => (d.corrected ?? []).includes(k))?.at ?? lastDecision?.at ?? null;
      out.set(k, { ...base, outcome: "changed", to: String(f.v), at });
      continue;
    }
    // A check of the read: a label is the right value, 1 when the read was right.
    const label = check?.labels?.[k];
    if (typeof label === "string" && norm(label) !== norm(read)) {
      out.set(k, { ...base, outcome: "changed", to: label, at: check!.checked_at || null });
      continue;
    }
    // Approved by a person without changing it: they saw this value and let it stand. A
    // rejection says nothing about the fields.
    if (label === 1 || (lastDecision && inv.review_state === "approved")) {
      out.set(k, { ...base, outcome: "kept", at: check?.checked_at || lastDecision?.at || null });
    }
  }
  return out;
}

/**
 * Corrections to offer on this invoice: for each allowed field whose value is still as read,
 * the change people made to that same read value on this vendor's other invoices, if it is
 * consistent enough to offer.
 */
export function suggestionsFor(inv: Invoice, all: Invoice[], checks: Map<string, Check> = new Map()): Suggestion[] {
  const fields = (inv.fields ?? {}) as Record<string, any>;
  const myVendor = vendorKey(readValue(fields.Inv_Vendor_Name));
  if (!myVendor) return [];
  const others = all.filter((o) => o.drive_item_id !== inv.drive_item_id && o.review_state !== "withdrawn"
    && vendorKey(readValue((o.fields as any)?.Inv_Vendor_Name)) === myVendor);
  const seen = others.map((o) => observations(o, checks.get(o.drive_item_id)));

  const out: Suggestion[] = [];
  for (const k of FIELDS) {
    const f = fields[k];
    // Only a value still as read: one a person already changed here is theirs.
    if (!f || typeof f !== "object" || f.by === "human") continue;
    const from = norm(f.v);
    if (!from) continue;
    const same = seen.map((m, i) => ({ s: m.get(k), o: others[i] }))
      .filter((x): x is { s: Seen; o: Invoice } => !!x.s && norm(readValue((x.o.fields as any)?.[k])) === from);
    const byTarget = new Map<string, Seen[]>();
    for (const { s } of same) if (s.outcome === "changed") {
      const t = norm(s.to);
      byTarget.set(t, [...(byTarget.get(t) ?? []), s]);
    }
    let best: Seen[] = [];
    for (const list of byTarget.values()) if (list.length > best.length) best = list;
    if (best.length < MIN_TIMES) continue;
    const against = same.length - best.length;
    if (against > 0 && best.length <= 3 * against) continue;
    // The newest spelling people typed, as they typed it.
    const ordered = [...best].sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? "")));
    out.push({ field: k, from: String(f.v), to: String(ordered[0].to), times: best.length, against,
      lastAt: ordered[0].at, files: ordered.map((s) => s.file) });
  }
  return out;
}
