/* ===================================================================
 * WF-I.script-1 — the step itself, hand-written. Paste BELOW the generated block in
 * build/tray/WF-I.script-1.js (which supplies shapeInvoiceRecord and everything it calls).
 *
 * Inputs (script variables):
 *   model  $.steps.merlin-generation-1.result        the extraction, as text
 *   c      $.steps.trigger.data.classification        WF-A's response (ocr_text, file_name,
 *                                                     classification_confidence, ocr_quality)
 *   auto_approve_limit, own_company_names   $.config.<same name>  the finance settings
 *   layer  $.steps.trigger.data.text_layer            the PDF's own text, '' when there is none
 *   trigger  $.steps.trigger                          the whole trigger, for the optional inputs below
 *                                                     (a caller that does not send them must not fail):
 *     data.learned        the fixes reviewers keep making, per vendor (FIN-P script-14,
 *                         learnedFixes), as JSON; '' or absent for none
 *     data.worked_example { text, lines_json }: the worked example the prompt showed, if any;
 *                         lines_json is its corrected lines, to catch a line copied from it
 *   fields  $.steps.script-2.result.field_settings   the field settings admins saved, as script-2
 *                                                     checked them ({ ok, version, settings, problem }):
 *                         custom fields are read and checked, hidden fields dropped, and settings
 *                         that failed their check hold the invoice. '' or absent: none applied.
 *
 * The learned fixes are applied to the extraction before any rule sees it (applyLearnedFixes),
 * and each one is said in the warnings, so the record shows what was changed and why.
 *
 * Everything that decides anything is in shapeInvoiceRecord, which has tests. This only
 * parses the model's JSON and serialises the result into the strings the extractions table
 * stores. An unparseable extraction is not dropped: it is written as a pending document
 * whose reason says the model's output could not be read, so a person sees it.
 * =================================================================== */
// A JSON input that may arrive as a string, an object or nothing.
function jsonInput(x, fallback) {
  if (x === undefined || x === null || x === '') { return fallback; }
  if (typeof x !== 'string') { return x; }
  try { return JSON.parse(x); } catch (e) { return fallback; }
}

// The finance settings, from the project's Configuration data, as the rows the rules read.
function settingsRows(input) {
  return ['auto_approve_limit', 'own_company_names'].filter(function (k) {
    return input[k] !== undefined && input[k] !== null && String(input[k]).trim() !== '';
  }).map(function (k) {
    return { properties: { 'Column 1': k, 'Column 2': String(input[k]) } };
  });
}

exports.step = function (input) {
  var c = input.c || {};
  var raw = input.model;
  if (raw && typeof raw === 'object') { raw = raw.text || raw.content || raw.output || JSON.stringify(raw); }
  raw = String(raw || '');

  var ex = null, parseError = null;
  try {
    var a = raw.indexOf('{'), b = raw.lastIndexOf('}');
    ex = JSON.parse(a !== -1 && b > a ? raw.slice(a, b + 1) : raw);
  } catch (e) {
    parseError = String((e && e.message) || e);
  }
  var now = new Date().toISOString();

  if (!ex) {
    return {
      doc_type: 'invoice',
      file_name: c.file_name || null,
      route: 'needs_review',
      parse_error: parseError,
      needs_amounts_retry: false,
      summary_json: JSON.stringify({ vendor_name: null, document_kind: 'invoice', payable: null, route: 'needs_review',
        classification_confidence: c.classification_confidence || null, ocr_quality: c.ocr_quality || null }),
      fields_json: JSON.stringify({}),
      validation_json: JSON.stringify({
        errors: [{ field: 'extraction', code: 'PARSE_ERROR', message: 'The extraction could not be read: ' + parseError }],
        warnings: [], low_confidence_fields: [], review_reason: 'The extraction could not be read',
      }),
      review_state: 'pending',
      processed_at: now,
    };
  }

  // What reviewers keep fixing for this vendor is fixed now, before the rules.
  var learned = { ex: ex, applied: [] };
  var t = (input.trigger && input.trigger.data) || input.trigger || {};
  var learnedIn = input.learned !== undefined ? input.learned : t.learned;
  try { learned = applyLearnedFixes(ex, jsonInput(learnedIn, null)); } catch (e) { learned = { ex: ex, applied: [] }; }
  ex = learned.ex;
  var we = jsonInput(t.worked_example, null);
  var exampleLines = jsonInput(input.example_lines !== undefined ? input.example_lines
    : we && typeof we === 'object' && we.text ? we.lines_json : [], []);
  // The model was shown the PDF's text layer too, so the on-page check looks there as well.
  var r = shapeInvoiceRecord(ex, withTextLayer(c.ocr_text, input.layer), settingsRows(input), c,
    { learned: learned.applied, exampleLines: Array.isArray(exampleLines) ? exampleLines : [], fields: jsonInput(input.fields, null) });
  // When the figures do not add up, the workflow asks once more for the amounts alone
  // (WF-I.amounts-prompt.txt) and the next step keeps that read only if it reconciles.
  var retry = needsAmountsRetry(ex);
  var amounts = {};
  AMOUNT_FIELDS.forEach(function (k) { if (ex[k] !== undefined) { amounts[k] = ex[k]; } });
  return {
    needs_amounts_retry: retry,
    ex_json: JSON.stringify(ex),
    // The learned fixes applied, for the retry step and the execution log.
    learned_json: JSON.stringify(learned.applied),
    // The field settings applied, for the retry step.
    field_settings: typeof input.fields === 'string' ? input.fields : input.fields ? JSON.stringify(input.fields) : '',
    amounts_json: JSON.stringify(amounts),
    // What the re-read is told it missed, by how much (amountsGapHint). Empty when nothing did.
    amounts_gap: retry ? amountsGapHint(ex) : '',
    doc_type: r.doc_type,
    file_name: c.file_name || null,
    route: r.summary.route,
    parse_error: null,
    summary_json: JSON.stringify(r.summary),
    fields_json: JSON.stringify(r.fields),
    // Every line when fields_json keeps only the first ones ('' otherwise); FIN-P files it in Evidence.
    all_lines_json: r.all_line_items ? JSON.stringify(r.all_line_items) : '',
    validation_json: JSON.stringify(r.validation),
    review_state: r.review_state,
    processed_at: now,
    // Unserialised copies, for the execution log and the Teams card if one is ever added.
    summary: r.summary,
    validation: r.validation,
  };
};
