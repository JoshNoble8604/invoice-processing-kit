/* ===================================================================
 * FIN-MAIL script-6 "Find the watched folder" - hand-written. Paste BELOW the generated FIN-MAIL block.
 *
 * Inputs: mailbox $.config.mail_mailbox (blank: the authentication's own mailbox; or a shared
 * mailbox's address), mail_folder $.config.mail_intake_folder ("AP Invoices", or one folder below it).
 * Returns { prefix, path, url }: microsoft-outlook-1 reads url (the top folder with its subfolders).
 * Throws when the folder is not set or is more than two folders deep.
 * =================================================================== */
exports.step = function (input) {
  return mailFolderLookup(input.mailbox, input.mail_folder);
};
