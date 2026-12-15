// What the review screens need to know about an invoice, worked out once and tested.
// Shared by the browser (app/) and nothing server-side reads it, so it stays dependency-free.

export type FieldValue = { v: unknown; c: number | null; by?: string; was?: unknown;
  /** Where it was printed, in fractions of the page; absent when it could not be found. */
  b?: { page: number; left: number; top: number; width: number; height: number } };
export type Finding = { field?: string; code?: string; message?: string; value?: string };

/** What NetSuite held for an invoice when it was read (applyNetsuiteFindings in lib/validation.js). */
export type NetsuiteSnapshot = {
  po_number: string | null;
  po: { id: string; number: string; status: string; vendor_id: string | null; vendor: string | null; currency: string | null;
    total: number; billed: number; remaining: number;
    /** [item, memo, quantity, rate, amount, quantity billed, PO line number] */
    lines: Array<[string, string, number | null, number | null, number, number | null, (number | null)?]>; lines_total: number; also: boolean } | null;
  vendor: { id: string; name: string | null; currency: string | null; terms: string | null; inactive: boolean } | null;
  /** The vendor bill FIN-NSB made when the invoice was approved, or why it made none. */
  bill?: NetsuiteBill | null;
};

export type NetsuiteBill = { id?: string; number?: string | null; ref?: string | null; status?: string | null; total?: number | null;
  error?: string; skipped?: boolean; at?: string;
  /** From FIN-NSPAY, hourly. */ paid?: boolean; paid_at?: string; missing?: boolean; checked_at?: string };

/** Where a NetSuite record opens. Set your NetSuite account id here. */
export const NETSUITE_APP = "https://<netsuite account id>.app.netsuite.com";
export const netsuiteBillUrl = (id: string) => `${NETSUITE_APP}/app/accounting/transactions/vendbill.nl?id=${encodeURIComponent(id)}`;

export type Invoice = {
  row_id: string;
  drive_item_id: string;
  file_name: string;
  doc_type?: string | null;
  summary: Record<string, any> | null;
  fields: Record<string, any> | null;
  validation: { errors?: Finding[]; warnings?: Finding[]; low_confidence_fields?: Array<{ field: string; confidence: number; required?: boolean }>;
    review_reason?: string | null; decisions?: Array<{ decision: string; by: string; at: string; note?: string; corrected?: string[] }>;
    netsuite?: NetsuiteSnapshot | null;
    /** Where each document starts, when FIN-P found several in one PDF (SEVERAL_DOCUMENTS). */
    split?: Array<{ from: number; to: number; number?: string | null }> } | null;
  review_state: string | null;
  processed_at: string | null;
  ledger: { status?: string; route?: string; note?: string; claimed_at?: string } | null;
  parse_error?: boolean;
};

export type InFlight = { drive_item_id: string; file_name: string; status: string; claimed_at?: string; note?: string };

/** Review floor, matching the pipeline's default. */
export const REVIEW_FLOOR = 0.85;

/** The buckets a reviewer works in. */
export type Bucket = "needs_review" | "needs_approval" | "approved" | "filed" | "rejected";

/** Holds that are policy about the amount, not doubt about the document or how it was read. */
const POLICY = new Set(["OVER_APPROVAL_LIMIT", "NO_APPROVAL_LIMIT"]);

/**
 * Held only because of the amount: every field read cleanly and nothing else was found, so a
 * person approves the spend rather than checks the read.
 */
export function onlyNeedsApproval(inv: Invoice): boolean {
  const errors = inv.validation?.errors ?? [];
  if (!errors.length || !errors.every((e) => POLICY.has(e.code ?? ""))) return false;
  return !(inv.validation?.low_confidence_fields ?? []).some((l) => l.required);
}

export function bucketOf(inv: Invoice): Bucket {
  const s = inv.review_state;
  if (s === "pending") return onlyNeedsApproval(inv) ? "needs_approval" : "needs_review";
  // One approval of two is recorded; the second person works it from the same tab.
  if (s === "awaiting_approval") return "needs_approval";
  if (s === "rejected") return "rejected";
  if (inv.summary?.payable === false) return "filed";
  return "approved"; // auto_approved and approved
}

