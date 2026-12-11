/* ===================================================================
 * FIN-NSIN script-4 "Is it a PDF" - hand-written. Paste BELOW the generated FIN-NSIN block.
 *
 * Input: record $.steps.netsuite-soap-1.record (the file record; content is base64).
 * ok only when the content is a PDF ("%PDF-" is "JVBERi0" in base64): nothing else goes to New Invoices.
 * =================================================================== */
exports.step = function (input) {
  var r = input.record || {};
  var c = typeof r.content === 'string' ? r.content.replace(/\s+/g, '') : '';
  return { ok: c.indexOf('JVBERi0') === 0, content: c, why: c ? 'NetSuite gave a file that is not a PDF' : 'NetSuite gave no file content' };
};
