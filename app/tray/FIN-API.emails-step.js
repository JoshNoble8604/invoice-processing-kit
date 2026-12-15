/* ===================================================================
 * FIN-API script-7 "The emails FIN-MAIL handled" - hand-written. Paste BELOW the generated
 * FIN-API.emails block.
 *
 * Inputs: rows $.steps.data-tables-30.elements (mail_intake), mail_columns
 * $.config.mail_intake_columns. Returns { ok, invoices, message } for trigger-reply-22 (the list is under invoices: the APIM reply schema allows no other).
 * =================================================================== */
exports.step = function (input) {
  return mailIntakeList([input.rows], mailIntakeColumns(input.mail_columns));
};
