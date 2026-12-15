/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-REJECT.brief.
 *
 * The brief for drafting a rejected invoice's follow-up (never bank details)
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: INVOICE_FIELDS, invoiceRowFor, REJECT_REASONS, rejectReason, rejectionFacts, REJECT_TASKS, REJECT_FACT_LABELS, rejectionBrief
 * =================================================================== */
/* The extraction's field names, and the portal's. The portal groups fields by these names
 * (INVOICE_GROUPS in app/DocumentDetail.tsx), so the two lists change together. */
var INVOICE_FIELDS = {
  vendor_name: 'Inv_Vendor_Name', invoice_number: 'Inv_Invoice_Number', invoice_date: 'Inv_Invoice_Date',
  due_date: 'Inv_Due_Date', payment_terms: 'Inv_Payment_Terms', po_number: 'Inv_PO_Number',
  bill_to: 'Inv_Bill_To', currency: 'Inv_Currency', subtotal: 'Inv_Subtotal', discount: 'Inv_Discount',
  tax_rate: 'Inv_Tax_Rate', tax_amount: 'Inv_Tax_Amount', shipping: 'Inv_Shipping', total: 'Inv_Total',
  amount_paid: 'Inv_Amount_Paid', balance_due: 'Inv_Balance_Due', vendor_vat_number: 'Inv_Vendor_VAT_Number',
  vendor_tax_id: 'Inv_Vendor_Tax_ID', bank_name: 'Inv_Bank_Name', bank_account_number: 'Inv_Bank_Account_Number',
  bank_sort_code: 'Inv_Bank_Sort_Code', bank_routing_number: 'Inv_Bank_Routing_Number', bank_iban: 'Inv_Bank_IBAN',
  bank_swift: 'Inv_Bank_SWIFT',
  vendor_address_street: 'Inv_Vendor_Address_Street', vendor_address_city: 'Inv_Vendor_Address_City',
  vendor_address_region: 'Inv_Vendor_Address_Region', vendor_address_postal_code: 'Inv_Vendor_Address_Postal_Code',
  vendor_address_country: 'Inv_Vendor_Address_Country',
  bill_to_address_street: 'Inv_Bill_To_Address_Street', bill_to_address_city: 'Inv_Bill_To_Address_City',
  bill_to_address_region: 'Inv_Bill_To_Address_Region', bill_to_address_postal_code: 'Inv_Bill_To_Address_Postal_Code',
  bill_to_address_country: 'Inv_Bill_To_Address_Country',
  remit_to_address_street: 'Inv_Remit_To_Address_Street', remit_to_address_city: 'Inv_Remit_To_Address_City',
  remit_to_address_region: 'Inv_Remit_To_Address_Region', remit_to_address_postal_code: 'Inv_Remit_To_Address_Postal_Code',
  remit_to_address_country: 'Inv_Remit_To_Address_Country',
  ship_to_address_street: 'Inv_Ship_To_Address_Street', ship_to_address_city: 'Inv_Ship_To_Address_City',
  ship_to_address_region: 'Inv_Ship_To_Address_Region', ship_to_address_postal_code: 'Inv_Ship_To_Address_Postal_Code',
  ship_to_address_country: 'Inv_Ship_To_Address_Country',
};

/**
 * The newest data-table row for an invoice, from one or more list_rows pages (elements), as
 * { row_id, drive_item_id, file_name, review_state, summary, fields, validation, validation_json }.
 */
function invoiceRowFor(driveItemId, pages) {
  var best = null, bestAt = -1, bestId = -1;
  (pages || []).forEach(function (page) {
    var list = Array.isArray(page) ? page : (page && typeof page === 'object' ? Object.keys(page).map(function (k) { return page[k]; }) : []);
    list.forEach(function (r) {
      var p = (r && r.properties) || {};
      if (String(p['9WE8YL-EPJAO3'] || '') !== String(driveItemId)) { return; }
      var at = Date.parse(p['W2WWD3-ZPLB2B'] || '') || 0, id = parseInt(r.id, 10) || 0;
      if (at > bestAt || (at === bestAt && id > bestId)) { best = r; bestAt = at; bestId = id; }
    });
  });
  if (!best) { return null; }
  var p = best.properties || {};
  var parse = function (v) { if (v && typeof v === 'object') { return v; } try { return JSON.parse(v); } catch (e) { return null; } };
  return {
    row_id: String(best.id), drive_item_id: String(driveItemId), file_name: p['WWO2NY-WRVEGO'] || '',
    review_state: p['NGVEEZ-QZYAXK'] || '', summary: parse(p['MYO6LG-5WW64X']) || {}, fields: parse(p['KA4QOA-PX5KWB']) || {},
    validation: parse(p['OZLW2E-6OGXGW']) || {}
  };
}

