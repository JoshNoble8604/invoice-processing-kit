/* ===================================================================
 * FIN-NSPAY script-1 "Which bills changed in NetSuite" - hand-written. Paste BELOW the
 * generated block in build/tray/FIN-NSPAY.js.
 *
 * Inputs (script variables):
 *   page1  $.steps.data-tables-1.elements   invoice_extractions, page 1
 *   page2  $.steps.data-tables-2.elements   page 2
 *   bills  $.steps.storage-3.value          netsuite-1's rows, or 'none' when NetSuite failed
 *
 * Returns updates [{ row_id, validation_json }] for loop-1 to write: only bills whose status
 * changed. NetSuite failing changes nothing (fail closed: no bill is marked missing or paid).
 * =================================================================== */
exports.step = function (input) {
  var bills = input.bills === 'none' ? undefined : input.bills;
  return netsuitePaymentUpdates([input.page1, input.page2], bills, new Date().toISOString());
};
