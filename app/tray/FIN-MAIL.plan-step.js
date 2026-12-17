/* ===================================================================
 * FIN-MAIL script-1 "Which emails are new" - hand-written. Paste BELOW the generated FIN-MAIL block.
 *
 * Inputs: graph_messages $.steps.microsoft-outlook-3 (Graph: the watched folder's messages, oldest first),
 * children $.steps.microsoft-outlook-2 (Graph: its subfolders), prefix $.steps.script-6.result.prefix,
 * taken $.steps.data-tables-1.elements (mail_intake), mail_columns $.config.mail_intake_columns,
 * mail_own $.config.mail_own_addresses (comma-separated: this mailbox's own addresses).
 * Returns { take, waiting, columns, folder_ids }: loop-1 handles each of take (each with its
 * attachments_url and move_url). Throws when mail_intake_columns is not set, so a run never
 * records emails it cannot find again (it would take them twice), and when Processed,
 * Not invoices or Check is missing, so no email is handled that could not be filed.
 * =================================================================== */
exports.step = function (input) {
  var cols = mailIntakeColumns(input.mail_columns);
  if (!cols) { throw new Error('mail_intake_columns is not set in the Configuration data: a JSON map of ' + MAIL_INTAKE_FIELDS.join(', ') + ' to mail_intake column ids'); }
  var own = String(input.mail_own || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  var folderIds = mailFolderIds(graphBody(input.children, 'Reading the mail folder\'s subfolders'));
  var messages = graphBody(input.graph_messages, 'Reading the mail folder');
  var plan = mailIntakePlan(messages, [input.taken], cols, { own: own, prefix: input.prefix, limit: Number(input.limit) || MAIL_INTAKE_DEFAULTS.limit });
  plan.columns = cols;
  plan.folder_ids = folderIds;
  return plan;
};
