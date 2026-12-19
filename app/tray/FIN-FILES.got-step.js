/* ===================================================================
 * FIN-FILES script-5 "Answer with the file" - hand-written. Paste BELOW the generated FIN-FILES
 * block.
 *
 * Inputs (script variables):
 *   plan      $.steps.script-1.result
 *   decision  $.steps.script-2.result        (a find; absent for a download)
 *   file      the Tray file made from NetSuite's content
 * =================================================================== */
exports.step = function (input) {
  return fileStoreGot(input.plan, input.decision || null, input.file);
};
