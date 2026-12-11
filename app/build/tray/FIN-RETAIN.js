/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-RETAIN.
 *
 * Which settled invoice rows to archive after 90 days, and which archived rows are past seven years
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: INVOICE_FIELDS, ADDRESS_PARTS, EXTRACTION_COLUMNS, RETENTION_OPEN, ARCHIVE_AFTER_DAYS, ARCHIVE_KEEP_FIELD_KEYS, slimArchivedRow, isArchivedRow, archivePlan, LINES_REVIEW_FIELD, LEARNED_FIELDS, learnNorm, linePattern, compactLine, listedRow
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

/** invoice_extractions' columns, by key, for archive files people can read. */
var EXTRACTION_COLUMNS = { '9WE8YL-EPJAO3': 'drive_item_id', 'WWO2NY-WRVEGO': 'file_name', 'NG682Y-L4NK5X': 'doc_type',
  'MYO6LG-5WW64X': 'summary_json', 'KA4QOA-PX5KWB': 'fields_json', 'OZLW2E-6OGXGW': 'validation_json',
  'NGVEEZ-QZYAXK': 'review_state', 'W2WWD3-ZPLB2B': 'processed_at' };

var RETENTION_OPEN = { pending: 1, awaiting_approval: 1, '': 1 };

/* ---- Keeping invoice_extractions small: archive after 90 days (C1/C3, 2026-12-11) ----------
 * A settled invoice's row is copied whole to SharePoint ("Invoice Archive/<year>/<drive item>-row<id>.json")
 * once its newest row is ARCHIVE_AFTER_DAYS old, and the row is then cut down to what the checks
 * against invoices on file and the learning read (listedRow): the summary, the fields a person
 * decided or corrected without their boxes and confidences, the line items, the decisions and the
 * rejection. fields_json gets _archived: <path>, which the app uses to load the rest on demand.
 * The row itself stays: deleting it would hide a paid invoice from the duplicate check. After
 * seven years an archived row is deleted, as before; its file is already written. */
var ARCHIVE_AFTER_DAYS = 90;

var ARCHIVE_KEEP_FIELD_KEYS = ['v', 'by', 'was', 'learned', 'ok'];

/** The cut-down fields_json and validation_json of a row archived to `path`. */
function slimArchivedRow(props, path) {
  var p = props || {};
  var f = null, val = null;
  try { f = p['KA4QOA-PX5KWB'] ? JSON.parse(p['KA4QOA-PX5KWB']) : null; } catch (e) { f = null; }
  try { val = p['OZLW2E-6OGXGW'] ? JSON.parse(p['OZLW2E-6OGXGW']) : null; } catch (e) { val = null; }
  var slimF = { _archived: path };
  if (f && typeof f === 'object' && !Array.isArray(f)) {
    Object.keys(f).forEach(function (k) {
      var x = f[k];
      if (k === 'line_items' || k === 'line_items_was') {
        if (Array.isArray(x)) { slimF[k] = x.slice(0, 60).map(function (l) { return { description: l && l.description, quantity: l && l.quantity, unit_price: l && l.unit_price, amount: l && l.amount }; }); }
      } else if (x && typeof x === 'object' && !Array.isArray(x)) {
        var keep = {};
        ARCHIVE_KEEP_FIELD_KEYS.forEach(function (q) { if (x[q] !== undefined) { keep[q] = x[q]; } });
        if (x.bb === 'human') { keep.bb = 'human'; }
        slimF[k] = keep;
      }
    });
  }
  var slimV = { _archived: path };
  if (val && typeof val === 'object') {
    ['decisions', 'rejection', 'approval', 'netsuite'].forEach(function (k) { if (val[k] !== undefined) { slimV[k] = val[k]; } });
    slimV.errors = (val.errors || []).map(function (e) { return { code: e && e.code, field: e && e.field }; }).slice(0, 50);
  }
  return { fields_json: JSON.stringify(slimF), validation_json: JSON.stringify(slimV) };
}

/** True when a row has been archived (its fields_json names its archive file). */
function isArchivedRow(props) {
  var raw = props && props['KA4QOA-PX5KWB'];
  return typeof raw === 'string' && raw.indexOf('"_archived"') !== -1;
}

