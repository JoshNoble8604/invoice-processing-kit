/* ===================================================================
 * FIN-P "Recheck after write" - hand-written. Paste BELOW the generated block in
 * build/tray/FIN-P.recheck.js (recheckAfterWrite and everything it calls).
 *
 * Inputs (script variables):
 *   first     $.steps.script-9.result         the record as written (summary_json, validation_json,
 *                                             review_state, route, ledger_note)
 *   state     $.steps.call-workflow-28.response        every invoice_extractions row, read AFTER the write
 *   drive_item_id  $.steps.script-1.result.drive_item_id
 *   row_id    $.steps.data-tables-2.id        the row just written
 *
 * Only parses and serialises; recheckAfterWrite decides. Returns the state the folder move
 * and the ledger use, and whether the row just written must be updated.
 * =================================================================== */
exports.step = function (input) {
  var SP = sharepointPlaces(input, ['processed_folder_id', 'exceptions_folder_id']);
  var PROCESSED = SP.processed_folder_id;
  var EXCEPTIONS = SP.exceptions_folder_id;
  var first = input.first || {};
  var selfId = input.drive_item_id;
  var selfRow = Number(input.row_id);

  // Newest row per drive item; rows whose summary cannot be read are skipped.
  var newest = {};
  ((input.state && input.state.rows) || []).forEach(function (row) {
    if (!row || !row.drive_item_id || !row.summary_json) { return; }
    var summary;
    try { summary = JSON.parse(row.summary_json); } catch (e) { return; }
    var id = Number(row.id);
    var cur = newest[row.drive_item_id];
    if (!cur || id > cur.row_id) {
      newest[row.drive_item_id] = { row_id: id, drive_item_id: row.drive_item_id, file_name: row.file_name, summary: summary,
        review_state: row.review_state === undefined ? undefined : (row.review_state || null) };
    }
  });
  var rows = Object.keys(newest).map(function (k) { return newest[k]; });

  var record = {
    summary: JSON.parse(first.summary_json || '{}'),
    validation: JSON.parse(first.validation_json || '{}'),
    review_state: first.review_state,
  };
  var out = recheckAfterWrite(record, rows, selfId, selfRow);
  var changed = out.review_state !== first.review_state;
  var pending = String(out.review_state || '').toLowerCase() === 'pending';
  return {
    changed: changed,
    review_state: out.review_state,
    route: changed ? (out.summary.route || 'needs_review') : (first.route || 'unknown'),
    summary_json: JSON.stringify(out.summary),
    validation_json: JSON.stringify(out.validation),
    ledger_note: changed
      ? (first.ledger_note ? first.ledger_note + '; ' : '') + 'held after write: ' + out.validation.review_reason
      : (first.ledger_note || ''),
    destination_folder_id: pending ? EXCEPTIONS : PROCESSED,
    destination_label: pending ? 'Exceptions' : 'Processed',
    rows_checked: rows.length,
  };
};
