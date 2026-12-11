/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-NSPAY.
 *
 * Bring each NetSuite bill's status (and payment) back to its invoice
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: suiteqlRows, invoiceRowFor, NETSUITE_PAYMENT_SQL, netsuitePaymentUpdates
 * =================================================================== */
/** Rows as SuiteQL returns them (an array, or { items }). */
function suiteqlRows(v) {
  if (Array.isArray(v)) { return v; }
  if (v && Array.isArray(v.items)) { return v.items; }
  return [];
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

/** FIN-NSPAY: every vendor bill this app made, by its external id. */
var NETSUITE_PAYMENT_SQL = "SELECT t.id, t.externalid, t.tranid, t.transactionnumber, BUILTIN.DF(t.status) AS status, t.foreigntotal "
  + "FROM transaction t WHERE t.type = 'VendBill' AND t.externalid LIKE 'helix-%' ORDER BY t.id DESC";

/**
 * FIN-NSPAY, hourly: the NetSuite bill status of every invoice the app billed, brought back to
 * its row (validation.netsuite.bill): status, paid (Paid In Full), paid_at (when this first saw
 * it paid) and checked_at. Only rows whose bill changed are returned, as { row_id,
 * validation_json, file_name, status }. A bill NetSuite no longer has is marked missing; a bill
 * the query did not return because NetSuite failed (billRows not a list) changes nothing.
 * pages are invoice_extractions list_rows pages.
 */
function netsuitePaymentUpdates(pages, billRows, now) {
  var at = now || new Date().toISOString();
  if (!Array.isArray(billRows) && !(billRows && Array.isArray(billRows.items))) { return { ok: false, updates: [], message: 'NetSuite did not answer' }; }
  var bills = {};
  suiteqlRows(billRows).forEach(function (b) { if (b && b.id !== undefined) { bills[String(b.id)] = b; } });
  var ids = {};
  (pages || []).forEach(function (page) {
    var list = Array.isArray(page) ? page : (page && typeof page === 'object' ? Object.keys(page).map(function (k) { return page[k]; }) : []);
    list.forEach(function (r) { var d = r && r.properties && r.properties['9WE8YL-EPJAO3']; if (d) { ids[String(d)] = 1; } });
  });
  var updates = [];
  Object.keys(ids).forEach(function (d) {
    var row = invoiceRowFor(d, pages);
    var v = row && row.validation;
    var had = v && v.netsuite && v.netsuite.bill;
    if (!had || !had.id) { return; }
    var b = bills[String(had.id)];
    var next = JSON.parse(JSON.stringify(had));
    if (!b) {
      if (had.missing) { return; }
      next.missing = true; next.status = 'not found in NetSuite';
    } else {
      var status = String(b.status || '').replace(/^Bill\s*:\s*/i, '') || null;
      var paid = /paid in full/i.test(String(status || ''));
      if (status === had.status && paid === !!had.paid && !had.missing) { return; }
      next.status = status; next.paid = paid; delete next.missing;
      if (paid && !had.paid_at) { next.paid_at = at; }
      if (!paid) { delete next.paid_at; }
    }
    next.checked_at = at;
    var val = JSON.parse(JSON.stringify(v));
    val.netsuite.bill = next;
    updates.push({ row_id: row.row_id, validation_json: JSON.stringify(val), file_name: row.file_name, status: next.status });
  });
  return { ok: true, updates: updates, message: updates.length + ' bill' + (updates.length === 1 ? '' : 's') + ' changed' };
}