/**
 * FIN-RETAIN, daily: what to archive and what to delete, from one page of invoice_extractions.
 * archive: settled invoices whose newest row is older than opts.days (default 90), not archived
 * yet, without an open rejection, oldest first, at most opts.limit rows (default 50).
 * expire: archived rows of invoices whose newest row is older than opts.years (default 7).
 * Returns { archive: [{ row_id, path, content, fields_json, validation_json }], expire: [row_id],
 * due, held_open, more } where more is true when the limit left due rows for the next run.
 */
function archivePlan(pages, now, opts) {
  var o = opts || {};
  var days = Number(o.days) > 0 ? Number(o.days) : ARCHIVE_AFTER_DAYS;
  var years = Number(o.years) > 0 ? Number(o.years) : 7;
  var cap = Number(o.limit) > 0 ? Number(o.limit) : 50;
  var t = now ? new Date(now) : new Date();
  var archiveBefore = new Date(t.getTime() - days * 864e5).toISOString();
  var expireBefore = new Date(Date.UTC(t.getUTCFullYear() - years, t.getUTCMonth(), t.getUTCDate())).toISOString();
  var byItem = {};
  (pages || []).forEach(function (page) {
    var list = Array.isArray(page) ? page : (page && typeof page === 'object' ? Object.keys(page).map(function (k) { return page[k]; }) : []);
    list.forEach(function (r) {
      var p = r && r.properties;
      if (!p || !p['9WE8YL-EPJAO3']) { return; }
      (byItem[String(p['9WE8YL-EPJAO3'])] = byItem[String(p['9WE8YL-EPJAO3'])] || []).push(r);
    });
  });
  var due = [], expire = [], heldOpen = 0;
  Object.keys(byItem).forEach(function (d) {
    var rows = byItem[d];
    var newest = rows.reduce(function (a, r) {
      var at = String(r.properties['W2WWD3-ZPLB2B'] || ''), aat = a ? String(a.properties['W2WWD3-ZPLB2B'] || '') : null;
      return !a || at > aat || (at === aat && Number(r.id) > Number(a.id)) ? r : a;
    }, null);
    var at = String(newest.properties['W2WWD3-ZPLB2B'] || '');
    if (!at || at >= archiveBefore) { return; }
    var openRejection = false;
    try {
      var vr = JSON.parse(newest.properties['OZLW2E-6OGXGW'] || '{}');
      openRejection = !!(vr && vr.rejection && vr.rejection.status === 'open');
    } catch (e) { openRejection = false; }
    if (RETENTION_OPEN[String(newest.properties['NGVEEZ-QZYAXK'] || '')] || openRejection) { heldOpen++; return; }
    rows.forEach(function (r) {
      if (!isArchivedRow(r.properties)) { due.push(r); }
      else if (at < expireBefore) { expire.push(String(r.id)); }
    });
  });
  due.sort(function (a, b) {
    var x = String(a.properties['W2WWD3-ZPLB2B'] || ''), z = String(b.properties['W2WWD3-ZPLB2B'] || '');
    return x < z ? -1 : x > z ? 1 : Number(a.id) - Number(b.id);
  });
  var archive = due.slice(0, cap).map(function (r) {
    var p = r.properties, named = { row_id: String(r.id), archived_at: t.toISOString() };
    Object.keys(EXTRACTION_COLUMNS).forEach(function (k) { if (p[k] !== undefined) { named[EXTRACTION_COLUMNS[k]] = p[k]; } });
    var year = String(p['W2WWD3-ZPLB2B'] || '').slice(0, 4) || 'undated';
    var safe = String(p['9WE8YL-EPJAO3']).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
    var path = 'Invoice Archive/' + year + '/' + safe + '-row' + r.id + '.json';
    var slim = slimArchivedRow(p, path);
    return { row_id: String(r.id), path: path, content: JSON.stringify(named), fields_json: slim.fields_json, validation_json: slim.validation_json };
  });
  return { archive: archive, expire: expire.slice(0, cap), due: due.length, held_open: heldOpen, more: due.length > cap || expire.length > cap };
}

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
