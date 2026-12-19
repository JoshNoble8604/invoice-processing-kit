/* ===================================================================
 * FIN-FILES script-2 "What to do in the File Cabinet" - hand-written. Paste BELOW the generated
 * FIN-FILES block.
 *
 * Inputs (script variables):
 *   plan     $.steps.script-1.result
 *   rows     $.steps.netsuite-1               the SuiteQL reply
 *   content  $.steps.storage-2.value          the uploaded file as base64, when one came
 * A refusal (404, 412) fails the run, so the caller's error path runs as it would for Graph.
 * =================================================================== */
exports.step = function (input) {
  var plan = Object.assign({}, input.plan || {});
  if (plan.binary) { plan.content_base64 = input.content || null; }
  var d = fileStoreDecide(plan, input.rows);
  if (d.action === 'fail') { throw new Error(d.message); }
  return d;
};