/**
 * The findings a person must weigh, most costly first. A finding against what is already on
 * file (pay twice, pay a paid bill, pay a changed account) outranks a sum that does not add up,
 * which outranks a size or date hold.
 */
const SEVERITY: Record<string, number> = {
  NOT_A_BILL: 0, SEVERAL_DOCUMENTS: 0, BANK_DETAILS_CHANGED: 0, DUPLICATE_INVOICE: 1, POSSIBLE_DUPLICATE: 1, ALREADY_PAID: 2, VENDOR_IS_CUSTOMER: 3, BILLED_TO_OTHER_COMPANY: 3,
  IBAN_CHECKSUM: 4, ROUTING_CHECKSUM: 4, VAT_CHECKSUM: 4, BAD_SORT_CODE: 4,
  DOES_NOT_ADD_UP: 5, SUSPECTED_MISREAD: 5, TAX_RATE_MISMATCH: 5,
  DUE_DATE_IMPLAUSIBLE: 6, DUE_BEFORE_INVOICE: 6, OVER_APPROVAL_LIMIT: 7,
  MISSING_REQUIRED: 8, BAD_DATE: 8, UNKNOWN_CURRENCY: 8, PARSE_ERROR: 9,
};

/**
 * Bill To as the name it is addressed to. Invoices read before the pipeline trimmed it (billToName
 * in the Pharma rules) carry the whole address block: "Sam Lee, Northwind Traders, 14 Example
 * Wharf, Sampleford". The name is what comes before the bill-to street.
 */
export function billToName(billTo: unknown, street: unknown): string {
  const b = String(billTo ?? ""), st = String(street ?? "").trim();
  if (!b || !st) return b;
  const at = b.toLowerCase().indexOf(st.toLowerCase());
  if (at <= 0) return b;
  return b.slice(0, at).replace(/[\s,;\n]+$/, "").trim() || b;
}

/** The fields that hold an amount of money, shown with two decimals as they are printed. */
export const MONEY_FIELDS = new Set(["Inv_Subtotal", "Inv_Discount", "Inv_Tax_Amount", "Inv_Shipping", "Inv_Total",
  "Inv_Amount_Paid", "Inv_Balance_Due"]);

/** A field's value as the panel shows it: an amount as printed (385.6 is "385.60"), anything else as stored. */
export function fieldText(k: string, v: unknown): string {
  if (MONEY_FIELDS.has(k)) {
    const n = typeof v === "number" ? v : typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN;
    if (isFinite(n)) return n.toFixed(2);
  }
  return String(v ?? "");
}

export function findings(inv: Invoice): Finding[] {
  return [...(inv.validation?.errors ?? [])]
    .sort((a, b) => (SEVERITY[a.code ?? ""] ?? 9) - (SEVERITY[b.code ?? ""] ?? 9));
}

/** One line for the queue: why this one stopped, or what happened to it. */
export function whyLine(inv: Invoice): { text: string; tone: "red" | "amber" | "" } {
  if (inv.parse_error) return { text: "Record could not be read", tone: "red" };
  const f = findings(inv);
  if (f.length) {
    const top = f[0];
    const money = ["BANK_DETAILS_CHANGED", "DUPLICATE_INVOICE", "POSSIBLE_DUPLICATE", "ALREADY_PAID"].includes(top.code ?? "");
    return { text: (top.message ?? top.code ?? "Held") + (f.length > 1 ? ` (+${f.length - 1} more)` : ""), tone: money ? "red" : "amber" };
  }
  const low = (inv.validation?.low_confidence_fields ?? []).filter((l) => l.required);
  if (low.length) return { text: `Low read confidence on ${low.map((l) => label(l.field)).join(", ")}`, tone: "amber" };
  if (inv.review_state === "rejected") return { text: "Rejected", tone: "" };
  if (inv.summary?.payable === false) return { text: "Filed — nothing to pay", tone: "" };
  if (inv.review_state === "approved") return { text: "Approved by a reviewer", tone: "" };
  return { text: "Approved automatically", tone: "" };
}

