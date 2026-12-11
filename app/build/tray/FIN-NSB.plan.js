/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-NSB.plan.
 *
 * Find the approved invoice and work out the NetSuite vendor bill to post for it
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: MONEY_TOLERANCE, parseMoney, INVOICE_FIELDS, suiteqlText, netsuiteBillExternalId, invoiceRowFor, netsuiteBillPlan, netsuiteBillCheckSql
 * =================================================================== */
const MONEY_TOLERANCE = 0.02;

/** '$2,447.91', '£1,200.00', '(150.00)', '-1,889.57', 1200 -> number, or null. */
function parseMoney(v) {
  if (typeof v === 'number') { return isFinite(v) ? v : null; }
  var s = String(v === null || v === undefined ? '' : v).trim();
  if (!s) { return null; }
  var neg = /^\(.*\)$/.test(s) || /^-/.test(s) || /-$/.test(s) || /\bCR$/i.test(s);
  var digits = s.replace(/[^0-9.]/g, '');
  if (!/^\d*\.?\d+$/.test(digits)) { return null; }
  var n = parseFloat(digits);
  return neg ? -n : n;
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

/** The external id of the bill for an invoice: one PDF, one bill. */
function netsuiteBillExternalId(driveItemId) {
  return 'helix-' + String(driveItemId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
}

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

/**
 * What FIN-NSB should post for an invoice row (from invoiceRowFor). Always returns check_sql,
 * the query for a bill already made for it; post: false with reason when nothing is to be posted.
 */
function netsuiteBillPlan(row) {
  var none = function (reason) {
    return { post: false, reason: reason, external_id: row ? netsuiteBillExternalId(row.drive_item_id) : '',
      check_sql: row ? netsuiteBillCheckSql(row.drive_item_id) : 'SELECT t.id FROM transaction t WHERE 1 = 0',
      endpoint: '', body: {}, row_id: row ? row.row_id : '', po_number: '' };
  };
  if (!row) { return none('The invoice is not on file'); }
  var s = row.summary || {}, v = row.validation || {};
  // A person's approval (FIN-API) or the pipeline's (FIN-P, auto_approved: nothing held it and it is
  // within the limits). Until 2026-12-11 only the first made a bill, so a clean PO invoice approved
  // automatically never reached NetSuite.
  if (row.review_state !== 'approved' && row.review_state !== 'auto_approved') { return none('The invoice is not approved'); }
  if (s.payable === false || String(s.document_kind || 'invoice') !== 'invoice') { return none('This document is not a bill to pay'); }
  var ns = v.netsuite || null;
  var po = ns && ns.po;
  if (!po || !po.id) {
    return none(ns && ns.po_number ? 'PO ' + ns.po_number + ' was not found in NetSuite, so no bill was made: enter it in NetSuite'
      : 'No purchase order on this invoice, so no bill was made: enter it in NetSuite');
  }
  var f = row.fields || {};
  var fv = function (k) { var e = f[INVOICE_FIELDS[k]]; return e && typeof e === 'object' ? e.v : e; };
  // Fail closed on currency: the bill takes the PO's currency, so a USD invoice on a DKK PO would be
  // billed as DKK at the invoice's number (2026-12-11, approved past PO_CURRENCY_MISMATCH).
  var invCur = String(s.currency || fv('currency') || '').trim().toUpperCase(), poCur = String(po.currency || '').trim().toUpperCase();
  if (invCur && poCur && invCur !== poCur) {
    return none('The invoice is in ' + invCur + ' but PO ' + (po.number || ns.po_number) + ' is in ' + poCur
      + ', so no bill was made: correct the PO or enter the bill in NetSuite');
  }
  var net = parseMoney(fv('subtotal'));
  if (net === null) { net = typeof s.total === 'number' ? s.total : parseMoney(fv('total')); }
  if (net === null || net <= 0) { return none('The invoice has no amount to bill'); }
  net = Math.abs(net);
  if (net > po.remaining + MONEY_TOLERANCE) { return none('The invoice is more than is left to bill on PO ' + po.number + ': enter it in NetSuite'); }

  var open = (po.lines || []).filter(function (l) {
    return l && typeof l[2] === 'number' && (typeof l[5] !== 'number' || Math.abs(l[5]) < Math.abs(l[2]));
  });
  var items = null;
  if (Math.abs(net - po.remaining) > MONEY_TOLERANCE) {
    var lineFor = function (l, amount) {
      if (typeof l[6] !== 'number' || !l[3]) { return null; }
      return { orderLine: l[6], quantity: Math.round((amount / Math.abs(l[3])) * 100000) / 100000 };
    };
    var invLines = Array.isArray(f.line_items) ? f.line_items.filter(function (l) { return l && typeof l.amount === 'number'; }) : [];
    if (open.length === 1) {
      items = [lineFor(open[0], net)];
    } else if (open.length > 1 && invLines.length === open.length && (po.lines_total || 0) <= (po.lines || []).length) {
      items = open.map(function (l, i) { return lineFor(l, Math.abs(invLines[i].amount)); });
    } else {
      return none('The invoice bills part of PO ' + po.number + ' across ' + open.length + ' lines: enter it in NetSuite');
    }
    if (items.some(function (x) { return !x; })) { return none('The PO lines could not be matched: enter the bill in NetSuite'); }
  }
  var body = { externalId: netsuiteBillExternalId(row.drive_item_id), memo: ('Approved in the invoice review app: ' + (row.file_name || '')).slice(0, 999) };
  if (s.invoice_number) { body.tranId = String(s.invoice_number).slice(0, 45); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(s.invoice_date || ''))) { body.tranDate = s.invoice_date; }
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(s.due_date || ''))) { body.dueDate = s.due_date; }
  if (items) { body.item = { items: items }; }
  return {
    post: true, reason: '', external_id: body.externalId, check_sql: netsuiteBillCheckSql(row.drive_item_id),
    endpoint: '/services/rest/record/v1/purchaseOrder/' + encodeURIComponent(po.id) + '/!transform/vendorBill',
    body: body, row_id: row.row_id, po_number: po.number
  };
}

/** The SuiteQL that finds the bill already made for an invoice. */
function netsuiteBillCheckSql(driveItemId) {
  return "SELECT t.id, t.tranid, t.transactionnumber, BUILTIN.DF(t.status) AS status, t.foreigntotal FROM transaction t "
    + "WHERE t.type = 'VendBill' AND t.externalid = '" + suiteqlText(netsuiteBillExternalId(driveItemId)) + "'";
}
