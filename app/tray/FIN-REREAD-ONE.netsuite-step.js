/* ===================================================================
 * FIN-REREAD-ONE script-11 "Check NetSuite again on what it now says" - hand-written. Paste
 * BELOW the generated block in build/tray/FIN-REREAD-ONE.netsuite.js.
 *
 * Inputs (script variables):
 *   trigger   $.steps.trigger                the whole trigger (data.rules: the Rules page)
 *   plan      $.steps.script-2.result        what the re-read will write: summary_json,
 *                                            fields_json, validation_json
 *   netsuite  $.steps.storage-8.value        FIN-NS's answer for the corrected vendor and PO,
 *                                            or { error } when NetSuite could not be asked
 *
 * Only on "Read it again" from the app (mode replace). The earlier NetSuite findings are dropped
 * and the new ones added, so a corrected vendor or PO is checked afresh; an unreachable NetSuite
 * holds the invoice (fail closed). validation_json '' means use script-2's unchanged.
 * =================================================================== */
exports.step = function (input) {
  var t = (input.trigger && input.trigger.data) || input.trigger || {};
  var p = input.plan || {};
  var out = rereadNetsuite(p.validation_json, p.summary_json, p.fields_json, input.netsuite, t.rules && typeof t.rules === 'object' ? t.rules : null);
  return { validation_json: out.validation_json || String(p.validation_json || ''), held: out.held, rechecked: !!out.validation_json };
};
