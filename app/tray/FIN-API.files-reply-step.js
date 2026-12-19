/**
 * FIN-API "Files: the reply" - hand-written. Paste BELOW the generated block in
 * build/tray/FIN-API.files.js. download is FIN-FILES' answer to the PDF download ({ file }), or
 * empty when none was asked for or it failed.
 */
exports.step = function (input) {
  var download = input.download && input.download.file ? input.download : null;
  return appFileReply(input.after, download);
};
