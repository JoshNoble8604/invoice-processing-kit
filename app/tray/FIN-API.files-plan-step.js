/**
 * FIN-API "Files: what to ask the file store" - hand-written. Paste BELOW the generated block in
 * build/tray/FIN-API.files.js. The review app's file request (action "files", read and signed in
 * script-1) as one FIN-FILES request, built from this environment's folder ids (appFileFirst).
 */
exports.step = function (input) {
  var first = appFileFirst(input.files_input, folderConfig(input));
  // FIN-FILES refuses a request it cannot read, so a refused one still asks for nothing real.
  if (!first.ok) { first.req = { method: 'GET', endpoint: '' }; }
  return first;
};
function folderConfig(input) {
  return { drive: input.drive, inbox: input.inbox, wip: input.wip, processed: input.processed,
    exceptions: input.exceptions, evidence: input.evidence, archive: input.archive };
}
