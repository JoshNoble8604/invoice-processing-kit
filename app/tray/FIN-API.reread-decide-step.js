/* ===================================================================
 * FIN-API script-5 "Read it again, start it again, or refuse" - hand-written. Paste BELOW the
 * generated block in build/tray/FIN-API.reread-decide.js.
 *
 * FIN-API action "reread" (added 2026-12-10). Inputs (script variables):
 *   req    $.steps.script-1.result.reread_out   who asked, refused already if they may not
 *   ext1   $.steps.data-tables-25.elements      invoice_extractions page 1
 *   ext2   $.steps.data-tables-26.elements      page 2
 *   led1   $.steps.data-tables-27.elements      invoice_ledger page 1
 *   led2   $.steps.data-tables-28.elements      page 2
 *
 * Returns rereadDecide's answer: { ok, mode ('replace' | 'restart' | ''), message, call (for
 * FIN-REREAD-ONE), restart ({ graph_endpoint, target_folder_id } to move the PDF back to New
 * Invoices), event (for invoice_events, allowed or refused) }.
 * =================================================================== */
exports.step = function (input) {
  var ext = (Array.isArray(input.ext1) ? input.ext1 : []).concat(Array.isArray(input.ext2) ? input.ext2 : []);
  var led = (Array.isArray(input.led1) ? input.led1 : []).concat(Array.isArray(input.led2) ? input.led2 : []);
  var out = rereadDecide(input.req || null, ext, led, new Date().toISOString(),
    sharepointPlaces(input, ['sharepoint_drive_id', 'inbox_folder_id']));
  // Empty objects rather than null, so every path the steps after this one read resolves.
  return { ok: out.ok, mode: out.mode, message: out.message, call: out.call || { drive_item_id: '' },
    restart: out.restart || { graph_endpoint: '', target_folder_id: '' }, event: out.event };
};
