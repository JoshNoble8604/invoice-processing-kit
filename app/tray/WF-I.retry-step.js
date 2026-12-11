/* ===================================================================
 * WF-I.script-retry — hand-written. Paste BELOW the generated block in
 * build/tray/WF-I.script-retry.js (mergeAmountsRetry, shapeInvoiceRecord and their helpers).
 *
 * Runs only on the branch where script-1 said needs_amounts_retry. Inputs:
 *   first  $.steps.script-1.result                 the first record, plus ex_json
 *   model  $.steps.merlin-generation-2.response    the amounts-only re-read, as text
 *   c      $.steps.trigger.data.classification
 *   auto_approve_limit, own_company_names   $.config.<same name>  the finance settings
 *   layer  $.steps.trigger.data.text_layer             the PDF's own text, '' when there is none
 *   trigger  $.steps.trigger                       the whole trigger; data.worked_example.lines_json is
 *                                                  the worked example's corrected lines, if any (optional)
 *
 * The field settings come from first.field_settings, as script-1 used them.
 *
 * script-1 already applied the learned fixes (first.ex_json is the fixed extraction, and
 * first.learned_json says which). The party fixes stand; a learned line fix stands only if the
 * re-read left the lines alone, since a reconciling re-read replaces them.
 *
 * The re-read is kept only if, with it, every total reconciles (mergeAmountsRetry). Either
 * way the result has the same shape as script-1's, so the response step reads one or the other.
 * =================================================================== */
// The finance settings, from the project's Configuration data, as the rows the rules read.
function settingsRows(input) {
  return ['auto_approve_limit', 'own_company_names'].filter(function (k) {
    return input[k] !== undefined && input[k] !== null && String(input[k]).trim() !== '';
  }).map(function (k) {
    return { properties: { 'Column 1': k, 'Column 2': String(input[k]) } };
  });
}

exports.step = function (input) {
  var first = input.first || {};
  var c = input.c || {};
  var raw = input.model;
  if (raw && typeof raw === 'object') { raw = raw.text || raw.content || raw.output || JSON.stringify(raw); }
  raw = String(raw || '');

  var ex = null, retry = null;
  try { ex = JSON.parse(first.ex_json || 'null'); } catch (e) { ex = null; }
  try {
    var a = raw.indexOf('{'), b = raw.lastIndexOf('}');
    retry = JSON.parse(a !== -1 && b > a ? raw.slice(a, b + 1) : raw);
  } catch (e) { retry = null; }
  if (!ex) { return first; }

  // The transcript is passed so a re-read that reconciles only by writing in figures the
  // page does not print is refused (mergeAmountsRetry).
  var page = withTextLayer(c.ocr_text || '', input.layer);
  var merged = mergeAmountsRetry(ex, retry, page);
  if (!merged.used) {
    var kept = JSON.parse(JSON.stringify(first));
    var v = JSON.parse(kept.validation_json || '{}');
    v.warnings = (v.warnings || []).concat([{ field: 'line_items',
      message: merged.unprinted
        ? 'Amounts were read a second time, but that read added figures not printed on the page ('
          + merged.unprinted.join(', ') + '), so the first read was kept'
        : 'Amounts were read a second time and still did not add up' }]);
    kept.validation_json = JSON.stringify(v);
    kept.amounts_reread = merged.unprinted ? 'added unprinted figures' : 'did not reconcile';
    return kept;
  }

  var learned = [];
  try { learned = JSON.parse(first.learned_json || '[]'); } catch (e) { learned = []; }
  var sameLines = JSON.stringify(merged.ex.line_items) === JSON.stringify(ex.line_items);
  learned = (Array.isArray(learned) ? learned : []).filter(function (a) { return a && (a.field !== 'line_items' || sameLines); });
  var t = (input.trigger && input.trigger.data) || input.trigger || {};
  var we = t.worked_example;
  if (typeof we === 'string') { try { we = JSON.parse(we); } catch (e) { we = null; } }
  var exampleLines = input.example_lines !== undefined ? input.example_lines
    : we && typeof we === 'object' && we.text ? we.lines_json : [];
  if (typeof exampleLines === 'string') { try { exampleLines = JSON.parse(exampleLines); } catch (e) { exampleLines = []; } }
  // The field settings script-1 used, as script-2 checked them.
  var fieldsIn = null;
  try { fieldsIn = first.field_settings ? JSON.parse(first.field_settings) : null; } catch (e) { fieldsIn = null; }
  var r = shapeInvoiceRecord(merged.ex, page, settingsRows(input), c,
    { learned: learned, exampleLines: Array.isArray(exampleLines) ? exampleLines : [], fields: fieldsIn });
  r.validation.warnings = (r.validation.warnings || []).concat([{ field: 'line_items',
    message: 'Amounts were read a second time because the first read did not add up; the second read reconciles' }]);
  return {
    doc_type: r.doc_type,
    file_name: c.file_name || null,
    route: r.summary.route,
    parse_error: null,
    needs_amounts_retry: false,
    amounts_reread: 'reconciled',
    learned_json: JSON.stringify(learned),
    summary_json: JSON.stringify(r.summary),
    fields_json: JSON.stringify(r.fields),
    all_lines_json: r.all_line_items ? JSON.stringify(r.all_line_items) : '',
    validation_json: JSON.stringify(r.validation),
    review_state: r.review_state,
    processed_at: new Date().toISOString(),
    summary: r.summary,
    validation: r.validation,
  };
};
