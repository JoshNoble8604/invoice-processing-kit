/* ===================================================================
 * FIN-RETAIN script-1 "Which rows are past seven years" - hand-written. Paste BELOW the
 * generated block in build/tray/FIN-RETAIN.js.
 *
 * Inputs (script variables):
 *   page1  $.steps.data-tables-1.elements   invoice_extractions, page 1
 *   page2  $.steps.data-tables-2.elements   page 2
 *
 * Returns archive [{ row_id, path, content }]: loop-1 writes each file to SharePoint
 * (sharepoint-1) and deletes the row only on its success branch. Nothing is deleted unarchived.
 * =================================================================== */
exports.step = function (input) {
  var plan = retentionPlan([input.page1, input.page2], new Date().toISOString(), 7, 50);
  // The path goes into the Graph URL: each folder and file name encoded ("Invoice Archive").
  plan.archive.forEach(function (a) { a.path = a.path.split('/').map(encodeURIComponent).join('/'); });
  return plan;
};