/** Inside an address section the role is already in the heading: "Inv_Vendor_Address_Postal_Code" reads "Postal code". */
export function shortLabel(field: string): string {
  const m = /_Address_(.+)$/.exec(String(field || ""));
  if (!m) return label(field);
  const part = m[1].replace(/_/g, " ").toLowerCase();
  return part.charAt(0).toUpperCase() + part.slice(1);
}

/** "2021-12-31" as "31 Dec 2021", to sit beside the date as printed. */
export function longDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

export const DATE_FIELDS = new Set(["Inv_Invoice_Date", "Inv_Due_Date"]);

/** The currencies a reviewer picks from; the code is what the pipeline checks limits and totals in. */
export const CURRENCY_CODES = ["USD", "EUR", "GBP", "CAD", "AUD", "NZD", "CHF", "JPY", "SEK", "NOK", "DKK", "SGD", "HKD", "INR", "MXN", "BRL", "ZAR", "AED", "PLN", "CNY"];

/** Field names arrive as Inv_Bank_IBAN; people read "Bank IBAN", or the name an admin gave it. */
export function label(field: string): string {
  const line = /^line:(\d+)(?::(description|quantity|unit_price|amount))?$/.exec(String(field || ""));
  if (line) return `Line ${Number(line[1]) + 1}${line[2] ? ` ${line[2].replace("_", " ")}` : ""}`;
  const named = FIELD_LABELS.get(String(field || ""));
  if (named) return named;
  return String(field || "").replace(/^(Inv|Custom)_/, "").replace(/_/g, " ");
}

/* ---- Field settings: names, hidden fields and custom fields an admin set (the Fields page) ---- */

export type CustomFieldDef = { key: string; label: string; type: "text" | "number" | "date"; required: boolean; guide: string };
/** The Rules page's settings, kept in the same versioned document as the fields. */
export type RulesSettings = { limits?: Record<string, number>; own_company_names?: string[]; warn_only?: string[]; netsuite?: "hold" | "warn" | "off" };
export type FieldSettings = { fields: Record<string, { label?: string; hidden?: boolean; guide?: string }>; custom: CustomFieldDef[]; rules?: RulesSettings };

/** Stored field name -> the label an admin gave it, or a custom field's name. */
const FIELD_LABELS = new Map<string, string>();
/** The built-in groups as shipped, before any field is hidden or added. */
const BASE_GROUPS: Array<{ title: string; keys: string[] }> = [];
export const CUSTOM_GROUP = "Your fields";

/**
 * Apply the field settings to the labels and groups the detail view uses. Hidden fields leave
 * their group; custom fields get a group of their own. FIELD_GROUPS is changed in place, so
 * every importer sees it.
 */
export function applyFieldSettings(settings: FieldSettings | null | undefined): void {
  if (!BASE_GROUPS.length) FIELD_GROUPS.forEach((g) => BASE_GROUPS.push({ title: g.title, keys: [...g.keys] }));
  FIELD_LABELS.clear();
  const s = settings ?? { fields: {}, custom: [] };
  const hidden = new Set<string>();
  Object.entries(s.fields ?? {}).forEach(([name, o]) => {
    const stored = STORED[name];
    if (!stored) return;
    if (o.label) FIELD_LABELS.set(stored, o.label);
    if (o.hidden) hidden.add(stored);
  });
  (s.custom ?? []).forEach((c) => FIELD_LABELS.set(`Custom_${c.key}`, c.label));
  const groups = BASE_GROUPS.map((g) => ({ title: g.title, keys: g.keys.filter((k) => !hidden.has(k)) })).filter((g) => g.keys.length);
  if (s.custom?.length) groups.splice(1, 0, { title: CUSTOM_GROUP, keys: s.custom.map((c) => `Custom_${c.key}`) });
  FIELD_GROUPS.splice(0, FIELD_GROUPS.length, ...groups);
}


