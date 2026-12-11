/* ===================================================================
 * FIN-BACKFILL - hand-written. Paste BELOW the generated block in
 * build/tray/FIN-BACKFILL.js (backfillPriorFindings and everything it calls).
 *
 * Inputs (script variables):
 *   mode         'limits' for the approval-limit backfill; otherwise the check against invoices on file
 *   extractions  every invoice_extractions row, as { rows: [{ id, p }] } (p keyed by column id)
 *   ledger       every invoice_ledger row, the same shape
 *
 * Keeps the newest extraction row per drive item, lets backfillApprovalLimits or
 * backfillPriorFindings decide, and
 * returns one entry per change with the cells to write, the ledger row to note and whether
 * the file may be moved (files named "TEST - *" are reported but never moved).
 * =================================================================== */
exports.step = function (input) {
  var PROCESSED = sharepointPlaces(input, ['processed_folder_id']).processed_folder_id;
  var C = { drive: '9WE8YL-EPJAO3', file: 'WWO2NY-WRVEGO', summary: 'MYO6LG-5WW64X',
    validation: 'OZLW2E-6OGXGW', state: 'NGVEEZ-QZYAXK' };
  var L = { drive: 'WWW3Y4-NLPWYN', note: 'Y8WPVW-K8JZQV' };

  var latest = {};
  ((input.extractions && input.extractions.rows) || []).forEach(function (r) {
    var p = (r && r.p) || {};
    var d = p[C.drive];
    if (!d) { return; }
    if (!latest[d] || Number(r.id) > Number(latest[d].id)) { latest[d] = r; }
  });

  var rows = [], unreadable = [];
  Object.keys(latest).forEach(function (d) {
    var r = latest[d], p = r.p;
    try {
      rows.push({
        row_id: Number(r.id), drive_item_id: d, file_name: p[C.file] || null,
        summary: JSON.parse(p[C.summary]),
        validation: p[C.validation] ? JSON.parse(p[C.validation]) : { errors: [] },
        review_state: p[C.state] || null,
      });
    } catch (e) { unreadable.push(p[C.file] || d); }
  });

  var ledger = {};
  ((input.ledger && input.ledger.rows) || []).forEach(function (r) {
    var p = (r && r.p) || {};
    var d = p[L.drive];
    if (!d) { return; }
    // An empty note cell comes back as the string "null", not as an empty value.
    if (!ledger[d] || Number(r.id) > ledger[d].id) { ledger[d] = { id: Number(r.id), note: (p[L.note] && p[L.note] !== 'null') ? p[L.note] : '' }; }
  });

  // mode 'limits': hold auto-approved bills over their approval limit (backfillApprovalLimits,
  // default limits, which match config). Anything else: the check against invoices on file.
  var found = input.mode === 'limits' ? backfillApprovalLimits(rows, input.env || []) : backfillPriorFindings(rows);
  var changes = found.map(function (c) {
    var rec = c.record;
    var reason = (rec.validation && rec.validation.review_reason) || '';
    var l = ledger[c.drive_item_id];
    return {
      row_id: String(c.row_id),
      drive_item_id: c.drive_item_id,
      file_name: c.file_name,
      is_test: /^TEST - /.test(String(c.file_name || '')),
      summary_json: JSON.stringify(rec.summary),
      validation_json: JSON.stringify(rec.validation),
      review_state: rec.review_state,
      review_reason: reason,
      ledger_row_id: l ? String(l.id) : '',
      ledger_note: l ? (l.note ? l.note + '; ' : '') + 'held on backfill: ' + reason : '',
    };
  });

  return {
    changes: changes,
    change_count: changes.length,
    rows_checked: rows.length,
    unreadable: unreadable,
    processed_folder_id: PROCESSED,
  };
};
