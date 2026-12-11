/* ===================================================================
 * FIN-NSIN script-1 "What to ask NetSuite" - hand-written. Paste BELOW the generated FIN-NSIN block.
 *
 * Inputs: folders (static, comma-separated File Cabinet folder ids; -10 is "Attachments Received",
 * where email capture files a ticket's attachments), limit (static), trigger $.steps.trigger.
 * A manual test fire may pass { folders, limit } on the trigger to override them for that run.
 * =================================================================== */
exports.step = function (input) {
  var t = input.trigger || {};
  var folders = String(t.folders || input.folders || '-10').split(',');
  var limit = Number(t.limit || input.limit) || 10;
  return { sql: netsuiteIntakeSql(folders), limit: limit };
};
