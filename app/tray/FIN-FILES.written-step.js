/* ===================================================================
 * FIN-FILES script-3 / script-4 "Answer as Graph would" - hand-written. Paste BELOW the
 * generated FIN-FILES block.
 *
 * Inputs (script variables):
 *   decision  $.steps.script-2.result
 *   soap      $.steps.netsuite-soap-2 (add) or $.steps.netsuite-soap-3 (update)
 * =================================================================== */
exports.step = function (input) {
  return fileStoreWritten(input.decision, input.soap);
};
