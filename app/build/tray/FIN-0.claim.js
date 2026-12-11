/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-0.claim.
 *
 * Which files to pick up from New Invoices, from the drive and folders in the Configuration data
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: SHAREPOINT_PLACE_KEYS, sharepointPlaces
 * =================================================================== */
/** The Configuration data keys naming the SharePoint drive and folders the pipeline uses. */
var SHAREPOINT_PLACE_KEYS = ['sharepoint_drive_id', 'inbox_folder_id', 'wip_folder_id', 'processed_folder_id',
  'exceptions_folder_id', 'evidence_folder_id'];

/**
 * The SharePoint drive and folders a step needs, from the step's input (each is a script
 * variable set to $.config.<key>). Until 2026-12-11 they were literals in every script, so a
 * copy of the project (staging, a customer's) worked on production's folders. Fails closed:
 * a step that is missing one throws rather than guess, because a wrong folder moves real
 * invoices.
 */
function sharepointPlaces(input, keys) {
  var out = {};
  var missing = [];
  (keys || SHAREPOINT_PLACE_KEYS).forEach(function (k) {
    var v = input && typeof input[k] === 'string' ? input[k].trim() : '';
    if (!v || v.indexOf('{') !== -1) missing.push(k); else out[k] = v;
  });
  if (missing.length) throw new Error('This step needs ' + missing.join(', ') + ' in the project Configuration data.');
  return out;
}
