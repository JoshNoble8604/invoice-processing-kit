/* ===================================================================
 * FIN-REJECT script-1 "Write the agent's brief" - hand-written. Paste BELOW the generated block
 * in build/tray/FIN-REJECT.brief.js.
 *
 * Inputs: trigger $.steps.trigger (data.drive_item_id), page1/page2 invoice_extractions.
 * draft: false means nothing goes to the model (boolean-condition-1). Nothing is sent from Tray:
 * the draft goes back to the person who handles the rejection.
 * =================================================================== */
exports.step = function (input) {
  var t = (input.trigger && input.trigger.data) || input.trigger || {};
  return rejectionBrief(invoiceRowFor(String(t.drive_item_id || ''), [input.page1, input.page2]));
};
