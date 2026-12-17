/* ===================================================================
 * FIN-NS script-1 "Work out what to ask NetSuite" - hand-written. Paste BELOW the generated
 * block in build/tray/FIN-NS.queries.js (netsuiteQueries and what it calls).
 *
 * Inputs (script variables):
 *   summary_json  $.steps.trigger.summary_json   WF-I's summary of the invoice (vendor name)
 *   fields_json   $.steps.trigger.fields_json    WF-I's fields (the PO number)
 *
 * Returns the two SuiteQL queries netsuite-1 (the purchase order, line by line) and
 * netsuite-2 (vendors sharing the vendor's longest word) run. Nothing here decides anything:
 * FIN-P's applyNetsuiteFindings does.
 * =================================================================== */
exports.step = function (input) {
  return netsuiteQueries(input.summary_json, input.fields_json);
};
