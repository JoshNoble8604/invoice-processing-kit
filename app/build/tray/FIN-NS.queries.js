/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-NS.queries.
 *
 * What to ask NetSuite about an invoice: its purchase order and its vendor
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: companyKey, INVOICE_FIELDS, suiteqlText, netsuiteQueries, companyKeyWords
 * =================================================================== */
/**
 * The key two invoices share when they are the same bill. Vendor names arrive as
 * 'Acme Widgets Inc', 'ACME WIDGETS, INC.' and 'Acme'; invoice numbers as 'INV-0367', 'INV 0367' and
 * '0367'. Legal suffixes, punctuation, case and leading zeros are dropped; the digits and
 * letters that identify the bill are kept.
 */
/** A company name reduced to what identifies it: case, punctuation and legal suffixes go. */
function companyKey(name) {
  // 'Contoso Holdings, Inc. dba Contoso' and 'Contoso, Inc.' are the same vendor: the trading name is
  // what identifies it. Contoso 1918 arrived under both, with different bank details, and the
  // change went unseen because the two names never matched.
  var trading = /\b(?:dba|d\/b\/a|t\/a|trading as)\b\.?\s*(.+)$/i.exec(String(name || ''));
  return String(trading ? trading[1] : name || '').toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\b(inc|incorporated|ltd|limited|llc|plc|corp|corporation|co|gmbh|sa|bv|pty)\b\.?/g, ' ')
    .replace(/[^a-z0-9]/g, '');
}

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

/** The SuiteQL text for a value: single quotes doubled, at most 100 characters. */
function suiteqlText(v) {
  return String(v === null || v === undefined ? '' : v).slice(0, 100).replace(/'/g, "''");
}

/**
 * What FIN-NS should ask NetSuite for this invoice. The PO number is matched exactly as
 * NetSuite keeps it (tranid), after the usual prefixes ("PO", "PO#", "No.") are taken off;
 * the vendor by its longest word, then decided here by companyKey. A query with nothing to
 * look for asks for nothing (WHERE 1 = 0), so the workflow needs no branches.
 */
function netsuiteQueries(summaryJson, fieldsJson) {
  var s = summaryJson, f = fieldsJson;
  if (typeof s === 'string') { try { s = JSON.parse(s); } catch (e) { s = null; } }
  if (typeof f === 'string') { try { f = JSON.parse(f); } catch (e) { f = null; } }
  s = s && typeof s === 'object' ? s : {};
  f = f && typeof f === 'object' ? f : {};
  var poField = f[INVOICE_FIELDS.po_number];
  var po = poField && typeof poField === 'object' ? poField.v : poField;
  po = po === null || po === undefined ? '' : String(po).trim().replace(/^(?:purchase\s*order|p\.?\s*o\.?)\s*(?:no\.?|number|#)?\s*[:#\-]?\s*/i, '');
  var vendor = String(s.vendor_name || '').trim();
  var words = companyKeyWords(vendor);
  var word = words.sort(function (a, b) { return b.length - a.length; })[0] || '';
  var poSql = po
    ? "SELECT t.id, t.tranid, BUILTIN.DF(t.status) AS status, t.entity AS vendor_id, BUILTIN.DF(t.entity) AS vendor, c.symbol AS currency, "
      + "t.foreigntotal, tl.linesequencenumber AS line, tl.mainline, BUILTIN.DF(tl.item) AS item, tl.memo, tl.quantity, tl.rate, "
      + "tl.foreignamount AS amount, tl.quantitybilled FROM transaction t JOIN transactionline tl ON tl.transaction = t.id "
      + "LEFT JOIN currency c ON c.id = t.currency WHERE t.type = 'PurchOrd' AND tl.taxline = 'F' AND UPPER(t.tranid) = UPPER('" + suiteqlText(po) + "') "
      + "ORDER BY t.id, tl.linesequencenumber"
    : "SELECT t.id FROM transaction t WHERE 1 = 0";
  var vendorSql = word.length >= 3
    ? "SELECT v.id, v.entityid, v.companyname, v.isinactive, c.symbol AS currency, BUILTIN.DF(v.terms) AS terms FROM vendor v "
      + "LEFT JOIN currency c ON c.id = v.currency WHERE UPPER(v.companyname) LIKE '%" + suiteqlText(word.toUpperCase()) + "%' "
      + "OR UPPER(v.entityid) LIKE '%" + suiteqlText(word.toUpperCase()) + "%'"
    : "SELECT v.id FROM vendor v WHERE 1 = 0";
  // Empty strings, never null: a Tray jsonpath to null does not resolve.
  return { po_number: po || '', vendor_name: vendor || '', po_sql: poSql, vendor_sql: vendorSql };
}

/** The words of a company name that identify it: legal suffixes and short words left out. */
function companyKeyWords(name) {
  return String(name || '').toLowerCase().replace(/&/g, ' ')
    .replace(/\b(inc|incorporated|ltd|limited|llc|plc|corp|corporation|co|gmbh|sa|bv|pty|the|and|of)\b\.?/g, ' ')
    .split(/[^a-z0-9]+/).filter(function (w) { return w.length >= 3; });
}
