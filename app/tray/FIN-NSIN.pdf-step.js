/* ===================================================================
 * FIN-NSIN script-4 "Is it a PDF" - hand-written. Paste BELOW the generated FIN-NSIN block.
 *
 * Inputs (script variables; Current Run storage, cleared for each file):
 *   reply   $.steps.storage-12.value   the RESTlet's get_file reply, when netsuite_restlet_url is set
 *   record  $.steps.storage-13.value   the SOAP file record, the fallback when it is not
 * ok only when the content is a PDF: nothing else goes to New Invoices (netsuiteFileContent).
 * =================================================================== */
exports.step = function (input) {
  return netsuiteFileContent(input.reply || null, input.record || null);
};
