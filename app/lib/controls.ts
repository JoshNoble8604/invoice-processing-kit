// What the review screen shows about the payment controls on one invoice: the approvals that
// still stand, and whether new or changed bank details have a call-back on record.
//
// FIN-API decides (decisionGate in lib/validation.js, run on every request); this only explains
// the state so a person knows what is needed before they press anything. tests/controls.test.ts
// checks these agree with the rules FIN-API runs.

import type { Invoice } from "./review";

export const PAYMENT_FIELDS = new Set(["Inv_Vendor_Name", "Inv_Invoice_Number", "Inv_Currency", "Inv_Subtotal", "Inv_Tax_Amount",
  "Inv_Total", "Inv_Balance_Due", "Inv_Amount_Paid", "Inv_Discount", "Inv_Shipping", "Inv_Bank_Name",
  "Inv_Bank_Account_Number", "Inv_Bank_IBAN", "Inv_Bank_Sort_Code", "Inv_Bank_Routing_Number", "Inv_Bank_SWIFT",
  "Inv_Remit_To_Address_Street", "Inv_Remit_To_Address_City", "Inv_Remit_To_Address_Region",
  "Inv_Remit_To_Address_Postal_Code", "Inv_Remit_To_Address_Country"]);
export const BANK_HOLDS = new Set(["BANK_DETAILS_CHANGED", "NEW_BANK_DETAILS"]);
const AMOUNT_HOLDS = new Set(["OVER_APPROVAL_LIMIT", "NO_APPROVAL_LIMIT"]);

export type Decision = { decision: string; by: string; at?: string; role?: string; note?: string; corrected?: string[];
  lines_corrected?: boolean; approval?: string; bank_ref?: string; phone?: string; contact?: string };

export function touchedPayment(d: Decision): boolean {
  return d.lines_corrected === true || (d.corrected ?? []).some((k) => PAYMENT_FIELDS.has(k));
}

/** Approvals not cancelled by a later change to who is paid or how much. */
export function standingApprovals(history: Decision[]): Decision[] {
  let list: Decision[] = [];
  for (const d of history) {
    if (touchedPayment(d)) list = [];
    if (d.decision === "approve") list.push(d);
  }
  return list;
}

/** The findings a decision is weighed against: as gateFindings in lib/validation.js. */
/** What the re-check after corrections works out again (RECHECK_SETTLES in lib/validation.js). */
const RECHECK_SETTLES = new Set(["MISSING_REQUIRED", "UNKNOWN_CURRENCY", "TAX_RATE_MISMATCH", "BAD_DATE", "VAT_CHECKSUM",
  "IBAN_CHECKSUM", "BAD_SORT_CODE", "ROUTING_CHECKSUM", "DUE_BEFORE_INVOICE", "DUE_DATE_IMPLAUSIBLE", "DUE_DATE_TERMS_MISMATCH",
  "DOES_NOT_ADD_UP", "SUSPECTED_MISREAD", "NOT_A_BILL"]);

export function currentFindings(inv: Invoice): string[] {
  const v = (inv.validation ?? {}) as any;
  const codes = (l: any) => (Array.isArray(l) ? l : []).map((e: any) => String(e?.code ?? "")).filter(Boolean);
  const read = codes(v.errors);
  // As gateFindings: a re-check keeps every finding of the read it cannot work out again;
  // a re-read from the app has already carried those forward.
  const ar = v.after_review && Array.isArray(v.after_review.errors) ? v.after_review : null;
  const out: string[] = !ar ? read
    : ar.reread ? codes(ar.errors)
    : [...codes(ar.errors), ...read.filter((c: string) => !RECHECK_SETTLES.has(c))];
  const f = inv.fields ?? {};
  if (Object.keys(f).some((k) => /^Inv_Bank_/.test(k) && f[k]?.by === "human") && !out.includes("NEW_BANK_DETAILS")) out.push("BANK_DETAILS_CHANGED");
  return [...new Set(out)];
}

export type ControlsView = {
  approvals: Decision[];
  /** The invoice carries new or changed bank details. */
  bankHold: boolean;
  /** The call-back on record for the details now on the invoice, if any. */
  callBack: Decision | null;
  /** Findings other than the amount: approving past them needs a reason. */
  needsReason: string[];
  /** People who changed who is paid or how much: none of them may approve. */
  correctedPayment: string[];
};

export function controlsView(inv: Invoice): ControlsView {
  const history = ((inv.validation?.decisions ?? []) as Decision[]);
  const findings = currentFindings(inv);
  const bankRef = String(inv.summary?.bank_ref ?? "");
  const callBack = bankRef ? [...history].reverse().find((d) => d.decision === "verify_bank" && d.bank_ref === bankRef) ?? null : null;
  return {
    approvals: standingApprovals(history),
    bankHold: findings.some((c) => BANK_HOLDS.has(c)),
    callBack,
    needsReason: findings.filter((c) => !AMOUNT_HOLDS.has(c)),
    correctedPayment: [...new Set(history.filter(touchedPayment).map((d) => d.by))],
  };
}

/** One line of the history, in words. */
export function describeDecision(d: Decision): string {
  switch (d.decision) {
    case "save": return "corrected";
    case "verify_bank": return `recorded a bank call-back${d.phone ? ` to ${d.phone}` : ""}${d.contact ? ` (${d.contact})` : ""}`;
    case "approve": return d.approval && d.approval !== "1 of 1" ? `approved (${d.approval})` : "approved";
    case "reject": return "rejected";
    default: return d.decision;
  }
}