var REJECT_REASONS = [
  { code: 'po_missing', label: 'No PO number, or the PO is not found', about: 'The invoice gives no purchase order, or NetSuite has no PO with that number.',
    next: 'Get the PO number from the vendor (or the requester), then upload the corrected invoice.', owner_role: 'approver', agent: 'request_po', extraction: false },
  { code: 'po_mismatch', label: 'Lines do not match the PO or receipt', about: 'Quantities, prices or items differ from the purchase order or what was received.',
    next: 'Ask the vendor for a corrected invoice that matches the PO, listing the differences.', owner_role: 'approver', agent: 'request_corrected_lines', extraction: false },
  { code: 'math', label: 'Does not add up', about: 'The lines, tax or total do not add up as printed.',
    next: 'Ask the vendor for a corrected invoice.', owner_role: 'approver', agent: 'request_corrected_totals', extraction: false },
  { code: 'wrong_entity', label: 'Not addressed to us', about: 'Billed to another company or the wrong entity of ours.',
    next: 'Ask the vendor to reissue it to the right entity.', owner_role: 'approver', agent: 'request_reissue', extraction: false },
  { code: 'duplicate', label: 'Duplicate of an invoice paid or on file', about: 'The same invoice has been received, approved or paid before.',
    next: 'Tell the vendor it is a duplicate of the earlier invoice; nothing is paid.', owner_role: 'approver', agent: 'notify_duplicate', extraction: false },
  { code: 'bank_details', label: 'Bank details changed or unverified', about: 'The bank details are new or differ from those on file and have not been confirmed.',
    next: 'Call the vendor on a number already on file (never one on this invoice) to confirm the details. Never use the new details to contact them.', owner_role: 'approver', agent: 'internal_callback', extraction: false },
  { code: 'vendor_setup', label: 'Vendor not set up or not approved', about: 'The vendor is not in NetSuite, is inactive, or has not been approved.',
    next: 'Send to vendor management to set up or approve the vendor, then reopen with the PDF.', owner_role: 'approver', agent: 'vendor_management', extraction: false },
  { code: 'tax_details', label: 'Missing tax ID or tax details', about: 'A required tax ID, VAT number or tax breakdown is missing.',
    next: 'Ask the vendor for an invoice with the tax details.', owner_role: 'approver', agent: 'request_tax_details', extraction: false },
  { code: 'not_received', label: 'Services not received or disputed', about: 'What is billed was not received, or the requester disputes it.',
    next: 'Ask the requester or budget owner to confirm what was received.', owner_role: 'approver', agent: 'confirm_receipt', extraction: false },
  { code: 'not_invoice', label: 'Not an invoice', about: 'A statement, quote, receipt or other document with nothing to pay.',
    next: 'File it where it belongs; nothing to pay.', owner_role: 'approver', agent: null, extraction: false },
  { code: 'read_wrong', label: 'The read is too wrong to correct', about: 'So many values are wrong that correcting it by hand is not worth it.',
    next: 'Logged for improving the read. Read it again once it is improved, or key it by hand.', owner_role: 'admin', agent: null, extraction: true },
  // Recorded by the app's split, never chosen in the reject form: the PDF held several invoices
  // and each part was sent back to New Invoices to be read on its own. Settled the moment it is made.
  { code: 'split', label: 'Split into separate invoices', about: 'The PDF held more than one invoice; each part is read on its own.',
    next: 'Nothing: each part is in the queue as its own invoice.', owner_role: 'approver', agent: null, extraction: false, closes: true },
  { code: 'other', label: 'Something else', about: 'Say what in the note.', next: 'Read the note and decide.', owner_role: 'approver', agent: null, extraction: false }
];

function rejectReason(code) {
  for (var i = 0; i < REJECT_REASONS.length; i++) { if (REJECT_REASONS[i].code === code) { return REJECT_REASONS[i]; } }
  return null;
}

