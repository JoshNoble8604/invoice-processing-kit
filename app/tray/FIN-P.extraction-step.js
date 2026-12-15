/* ===================================================================
 * FIN-P "File what was read beside the PDF" - hand-written, standalone.
 *
 * Inputs (script variables):
 *   record     $.steps.script-12.result        the record as filed (summary_json, validation_json,
 *                                              review_state, destination_folder_id)
 *   fields     $.steps.script-5.result.fields_json   the fields as read, with where each was read
 *   file_name  $.steps.script-1.result.file_name
 *   drive_item_id  $.steps.script-1.result.drive_item_id
 *
 * Returns the JSON written as <name>.json next to the PDF in Processed or Exceptions, so anyone
 * opening the folder sees what was read beside the document it came from. The invoice_extractions
 * row stays the record; this file is a copy for people, and FIN-API moves it with the PDF.
 * =================================================================== */
exports.step = function (input) {
  var r = input.record || {};
  var parse = function (s, d) { try { return typeof s === 'string' && s ? JSON.parse(s) : (s && typeof s === 'object' ? s : d); } catch (e) { return d; } };
  var validation = parse(r.validation_json, {});
  return {
    folder_id: r.destination_folder_id,
    file: extractionFileName(input.file_name, input.drive_item_id),
    json: JSON.stringify({
      source_pdf: input.file_name || null,
      drive_item_id: input.drive_item_id || null,
      read_at: new Date().toISOString(),
      review_state: r.review_state || null,
      review_reason: validation.review_reason || null,
      summary: parse(r.summary_json, {}),
      fields: parse(input.fields, null),
      checks: validation
    }, null, 2)
  };
};

/** Kingfisher_KCE-5521.pdf -> Kingfisher_KCE-5521.json; characters SharePoint refuses in a name become _. */
function extractionFileName(name, id) {
  var base = String(name || id || 'invoice').replace(/\.pdf$/i, '');
  return base.replace(/["*:<>?\/\\|#%]/g, '_') + '.json';
}
