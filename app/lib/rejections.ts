import type { Invoice } from "./review";

// Rejecting an invoice: a hard stop, never a dead end. FIN-API decides and keeps the rejection on
// the invoice (validation.rejection, REJECT_REASONS in lib/validation.js); this mirrors the list for
// the screens, and tests/rejections.test.ts holds the two copies equal.
//
// Every rejection gives a reason below and a note, goes to the person the Approval policy names for
// that reason (otherwise any manager, or any admin for an admin's reason) and stays open until they
// resolve it with what was done. FIN-REJECT drafts the follow-up; a person sends it.

export type RejectCode =
  | "po_missing" | "po_mismatch" | "math" | "wrong_entity" | "duplicate" | "bank_details"
  | "vendor_setup" | "tax_details" | "not_received" | "not_invoice" | "read_wrong" | "split" | "other";

export type RejectReason = {
  code: RejectCode;
  label: string;
  about: string;
  next: string;
  owner_role: "approver" | "admin";
  agent: string | null;
  extraction: boolean;
  /** Recorded by the app (a split), never chosen in the reject form, and settled when made. */
  closes?: boolean;
};

export const REJECT_REASONS: RejectReason[] = [
  { code: "po_missing", label: "No PO number, or the PO is not found", about: "The invoice gives no purchase order, or NetSuite has no PO with that number.",
    next: "Get the PO number from the vendor (or the requester), then upload the corrected invoice.", owner_role: "approver", agent: "request_po", extraction: false },
  { code: "po_mismatch", label: "Lines do not match the PO or receipt", about: "Quantities, prices or items differ from the purchase order or what was received.",
    next: "Ask the vendor for a corrected invoice that matches the PO, listing the differences.", owner_role: "approver", agent: "request_corrected_lines", extraction: false },
  { code: "math", label: "Does not add up", about: "The lines, tax or total do not add up as printed.",
    next: "Ask the vendor for a corrected invoice.", owner_role: "approver", agent: "request_corrected_totals", extraction: false },
  { code: "wrong_entity", label: "Not addressed to us", about: "Billed to another company or the wrong entity of ours.",
    next: "Ask the vendor to reissue it to the right entity.", owner_role: "approver", agent: "request_reissue", extraction: false },
  { code: "duplicate", label: "Duplicate of an invoice paid or on file", about: "The same invoice has been received, approved or paid before.",
    next: "Tell the vendor it is a duplicate of the earlier invoice; nothing is paid.", owner_role: "approver", agent: "notify_duplicate", extraction: false },
  { code: "bank_details", label: "Bank details changed or unverified", about: "The bank details are new or differ from those on file and have not been confirmed.",
    next: "Call the vendor on a number already on file (never one on this invoice) to confirm the details. Never use the new details to contact them.", owner_role: "approver", agent: "internal_callback", extraction: false },
  { code: "vendor_setup", label: "Vendor not set up or not approved", about: "The vendor is not in NetSuite, is inactive, or has not been approved.",
    next: "Send to vendor management to set up or approve the vendor, then reopen with the PDF.", owner_role: "approver", agent: "vendor_management", extraction: false },
  { code: "tax_details", label: "Missing tax ID or tax details", about: "A required tax ID, VAT number or tax breakdown is missing.",
    next: "Ask the vendor for an invoice with the tax details.", owner_role: "approver", agent: "request_tax_details", extraction: false },
  { code: "not_received", label: "Services not received or disputed", about: "What is billed was not received, or the requester disputes it.",
    next: "Ask the requester or budget owner to confirm what was received.", owner_role: "approver", agent: "confirm_receipt", extraction: false },
  { code: "not_invoice", label: "Not an invoice", about: "A statement, quote, receipt or other document with nothing to pay.",
    next: "File it where it belongs; nothing to pay.", owner_role: "approver", agent: null, extraction: false },
  { code: "read_wrong", label: "The read is too wrong to correct", about: "So many values are wrong that correcting it by hand is not worth it.",
    next: "Logged for improving the read. Read it again once it is improved, or key it by hand.", owner_role: "admin", agent: null, extraction: true },
  { code: "split", label: "Split into separate invoices", about: "The PDF held more than one invoice; each part is read on its own.",
    next: "Nothing: each part is in the queue as its own invoice.", owner_role: "approver", agent: null, extraction: false, closes: true },
  { code: "other", label: "Something else", about: "Say what in the note.", next: "Read the note and decide.", owner_role: "approver", agent: null, extraction: false },
];

