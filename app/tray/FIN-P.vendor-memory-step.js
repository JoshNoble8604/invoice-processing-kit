/* ===================================================================
 * FIN-P script-14 "Learn from reviewers' past corrections" - hand-written. Paste BELOW the
 * generated block in build/tray/FIN-P.vendor-memory.js (vendorMemory, learnedFixes,
 * workedExampleFor and their helpers).
 *
 * Runs after the invoices on file have been listed (FIN-LIST) and before WF-I. Inputs:
 *   state     $.steps.call-workflow-26.response   { rows } as FIN-LIST lists them (listedRow)
 *   ocr_text  $.steps.script-3.result.ocr_text     this invoice's page text, to find its vendor
 *   own_company_names  $.config.own_company_names  our own names, never taken for the vendor
 *   (FIN-REREAD-ONE, added 2026-12-10) trigger  $.steps.trigger: when it carries data.drive_item_id,
 *     that invoice's own row is left out (an invoice re-read never learns from itself or is its own
 *     worked example), and data.rules.own_company_names (the Rules page) adds to our names.
 *
 * Returns three things WF-I uses:
 *   memory         what kind of mistake reviewers corrected, per vendor (vendorMemory); for the prompt
 *   learned_json   the fixes reviewers keep making, per vendor (learnedFixes); WF-I applies them
 *                  to the extraction before the rules
 *   example        the earlier invoice to show the model as a worked example (workedExampleFor),
 *                  or null; has_example and example_file say whether and which Evidence file to fetch
 * Never throws: whatever cannot be built is left out, and the invoice is read as it would have
 * been without it.
 * =================================================================== */
exports.step = function (input) {
  var rows = (input.state && Array.isArray(input.state.rows)) ? input.state.rows : [];
  var t = input.trigger && typeof input.trigger === 'object' ? (input.trigger.data || input.trigger) : null;
  var self = t && t.drive_item_id ? String(t.drive_item_id) : '';
  if (self) { rows = rows.filter(function (r) { return !r || String(r.drive_item_id) !== self; }); }
  var ruleNames = t && t.rules && Array.isArray(t.rules.own_company_names) ? t.rules.own_company_names : [];
  var out = { memory: '', vendors: 0, corrections: 0, learned_json: '', learned_vendors: 0,
    has_example: false, example: null, example_file: '', example_lines_json: '[]' };
  try {
    var m = vendorMemory(rows);
    out.memory = m.text; out.vendors = m.vendors; out.corrections = m.corrections;
  } catch (e) { out.memory_error = String(e && e.message || e); }
  try {
    var l = learnedFixes(rows);
    out.learned_vendors = Object.keys(l.names).length;
    out.learned_json = out.learned_vendors ? JSON.stringify(l) : '';
  } catch (e) { out.learned_error = String(e && e.message || e); }
  try {
    var own = String(input.own_company_names || '').split(/[,;\n]/).map(function (x) { return x.trim(); }).filter(Boolean).concat(ruleNames.map(String));
    var ex = workedExampleFor(rows, input.ocr_text, own.length ? own : null);
    if (ex) {
      out.has_example = true;
      out.example = ex;
      out.example_file = String(ex.drive_item_id) + '.json';
      out.example_lines_json = JSON.stringify(ex.lines);
    }
  } catch (e) { out.example_error = String(e && e.message || e); }
  return out;
};
