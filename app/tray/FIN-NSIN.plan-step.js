/* ===================================================================
 * FIN-NSIN script-2 "Which files are new" - hand-written. Paste BELOW the generated FIN-NSIN block.
 *
 * Inputs: rows $.steps.netsuite-1 (SuiteQL result), taken $.steps.data-tables-1.elements
 * (netsuite_intake), limit $.steps.script-1.result.limit.
 * Returns { take, skipped, waiting }: loop-1 takes each of take into New Invoices.
 * =================================================================== */
exports.step = function (input) {
  return netsuiteIntakePlan(suiteqlRows(input.rows && input.rows.result !== undefined ? input.rows.result : input.rows), [input.taken], { limit: Number(input.limit) || 10 });
};
