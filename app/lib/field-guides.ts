// What the extraction prompt (tray/WF-I.prompt.txt) already tells the AI about each built-in
// field, in a line each, for the Fields page. Shown greyed under an admin's own guidance so the
// column is never blank and nobody repeats what is built in. Keep in step with the prompt:
// tests/field-guides.test.ts fails if a built-in field has no line here.

const address = (whose: string, part: string) => `${part} of ${whose}, copied exactly as printed; empty when not printed.`;

const ADDRESS_ROLES: Record<string, string> = {
  vendor: "the vendor's own address (letterhead, From, beside its tax ID)",
  bill_to: "the Bill To / Invoice To / Customer address",
  remit_to: "where the vendor is paid (Remit To, lockbox), when printed apart from its own address",
  ship_to: "a separate Ship To / Deliver To address",
};
const PARTS: Record<string, string> = {
  street: "Street lines (building, street, suite, PO box)", city: "City", region: "State, province or county",
  postal_code: "Postal code", country: "Country",
};

export const BUILTIN_GUIDES: Record<string, string> = {
  vendor_name: "The business that issued the document: letterhead or logo, beside From or Remit To. Never the Bill To company.",
  invoice_number: "Printed beside its label (Invoice #, Invoice No., Receipt #). Never the title, a date or a billing period.",
  invoice_date: "The document date, exactly as printed.",
  due_date: "Exactly as printed; \"pay by\" counts. Never worked out from the terms.",
  payment_terms: "Exactly as printed, e.g. \"Net 14 days\", \"Due Upon Receipt\".",
  po_number: "The customer's purchase order number, if printed.",
  bill_to: "The customer's company name only, as printed under Bill To / Invoice To.",
  currency: "ISO code if printed, otherwise the symbol and the vendor's country.",
  subtotal: "From the totals block, before tax. Never added up from the lines.",
  discount: "A price reduction in the totals block (Discount, Promo, % off). Credit applied is a payment, not a discount.",
  tax_rate: "The percent printed, e.g. 20 for \"VAT at 20%\".",
  tax_amount: "The total tax charged, from the totals block.",
  shipping: "Shipping from the totals block, if printed.",
  total: "The document total as printed. Never calculated.",
  amount_paid: "Payments and credit applied to the bill.",
  balance_due: "The amount still owed, as printed.",
  vendor_vat_number: "The vendor's VAT number.",
  vendor_tax_id: "The vendor's US EIN / Tax ID.",
  bank_name: "The vendor's bank, from its remittance details. Never the customer's.",
  bank_account_number: "The vendor's account number, exactly as printed.",
  bank_sort_code: "The vendor's sort code, exactly as printed.",
  bank_routing_number: "The vendor's routing number, exactly as printed.",
  bank_iban: "The vendor's IBAN, exactly as printed.",
  bank_swift: "The vendor's SWIFT / BIC, exactly as printed.",
};
for (const [role, whose] of Object.entries(ADDRESS_ROLES)) {
  for (const [part, label] of Object.entries(PARTS)) BUILTIN_GUIDES[`${role}_address_${part}`] = address(whose, label);
}
