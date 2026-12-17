/* ===================================================================
 * FIN-BOXES-ONE script-1 "Add boxes from the OCR" - hand-written. Paste BELOW the generated
 * block in build/tray/FIN-BOXES-ONE.js (backfillFieldBoxes and its helpers).
 *
 * Inputs (script variables):
 *   row_id    $.steps.trigger.data.row_id            the row FIN-BOXES picked
 *   ext1      $.steps.data-tables-2.elements         invoice_extractions, read just now (keyed by column id)
 *   ext2      $.steps.data-tables-3.elements         its second page
 *   evidence  $.steps.call-workflow-1.response       DP-READ's reading of the file, every word boxed
 *
 * The row's fields are read here, after the OCR, not taken from FIN-BOXES: a reviewer may
 * have decided the invoice since FIN-BOXES listed it, and their corrections must not be
 * written over. Adds a box to each field found in the reading and returns the page words for
 * Evidence. Values, confidences and reviewers' marks are untouched. boxed 0 means write
 * nothing, and so does a row that already has boxes.
 * =================================================================== */
exports.step = function (input) {
  var rows = (Array.isArray(input.ext1) ? input.ext1 : []).concat(Array.isArray(input.ext2) ? input.ext2 : []);
  var row = rows.filter(function (r) { return r && String(r.id) === String(input.row_id); })[0];
  var fieldsJson = row && row.properties ? row.properties['KA4QOA-PX5KWB'] : null;
  var current = null;
  try { current = fieldsJson ? JSON.parse(fieldsJson) : null; } catch (e) { current = null; }
  if (!current || typeof current !== 'object') { return { fields_json: '', words_json: '', boxed: 0, skipped: 'row not found or unreadable' }; }
  var already = Object.keys(current).some(function (k) { return current[k] && typeof current[k] === 'object' && current[k].b; });
  if (already) { return { fields_json: fieldsJson, words_json: '', boxed: 0, skipped: 'already has boxes' }; }
  var ev = input.evidence && typeof input.evidence === 'object' && Array.isArray(input.evidence.pages) ? input.evidence : null;
  var out = backfillFieldBoxes(fieldsJson, ev);
  return { fields_json: out.fields_json, words_json: out.words_json, boxed: out.boxed, pages: ev ? ev.pages.length : 0 };
};
