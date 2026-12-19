/* ===================================================================
 * FIN-FILES script-1 "What is asked, and how this store does it" - hand-written. Paste BELOW
 * the generated FIN-FILES block.
 *
 * Inputs (script variables):
 *   trigger     $.steps.trigger            the caller's request (nested under data from a caller)
 *   file_store  $.config.file_store         sharepoint (default) or netsuite
 * =================================================================== */
exports.step = function (input) {
  var t = (input.trigger && input.trigger.data) || input.trigger || {};
  var plan = fileStorePlan(t, input.file_store);
  // Always said, so "Did a file come with it?" has a value to test.
  plan.binary = !!plan.binary;
  return plan;
};
