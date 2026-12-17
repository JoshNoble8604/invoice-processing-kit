/* ===================================================================
 * FIN-P script-5 "Shape the extraction and pick the folder" - hand-written. Paste BELOW the
 * generated block in build/tray/FIN-P.field-boxes.js (invoiceFieldBoxes and its helpers).
 *
 * Inputs (script variables):
 *   r         $.steps.script-9.result            WF-I's record after the check against what is on file
 *   evidence  $.steps.script-2.result.evidence   every word the recogniser read, with its box
 *   tables    $.steps.script-2.result.tables     the tables the recogniser found
 *   layer     $.steps.script-2.result.layer_text the PDF's own text, '' when it has none
 *   ocr_text  $.steps.script-3.result.ocr_text   the transcript the model read
 *
 * Turns the record into table cells (strings) and decides where the PDF goes:
 * review_state 'pending' -> Exceptions, anything else -> Processed. Each field in fields_json
 * gains b, where it was printed, for the review app to draw on the page (invoiceFieldBoxes),
 * and words_json is what the next step files in Evidence/<drive_item_id>.json (evidenceRecord):
 * every word with its box, so a reviewer can fill a field from a box drawn on the page, and the
 * tables, text layer and transcript, so a later invoice from the vendor can be shown this one as
 * a worked example and this extraction can be run again on exactly what it read.
 * A response with neither review_state nor route is treated as a failure rather than filed
 * as processed. The boxes never stop a document: if they cannot be worked out, the fields
 * are stored without them. Fields too long for their cell give up the least useful parts
 * first (address boxes, the ship-to, long line descriptions) and say so under _fit. When lines
 * were given up (or WF-I kept only its first 40, sending the rest as all_lines_json), every line
 * goes into the Evidence file as line_items, so the review app can still show them all.
 * =================================================================== */
exports.step = function (input) {
  var SP = sharepointPlaces(input, ['processed_folder_id', 'exceptions_folder_id']);
  var PROCESSED = SP.processed_folder_id;
  var EXCEPTIONS = SP.exceptions_folder_id;
  var r = input.r;
  if (!r || typeof r !== 'object' || (!r.review_state && !r.route)) {
    throw new Error('WF-I returned no review_state or route: ' + String(JSON.stringify(r)).slice(0, 300));
  }
  function s(v) {
    if (v === undefined || v === null) { return ''; }
    return typeof v === 'string' ? v : JSON.stringify(v);
  }
  var fieldsJson = s(r.fields_json), boxed = 0, keptLines = null, allLines = null;
  try { allLines = r.all_lines_json ? JSON.parse(r.all_lines_json) : null; } catch (e) { allLines = null; }
  try {
    var fields = JSON.parse(fieldsJson);
    if (fields && Array.isArray(fields.line_items) && !allLines) { allLines = fields.line_items.slice(); }
    if (fields && typeof fields === 'object' && input.evidence && typeof input.evidence === 'object') {
      fields = invoiceFieldBoxes(fields, input.evidence);
      Object.keys(fields).forEach(function (k) { if (fields[k] && fields[k].b) { boxed++; } });
    }
    // A cell holds about 4,000 characters; a refused write would lose the whole invoice.
    var fit = fitFieldsToCell(fields);
    fieldsJson = JSON.stringify(fit.fields);
    keptLines = Array.isArray(fit.fields.line_items) ? fit.fields.line_items.length : null;
  } catch (e) { /* stored as WF-I returned it */ }
  // Lines the cell could not keep (WF-I's 40, then the cell fit) go to Evidence with the words.
  var lineItems = Array.isArray(allLines) && keptLines !== null && allLines.length > keptLines ? allLines : null;
  var wordsJson = '';
  try {
    var ev = evidenceRecord(input.evidence, input.tables, input.layer, input.ocr_text);
    if (lineItems) { ev.line_items = lineItems; }
    wordsJson = JSON.stringify(ev);
  } catch (e) { wordsJson = ''; }
  var pending = String(r.review_state || '').toLowerCase() === 'pending';
  return {
    doc_type: s(r.doc_type),
    summary_json: s(r.summary_json),
    fields_json: fieldsJson,
    fields_boxed: boxed,
    words_json: wordsJson,
    validation_json: s(r.validation_json),
    review_state: s(r.review_state),
    processed_at: s(r.processed_at) || new Date().toISOString(),
    route: s(r.route) || 'unknown',
    destination_folder_id: pending ? EXCEPTIONS : PROCESSED,
    destination_label: pending ? 'Exceptions' : 'Processed'
  };
};
