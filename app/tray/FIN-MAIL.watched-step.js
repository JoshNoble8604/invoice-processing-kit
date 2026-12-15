/* ===================================================================
 * FIN-MAIL script-7 "The watched folder" - hand-written. Paste BELOW the generated FIN-MAIL block.
 *
 * Inputs: lookup $.steps.script-6.result, top $.steps.microsoft-outlook-1 (Graph: the top folder and its
 * subfolders), mail_folder $.config.mail_intake_folder.
 * Returns { id, children_url, messages_url }: microsoft-outlook-2 reads its subfolders, -3 its mail.
 * Throws when the folder is not in the mailbox, so a misnamed folder stops the run, loudly.
 * =================================================================== */
exports.step = function (input) {
  return mailWatchedFolder(input.lookup, graphBody(input.top, 'Looking up the mail folder'), input.mail_folder);
};
