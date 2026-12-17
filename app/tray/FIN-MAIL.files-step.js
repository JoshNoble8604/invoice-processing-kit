/* ===================================================================
 * FIN-MAIL script-4 "The PDFs to take" - hand-written. Paste BELOW the generated FIN-MAIL block.
 *
 * Inputs: graph_atts $.steps.microsoft-outlook-4 (Graph: the message's attachments, with content), item
 * $.steps.loop-1.value, result $.steps.script-3.result. Returns { files: [{ name, sp_name,
 * content }], refused: [{ name, why }] }: loop-2 puts each of files in New Invoices.
 * =================================================================== */
exports.step = function (input) {
  var atts;
  try { atts = graphBody(input.graph_atts, 'Getting the attachments'); } catch (e) {
    // Fails closed: every PDF it meant to take is refused with why, so the email goes to Check.
    return { files: [], refused: ((input.result && input.result.take) || []).map(function (n) { return { name: n, why: e.message }; }) };
  }
  return mailFilesToTake(atts, input.item, input.result);
};