export const REJECT_CODES = REJECT_REASONS.map((r) => r.code) as [RejectCode, ...RejectCode[]];
export const MIN_NOTE = 10;
export const reasonOf = (code: string | undefined): RejectReason =>
  REJECT_REASONS.find((r) => r.code === code) ?? REJECT_REASONS[REJECT_REASONS.length - 1];

/** The rejection FIN-API keeps on the invoice. */
export type Rejection = {
  id: string; code: RejectCode; label?: string; note: string; by: string; at: string;
  owner: string; owner_role: "approver" | "admin"; status: "open" | "resolved" | "withdrawn";
  extraction?: boolean; agent?: string | null;
  resolved_by?: string; resolved_at?: string; resolution?: string;
};

/** The agent's draft, kept in the app (KV) and in invoice_events. */
export type Draft = { ok: boolean; at: string; subject?: string; body?: string; to_hint?: string; message?: string };

export const rejectionOf = (inv: Pick<Invoice, "validation">): Rejection | null => {
  const r = (inv.validation as any)?.rejection;
  return r && typeof r === "object" && r.code ? (r as Rejection) : null;
};

/** May this person resolve it? Its owner, any admin, or (no owner named) any manager. As mayResolveRejection. */
export function mayResolve(r: Rejection, user: string, role: string): boolean {
  if (!user) return false;
  if (role === "admin") return true;
  if (r.owner) return r.owner === user;
  return r.owner_role === "approver" && role === "approver";
}

/** Who it goes to, in words. */
export function ownerText(r: Pick<Rejection, "owner" | "owner_role">, names: Record<string, string> = {}): string {
  return r.owner ? names[r.owner] || r.owner : r.owner_role === "admin" ? "any admin" : "any manager";
}

/** Open rejections this person handles (or, for an admin, every open one), oldest first. */
export function rejectionsFor(list: Invoice[], user: string, role: string): Invoice[] {
  return list.filter((i) => { const r = rejectionOf(i); return !!r && r.status === "open" && mayResolve(r, user, role); })
    .sort((a, b) => (rejectionOf(a)!.at).localeCompare(rejectionOf(b)!.at));
}

/** Rejections counted by reason, most first. */
export function countByReason(list: Invoice[]): Array<{ code: RejectCode; label: string; n: number; open: number }> {
  const m = new Map<RejectCode, { n: number; open: number }>();
  for (const i of list) {
    const r = rejectionOf(i); if (!r) continue;
    const c = m.get(r.code) ?? { n: 0, open: 0 };
    c.n++; if (r.status === "open") c.open++;
    m.set(r.code, c);
  }
  return [...m.entries()].map(([code, c]) => ({ code, label: reasonOf(code).label, ...c })).sort((a, b) => b.n - a.n);
}

/** One CSV of every rejection, for the people improving the read. Cells that could run as a formula are quoted. */
export function rejectionsCsv(list: Invoice[], names: Record<string, string> = {}): string {
  const cell = (v: unknown) => {
    let s = String(v ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const who = (id?: string) => (id ? names[id] || id : "");
  const head = ["rejected_at", "file", "vendor", "invoice_number", "reason", "about_the_read", "note", "rejected_by", "owner", "status", "resolution", "resolved_by", "resolved_at"];
  const rows = list.flatMap((i) => {
    const r = rejectionOf(i); if (!r) return [];
    return [[r.at, i.file_name, i.summary?.vendor_name ?? "", i.summary?.invoice_number ?? "", reasonOf(r.code).label, reasonOf(r.code).extraction ? "yes" : "",
      r.note, who(r.by), ownerText(r, names), r.status, r.resolution ?? "", who(r.resolved_by), r.resolved_at ?? ""]];
  });
  return [head, ...rows].map((r) => r.map(cell).join(",")).join("\n") + "\n";
}

// Encoded: KV folds / : ? in a key, so a raw id could name another invoice's slot. SharePoint ids
// are letters and digits, so kept drafts keep their keys.
export const draftKey = (driveItemId: string, rejectionId: string) => `rejdraft:${encodeURIComponent(driveItemId)}:${rejectionId}`;
