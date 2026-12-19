/**
 * FIN-API "Files: read the answer" - hand-written. Paste BELOW the generated block in
 * build/tray/FIN-API.files.js. answer is FIN-FILES' response, or { failed: true } when the call
 * failed (a file that is not there fails the call in the NetSuite store).
 */
exports.step = function (input) {
  var answer = input.answer && input.answer.response ? input.answer : null;
  var after = appFileAfter(input.first, answer, {
    drive: input.drive, inbox: input.inbox, wip: input.wip, processed: input.processed,
    exceptions: input.exceptions, evidence: input.evidence, archive: input.archive });
  after.need_download = !!after.download;
  return after;
};