/** The parts of an invoice a follow-up may name. Never bank details: a changed account is never used to contact anyone. */
function rejectionFacts(summary, fields) {
  var s = summary && typeof summary === 'object' ? summary : {};
  var f = fields && typeof fields === 'object' ? fields : {};
  var fv = function (k) { var e = f[INVOICE_FIELDS[k]]; e = e && typeof e === 'object' ? e.v : e; return e === null || e === undefined ? '' : String(e).slice(0, 120); };
  var out = { vendor: String(s.vendor_name || '').slice(0, 120), invoice_number: String(s.invoice_number || '').slice(0, 60),
    invoice_date: String(s.invoice_date || ''), currency: String(s.currency || ''), total: typeof s.total === 'number' ? String(s.total) : '',
    po_number: fv('po_number'), bill_to: fv('bill_to') };
  var prior = s.prior_findings || {};
  if (prior.duplicates && prior.duplicates.length) { out.duplicate_of = String(prior.duplicates[0]).slice(0, 120); }
  Object.keys(out).forEach(function (k) { if (!out[k]) { delete out[k]; } });
  return out;
}

/** What FIN-REJECT's model is asked to draft, per reason's agent task. */
var REJECT_TASKS = {
  request_po: 'Ask the vendor for the purchase order number this invoice should be billed against, and ask them to reissue the invoice quoting it.',
  request_corrected_lines: 'Ask the vendor for a corrected invoice that matches the purchase order or what was received. List the differences the reviewer found.',
  request_corrected_totals: 'Ask the vendor for a corrected invoice: the lines, tax or total do not add up. Say what does not add up if the note says.',
  request_reissue: 'Ask the vendor to reissue the invoice to the correct company (bill-to). Say who it was addressed to if known.',
  notify_duplicate: 'Tell the vendor this invoice duplicates one already received, giving the earlier invoice if known, and that it will not be paid twice.',
  internal_callback: 'INTERNAL ONLY. Write a short call-back task for the AP manager: the bank details on this invoice are new or changed and must be confirmed by calling the vendor on a phone number already on file, never one printed on this invoice. Do not write to the vendor. Do not include any bank details.',
  vendor_management: 'INTERNAL ONLY. Write a short request to the vendor management team to set up or approve this vendor before the invoice can be paid.',
  request_tax_details: 'Ask the vendor for an invoice that includes the missing tax details (tax ID, VAT number or tax breakdown).',
  confirm_receipt: 'INTERNAL ONLY. Write a short note to the requester or budget owner asking them to confirm whether the goods or services on this invoice were received, and anything disputed.'
};

var REJECT_FACT_LABELS = { vendor: 'Vendor', invoice_number: 'Invoice number', invoice_date: 'Invoice date', currency: 'Currency', total: 'Total',
  po_number: 'PO number', bill_to: 'Billed to', duplicate_of: 'Earlier invoice on file' };

/**
 * FIN-REJECT script-1: the brief for drafting a rejection's follow-up, from the invoice's newest
 * row (invoiceRowFor). draft: false with message when there is nothing to draft (no open
 * rejection, or a reason with no agent task). Bank details never go into a brief.
 */
function rejectionBrief(row) {
  var none = function (m) { return { draft: false, message: m, brief: '', to_hint: '', internal: false, rejection_id: '', code: '', file_name: row ? row.file_name : '' }; };
  if (!row) { return none('Invoice not found.'); }
  var rj = row.validation && row.validation.rejection;
  if (row.review_state !== 'rejected' || !rj || typeof rj !== 'object') { return none('This invoice has no rejection.'); }
  if (rj.status !== 'open') { return none('This rejection is already ' + rj.status + '.'); }
  var reason = rejectReason(rj.code);
  var task = reason && reason.agent ? REJECT_TASKS[reason.agent] : null;
  if (!task) { return none('Nothing to draft for this reason.'); }
  var facts = rejectionFacts(row.summary, row.fields);
  var lines = Object.keys(REJECT_FACT_LABELS).filter(function (k) { return facts[k]; }).map(function (k) { return '- ' + REJECT_FACT_LABELS[k] + ': ' + facts[k]; });
  var internal = /^INTERNAL ONLY/.test(task);
  var hint = reason.agent === 'internal_callback' ? 'AP manager (internal; call the vendor on a number already on file)'
    : reason.agent === 'vendor_management' ? 'Vendor management team' : reason.agent === 'confirm_receipt' ? 'Requester or budget owner'
    : facts.vendor ? facts.vendor + ' (accounts receivable)' : 'The vendor';
  return { draft: true, message: '', internal: internal, to_hint: hint, rejection_id: String(rj.id || ''), code: rj.code, file_name: row.file_name,
    brief: ['Task: ' + task, 'Why the invoice was rejected: ' + reason.label, 'What the reviewer found: ' + String(rj.note || ''),
      'What has to happen next: ' + reason.next, 'Document: ' + (row.file_name || ''),
      lines.length ? 'The invoice as read:\n' + lines.join('\n') : 'Nothing else was read from the invoice.'].join('\n') };
}