/** An amount in its own currency. Never converted. */
export function money(n: unknown, currency?: string | null): string {
  if (typeof n !== "number" || !isFinite(n)) return "—";
  if (currency) {
    try { return n.toLocaleString("en-US", { style: "currency", currency }); } catch { /* unknown code */ }
    return `${currency} ${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Open to pay, by currency — amounts in different currencies are never added together. */
export function openByCurrency(invoices: Invoice[]): Array<{ currency: string; total: number; count: number }> {
  const m = new Map<string, { total: number; count: number }>();
  for (const inv of invoices) {
    const s = inv.summary;
    if (!s || s.payable === false || inv.review_state === "rejected") continue;
    const amount = typeof s.balance_due === "number" && s.balance_due > 0 ? s.balance_due : s.total;
    if (typeof amount !== "number") continue;
    const c = s.currency || "—";
    const cur = m.get(c) ?? { total: 0, count: 0 };
    m.set(c, { total: Math.round((cur.total + amount) * 100) / 100, count: cur.count + 1 });
  }
  return [...m.entries()].map(([currency, v]) => ({ currency, ...v })).sort((a, b) => b.count - a.count);
}

export type Stats = { total: number; needs_review: number; needs_approval: number; approved: number; filed: number; rejected: number;
  touchless_pct: number | null; held_money: number };

export function stats(invoices: Invoice[]): Stats {
  const by = { needs_review: 0, needs_approval: 0, approved: 0, filed: 0, rejected: 0 };
  let auto = 0, held = 0;
  for (const inv of invoices) {
    by[bucketOf(inv)]++;
    if (inv.review_state === "auto_approved") auto++;
    if ((inv.validation?.errors ?? []).some((e) => ["DUPLICATE_INVOICE", "ALREADY_PAID", "BANK_DETAILS_CHANGED"].includes(e.code ?? ""))) held++;
  }
  return { total: invoices.length, ...by, touchless_pct: invoices.length ? Math.round((auto / invoices.length) * 100) : null, held_money: held };
}

/** Field groups for the detail view, in the order a reviewer checks them. */
export const FIELD_GROUPS: Array<{ title: string; keys: string[] }> = [
  { title: "Bill", keys: ["Inv_Vendor_Name", "Inv_Invoice_Number", "Inv_Invoice_Date", "Inv_Due_Date", "Inv_Payment_Terms", "Inv_PO_Number", "Inv_Bill_To"] },
  { title: "Amounts", keys: ["Inv_Currency", "Inv_Subtotal", "Inv_Discount", "Inv_Tax_Rate", "Inv_Tax_Amount", "Inv_Shipping", "Inv_Total", "Inv_Amount_Paid", "Inv_Balance_Due"] },
  { title: "Pay to", keys: ["Inv_Vendor_VAT_Number", "Inv_Vendor_Tax_ID", "Inv_Bank_Name", "Inv_Bank_Account_Number", "Inv_Bank_Sort_Code", "Inv_Bank_Routing_Number", "Inv_Bank_IBAN", "Inv_Bank_SWIFT"] },
  { title: "Vendor address", keys: ["Inv_Vendor_Address_Street", "Inv_Vendor_Address_City", "Inv_Vendor_Address_Region", "Inv_Vendor_Address_Postal_Code", "Inv_Vendor_Address_Country"] },
  { title: "Bill-to address", keys: ["Inv_Bill_To_Address_Street", "Inv_Bill_To_Address_City", "Inv_Bill_To_Address_Region", "Inv_Bill_To_Address_Postal_Code", "Inv_Bill_To_Address_Country"] },
  { title: "Remit-to address", keys: ["Inv_Remit_To_Address_Street", "Inv_Remit_To_Address_City", "Inv_Remit_To_Address_Region", "Inv_Remit_To_Address_Postal_Code", "Inv_Remit_To_Address_Country"] },
  { title: "Ship-to address", keys: ["Inv_Ship_To_Address_Street", "Inv_Ship_To_Address_City", "Inv_Ship_To_Address_Region", "Inv_Ship_To_Address_Postal_Code", "Inv_Ship_To_Address_Country"] },
];

/** The extraction's field names and the stored ones, as lib/validation.js INVOICE_FIELDS has them. */
const STORED: Record<string, string> = {
  vendor_name: "Inv_Vendor_Name", invoice_number: "Inv_Invoice_Number", invoice_date: "Inv_Invoice_Date",
  due_date: "Inv_Due_Date", payment_terms: "Inv_Payment_Terms", po_number: "Inv_PO_Number",
  bill_to: "Inv_Bill_To", currency: "Inv_Currency", subtotal: "Inv_Subtotal", discount: "Inv_Discount",
  tax_rate: "Inv_Tax_Rate", tax_amount: "Inv_Tax_Amount", shipping: "Inv_Shipping", total: "Inv_Total",
  amount_paid: "Inv_Amount_Paid", balance_due: "Inv_Balance_Due", vendor_vat_number: "Inv_Vendor_VAT_Number",
  vendor_tax_id: "Inv_Vendor_Tax_ID", bank_name: "Inv_Bank_Name", bank_account_number: "Inv_Bank_Account_Number",
  bank_sort_code: "Inv_Bank_Sort_Code", bank_routing_number: "Inv_Bank_Routing_Number", bank_iban: "Inv_Bank_IBAN",
  bank_swift: "Inv_Bank_SWIFT",
  vendor_address_street: "Inv_Vendor_Address_Street",
  vendor_address_city: "Inv_Vendor_Address_City",
  vendor_address_region: "Inv_Vendor_Address_Region",
  vendor_address_postal_code: "Inv_Vendor_Address_Postal_Code",
  vendor_address_country: "Inv_Vendor_Address_Country",
  bill_to_address_street: "Inv_Bill_To_Address_Street",
  bill_to_address_city: "Inv_Bill_To_Address_City",
  bill_to_address_region: "Inv_Bill_To_Address_Region",
  bill_to_address_postal_code: "Inv_Bill_To_Address_Postal_Code",
  bill_to_address_country: "Inv_Bill_To_Address_Country",
  remit_to_address_street: "Inv_Remit_To_Address_Street",
  remit_to_address_city: "Inv_Remit_To_Address_City",
  remit_to_address_region: "Inv_Remit_To_Address_Region",
  remit_to_address_postal_code: "Inv_Remit_To_Address_Postal_Code",
  remit_to_address_country: "Inv_Remit_To_Address_Country",
  ship_to_address_street: "Inv_Ship_To_Address_Street",
  ship_to_address_city: "Inv_Ship_To_Address_City",
  ship_to_address_region: "Inv_Ship_To_Address_Region",
  ship_to_address_postal_code: "Inv_Ship_To_Address_Postal_Code",
  ship_to_address_country: "Inv_Ship_To_Address_Country",
};
const BANK = ["Inv_Bank_Name", "Inv_Bank_Account_Number", "Inv_Bank_Sort_Code", "Inv_Bank_Routing_Number", "Inv_Bank_IBAN", "Inv_Bank_SWIFT"];

/**
 * Which fields a finding points at, so the detail view can mark them red. Every field a finding
 * about the read names (not a duplicate or a payment on file, which are about the document); the whole of "Pay to" for a finding about the bank details; the vendor's own name for
 * a finding about who the vendor is. Low read confidence is not here: that is amber, from the
 * field's own confidence, so red means "a check failed" and nothing else.
 */
// Findings about the whole document, not about how a field was read: the field they name is
// right, and the banner at the top already says what is wrong.
// The approval limit is policy about the amount, not doubt about how it was read.
const ABOUT_THE_DOCUMENT = new Set(["DUPLICATE_INVOICE", "POSSIBLE_DUPLICATE", "BILLED_TO_OTHER_COMPANY", "ALREADY_PAID", "PARTLY_PAID", "CREDIT_NOTE_ON_FILE",
  "OVER_APPROVAL_LIMIT", "NO_APPROVAL_LIMIT", "NOT_A_BILL", "SEVERAL_DOCUMENTS"]);

// Findings that doubt the reading of a field, so a person can confirm the value is right.
const ABOUT_THE_READ = new Set(["NOT_ON_PAGE", "SUSPECTED_MISREAD", "DOES_NOT_ADD_UP"]);

/**
 * Red fields a reviewer may confirm as read correctly: the finding doubts the reading itself.
 * Bank fields are left out, so confirming a value is never mistaken for checking bank details
 * with the vendor.
 */
export function confirmableFlags(inv: Invoice): Set<string> {
  const out = new Set<string>();
  for (const f of inv.validation?.errors ?? []) {
    const k = STORED[String(f.field ?? "")];
    if (k && ABOUT_THE_READ.has(f.code ?? "") && !BANK.includes(k)) out.add(k);
  }
  return out;
}

export function flaggedFields(inv: Invoice): Set<string> {
  const out = new Set<string>();
  for (const f of inv.validation?.errors ?? []) {
    if (ABOUT_THE_DOCUMENT.has(f.code ?? "")) continue;
    const field = String(f.field ?? "");
    if (STORED[field]) out.add(STORED[field]);
    if (field === "bank_details" || f.code === "BANK_DETAILS_CHANGED" || f.code === "NEW_BANK_DETAILS") BANK.forEach((k) => out.add(k));
  }
  return out;
}

/** Whether a finding is about the line items: the lines do not add up to the printed totals. */
export function linesFlagged(inv: Invoice): boolean {
  // A reviewer who corrected the lines has settled what they say.
  if ((inv.fields as any)?.Inv_Line_Items_Review?.by === "human") return false;
  return (inv.validation?.errors ?? []).some((f) => String(f.field ?? "").startsWith("line_items")
    || ((f.code === "DOES_NOT_ADD_UP" || f.code === "SUSPECTED_MISREAD") && (f.field === "subtotal" || f.field === "total")));
}

/**
 * Held for a person because the read itself is in doubt: a field that decides the payment was
 * read below the floor, could not be found on the page, or a total looks misread. The queue's
 * "Low confidence" tab.
 */
export function heldForConfidence(inv: Invoice): boolean {
  if (bucketOf(inv) !== "needs_review") return false;
  if ((inv.validation?.low_confidence_fields ?? []).some((l) => l.required)) return true;
  return (inv.validation?.errors ?? []).some((f) => f.code === "NOT_ON_PAGE" || f.code === "SUSPECTED_MISREAD" || f.code === "NO_PAGE_TEXT");
}

/** The queue's reason on the Low confidence tab: what about the read is in doubt. */
export function confidenceLine(inv: Invoice): { text: string; tone: "amber" } {
  const low = (inv.validation?.low_confidence_fields ?? []).filter((l) => l.required);
  const missing = (inv.validation?.errors ?? []).filter((f) => f.code === "NOT_ON_PAGE").map((f) => label(STORED[String(f.field)] ?? String(f.field)));
  const parts: string[] = [];
  if (low.length) parts.push(`Read below ${Math.round(REVIEW_FLOOR * 100)}%: ${low.map((l) => `${label(STORED[l.field] ?? l.field)} ${Math.round(l.confidence * 100)}%`).join(", ")}`);
  if (missing.length) parts.push(`Not found on the page: ${missing.join(", ")}`);
  if ((inv.validation?.errors ?? []).some((f) => f.code === "SUSPECTED_MISREAD")) parts.push("A total looks misread");
  if ((inv.validation?.errors ?? []).some((f) => f.code === "NO_PAGE_TEXT")) parts.push("No readable text on the page");
  return { text: parts.join(" · ") || "Low read confidence", tone: "amber" };
}

/** Rows taken out of the queue (test copies): kept in the table, never shown. */
export const isWithdrawn = (inv: Invoice) => inv.review_state === "withdrawn";

// Which field a hold about the document or the amount is about. Shown in its own colour, not
// red: the value was read correctly, and the question is what to do with it.
const POLICY_FIELD: Record<string, string> = {
  OVER_APPROVAL_LIMIT: "Inv_Total", NO_APPROVAL_LIMIT: "Inv_Currency",
  DUPLICATE_INVOICE: "Inv_Invoice_Number", ALREADY_PAID: "Inv_Invoice_Number", PARTLY_PAID: "Inv_Invoice_Number",
  CREDIT_NOTE_ON_FILE: "Inv_Invoice_Number", POSSIBLE_DUPLICATE: "Inv_Invoice_Number", BILLED_TO_OTHER_COMPANY: "Inv_Bill_To",
};

export function policyFields(inv: Invoice): Set<string> {
  const red = flaggedFields(inv), out = new Set<string>();
  for (const e of inv.validation?.errors ?? []) {
    const k = POLICY_FIELD[e.code ?? ""];
    if (k && !red.has(k)) out.add(k);
  }
  return out;
}

/** The invoices and receipts on file that a duplicate or paid finding is about. */
export function matchesOnFile(inv: Invoice, all: Invoice[]): Invoice[] {
  const errs = (inv.validation?.errors ?? []).filter((e) => ["DUPLICATE_INVOICE", "POSSIBLE_DUPLICATE", "ALREADY_PAID", "PARTLY_PAID"].includes(e.code ?? ""));
  if (!errs.length) return [];
  const key = inv.summary?.invoice_key;
  const text = errs.map((e) => e.message ?? "").join(" ");
  return all.filter((o) => o.drive_item_id !== inv.drive_item_id && !isWithdrawn(o)
    && ((key && o.summary?.invoice_key === key) || (o.file_name && text.includes(o.file_name))));
}

/** What the reviewer should do about this invoice, in one sentence. */
export function nextStep(inv: Invoice): string | null {
  if (inv.review_state === "awaiting_approval") return "One approval is recorded. A second, different approver must approve it, one of the two an admin; or reject it.";
  if (inv.review_state !== "pending") return null;
  const codes = new Set((inv.validation?.errors ?? []).map((e) => e.code ?? ""));
  const s = inv.summary ?? {};
  const amount = `${money(s.total, s.currency)}${s.vendor_name ? ` with ${s.vendor_name}` : ""}`;
  if (codes.has("NOT_A_BILL")) return "Reject it, or correct the kind if it is a bill.";
  if (codes.has("BANK_DETAILS_CHANGED") || codes.has("NEW_BANK_DETAILS")) return "Call the vendor back on a number you already hold (never one on the invoice) and record the call below; someone other than the approver must make it.";
  if (codes.has("NEW_VENDOR")) return "First bill from this vendor. Check they are a real supplier someone here buys from (a contract, a PO or the person who ordered) before approving; later bills from them then flow on their own.";
  if (codes.has("DUPLICATE_INVOICE")) return "Compare it with the invoice on file below. If it is the same bill, reject it as a duplicate; approve only if it is a separate charge.";
  if (codes.has("POSSIBLE_DUPLICATE")) return "Same vendor and amount as an invoice on file, under a number that reads differently. Compare them below; reject it if it is the same bill.";
  if (codes.has("BILLED_TO_OTHER_COMPANY")) return "It is addressed to another company. Reject it unless it was meant for us, and if so add that name to own_company_names.";
  if (codes.has("ALREADY_PAID")) return "A receipt on file says this was paid. Reject it unless the receipt is for a different bill.";
  if (onlyNeedsApproval(inv)) return codes.has("NO_APPROVAL_LIMIT")
    ? `Read cleanly. No limit is set for ${s.currency ?? "this currency"}: approve if this ${amount} is expected, otherwise reject.`
    : `Read cleanly. Approve if this ${amount} is expected, otherwise reject.`;
  if (flaggedFields(inv).size || linesFlagged(inv)) return "Check the fields marked red against the page, correct any that are wrong, then approve or reject.";
  if ((inv.validation?.low_confidence_fields ?? []).some((l) => l.required)) return "Check the amber fields against the page; tick each one that is right, or correct it.";
  return null;
}
