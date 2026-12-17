/**
 * FIN-NSB script-1 "Work out the bill" - paste BELOW the generated block in build/tray/FIN-NSB.plan.js.
 * Finds the invoice's newest row in invoice_extractions (two list_rows pages) and plans the
 * NetSuite vendor bill for it. Returns the plan with the row, for script-2.
 */
exports.step = function (input) {
  var row = invoiceRowFor(input.drive_item_id, [input.rows1, input.rows2]);
  var plan = netsuiteBillPlan(row);
  plan.row = row;
  return plan;
};
