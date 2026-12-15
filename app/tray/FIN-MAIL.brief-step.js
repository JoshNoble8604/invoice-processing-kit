/* ===================================================================
 * FIN-MAIL script-2 "What the model reads" - hand-written. Paste BELOW the generated FIN-MAIL block.
 *
 * Input: item $.steps.loop-1.value. Returns { ask, brief }: the model is asked only when the
 * screen let the email through (a PDF attached, not an auto-reply, not our own mail).
 * =================================================================== */
exports.step = function (input) {
  var it = input.item || {};
  return { ask: !!(it.screen && it.screen.decision === 'classify'), brief: mailClassifyBrief(it) };
};
