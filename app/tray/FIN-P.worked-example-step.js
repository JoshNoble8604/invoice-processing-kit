/* ===================================================================
 * FIN-P script-15 "Write up the worked example" - hand-written. Paste BELOW the generated
 * block in build/tray/FIN-P.worked-example.js (workedExampleText and its helpers).
 *
 * Runs only when script-14 found an earlier invoice from this vendor whose line items a person
 * corrected, after sharepoint-4 fetched that invoice's Evidence file. Inputs:
 *   example   $.steps.script-14.result.example   { drive_item_id, vendor, file_name, lines }
 *   evidence  $.steps.sharepoint-4.response.body that invoice's Evidence (page words, and tables
 *                                                when it was read after they were kept)
 *
 * Returns { text, lines_json }: the example as prompt text for WF-I, and its corrected lines so
 * WF-I can catch a line copied from it. Never throws: an example that cannot be written up is
 * left out, and the invoice is read without one.
 * =================================================================== */
exports.step = function (input) {
  try {
    var ev = input.evidence;
    if (typeof ev === 'string') { try { ev = JSON.parse(ev); } catch (e) { ev = null; } }
    var text = workedExampleText(input.example, ev && typeof ev === 'object' ? ev : null);
    return { text: text, lines_json: text ? JSON.stringify(input.example.lines) : '[]' };
  } catch (e) {
    return { text: '', lines_json: '[]', error: String(e && e.message || e) };
  }
};
