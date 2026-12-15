/* ===================================================================
 * FIN-MAIL script-3 "Where the email goes" - hand-written. Paste BELOW the generated FIN-MAIL block.
 *
 * Inputs: item $.steps.loop-1.value, model $.steps.storage-3.value (the model's answer, or
 * "none" when it was not asked or failed). Returns mailClassifyResult: { route: take |
 * not_invoices | check, kind, confidence, reason, take: [attachment names], folder }.
 * =================================================================== */
exports.step = function (input) {
  return mailClassifyResult(input.model === 'none' ? null : input.model, input.item);
};
