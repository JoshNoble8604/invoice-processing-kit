/**
 * FIN-NSB script-3 "Record the attach" - paste BELOW the generated block in build/tray/FIN-NSB.attach.js.
 * Runs only when a bill exists and a route is set up (boolean-condition-3: attach.ok).
 *
 * Inputs (script variables):
 *   reply   $.steps.storage-6.value      the RESTlet's attach_to_bill reply, or the error netsuite-4 left,
 *                                        or { via: 'soap', file, update, error } from the SOAP route
 *   event   $.steps.script-2.result.event   the bill's audit event (who, which invoice)
 *   attach  $.steps.script-2.result.attach  { bill_id, drive_item_id, file_name }
 * Returns the invoice_events row data-tables-5 appends: action netsuite_attach, attached / failed.
 * A failed attach never undoes the bill; it is in the audit log for someone to retry.
 */
exports.step = function (input) {
  return netsuiteAttachEvent(input.reply || null, input.event || {}, input.attach || {}, new Date().toISOString());
};
