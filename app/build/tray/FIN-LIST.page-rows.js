/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-LIST.page-rows.
 *
 * One page of the invoices on file, trimmed to what the checks and the learning need
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: INVOICE_FIELDS, ADDRESS_PARTS, LINES_REVIEW_FIELD, LEARNED_FIELDS, learnNorm, linePattern, compactLine, listedRow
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

var ADDRESS_PARTS = ['street', 'city', 'region', 'postal_code', 'country'];

/** Where FIN-API records that a person corrected the line items: { by, v, was }, each { count, sum }. */
var LINES_REVIEW_FIELD = 'Inv_Line_Items_Review';

/** The fields a learned fix may change: party names, addresses and terms; nothing about the money. */
var LEARNED_FIELDS = ['vendor_name', 'bill_to', 'payment_terms'].concat(
  ['vendor', 'bill_to', 'remit_to', 'ship_to'].reduce(function (out, r) {
    return out.concat(ADDRESS_PARTS.map(function (p) { return r + '_address_' + p; }));
  }, []));

function learnNorm(v) {
  return v === null || v === undefined ? '' : String(v).trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * The kind of printed row a line is, so "Shipping & handling 12.50" on one invoice and on the
 * next are the same kind: lower case, digits as #, punctuation as spaces. '' for no text.
 */
function linePattern(description) {
  return learnNorm(description).replace(/[0-9]+/g, '#').replace(/[^a-z#]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
}

/** A line as FIN-LIST passes it on: [description, quantity, unit_price, amount]. */
function compactLine(l) {
  return [String((l && l.description) || '').slice(0, 80), l ? (l.quantity === undefined ? null : l.quantity) : null,
    l ? (l.unit_price === undefined ? null : l.unit_price) : null, l ? (l.amount === undefined ? null : l.amount) : null];
}

/**
 * One invoice_extractions row (list_rows keyed by column id) as FIN-LIST passes it on: what the
 * check against invoices on file needs, and what the learning needs. Decided rows carry their
 * party fields (as stored, without boxes), the line items before and after a person corrected
 * them, and the kinds of row their final lines are. Undecided rows carry none of that: nobody
 * looked at them, so they teach nothing.
 */
function listedRow(e) {
  var p = (e && e.properties) || {};
  var f = null;
  try { f = p['KA4QOA-PX5KWB'] ? JSON.parse(p['KA4QOA-PX5KWB']) : null; } catch (x) { f = null; }
  if (!f || typeof f !== 'object' || Array.isArray(f)) { f = null; }
  var state = p['NGVEEZ-QZYAXK'] || null;
  var human = null, party = null, linesReview = null, patterns = null;
  if (f) {
    Object.keys(f).forEach(function (k) {
      if (f[k] && typeof f[k] === 'object' && (f[k].by === 'human' || f[k].bb === 'human' || f[k].ok === 'human')) { (human = human || {})[k] = f[k]; }
    });
    if (state === 'approved' || state === 'rejected' || human) {
      LEARNED_FIELDS.forEach(function (k) {
        var e2 = f[INVOICE_FIELDS[k]];
        if (!e2 || typeof e2 !== 'object') { return; }
        var keep = { v: e2.v === undefined ? null : e2.v };
        ['by', 'was', 'learned'].forEach(function (x) { if (e2[x] !== undefined) { keep[x] = e2[x]; } });
        (party = party || {})[INVOICE_FIELDS[k]] = keep;
      });
      var review = f[LINES_REVIEW_FIELD];
      if (review && review.by === 'human' && Array.isArray(f.line_items_was) && Array.isArray(f.line_items)) {
        linesReview = { was: f.line_items_was.slice(0, 60).map(compactLine), now: f.line_items.slice(0, 60).map(compactLine) };
      }
      if (state === 'approved' && Array.isArray(f.line_items)) {
        var seen = {};
        patterns = [];
        f.line_items.forEach(function (l) {
          var pt = linePattern(l && l.description);
          if (pt && !seen[pt] && patterns.length < 40) { seen[pt] = 1; patterns.push(pt); }
        });
      }
    }
  }
  var out = {
    id: e && e.id,
    drive_item_id: p['9WE8YL-EPJAO3'] || null,
    file_name: p['WWO2NY-WRVEGO'] || null,
    summary_json: p['MYO6LG-5WW64X'] || null,
    processed_at: p['W2WWD3-ZPLB2B'] || null,
    // Whether anyone has accepted this row: only approved rows vouch for bank details.
    review_state: state,
    // Only the fields a reviewer corrected, re-boxed or confirmed, for the vendor memory.
    human_fields: human
  };
  if (party) { out.party = party; }
  if (linesReview) { out.lines_review = linesReview; }
  if (patterns) { out.line_patterns = patterns; }
  return out;
}
