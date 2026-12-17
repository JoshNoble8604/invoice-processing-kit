/**
 * FIN-BACKFILL script-6 - hand-written. Paste BELOW build/tray/FIN-BACKFILL.parent.js.
 * (Brought into the repo 2026-12-11.) Reads the parent folder of the file looked up by
 * sharepoint-1; the Processed folder comes from the Configuration data (processed_folder_id).
 */
exports.step = function (input) {
  var PROCESSED = sharepointPlaces(input, ['processed_folder_id']).processed_folder_id;
  var body = (input.response && input.response.body) || {};
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  var parent = (body.parentReference && body.parentReference.id) || null;
  return { parent_id: parent, name: body.name || null, in_processed: parent === PROCESSED };
};
