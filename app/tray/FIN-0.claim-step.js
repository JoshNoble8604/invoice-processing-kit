/**
 * FIN-0 script-1 "Work out what to pick up" - hand-written. Paste BELOW the generated block in
 * build/tray/FIN-0.claim.js. (Brought into the repo 2026-12-11; it was only in Tray before.)
 *
 * Reads { only_names?: string[], limit?: number } from whichever trigger shape arrived
 * (flat from a caller, nested under data from a test fire). At most 20 files are claimed per
 * run. Builds the New Invoices and WIP listing URLs and stamps the claim time, which the
 * claim move writes into the file's lastModifiedDateTime (a Graph move does not change it on
 * its own), so the WIP age check can read how long a file has been claimed.
 *
 * The drive and folders come from the project Configuration data (script variables
 * sharepoint_drive_id, inbox_folder_id, wip_folder_id).
 */
exports.step = function (input) {
  var MAX_PER_RUN = 20;
  var SP = sharepointPlaces(input, ['sharepoint_drive_id', 'inbox_folder_id', 'wip_folder_id']);
  var t = input.t || {};
  var d = (t.data && typeof t.data === 'object') ? t.data : t;
  var names = d.only_names;
  if (typeof names === 'string') { try { names = JSON.parse(names); } catch (e) { names = [names]; } }
  names = Array.isArray(names) ? names.map(function (n) { return String(n).trim(); }).filter(Boolean) : [];
  var limit = parseInt(d.limit, 10);
  limit = isNaN(limit) || limit <= 0 ? MAX_PER_RUN : Math.min(limit, MAX_PER_RUN);
  var base = 'https://graph.microsoft.com/v1.0/drives/' + SP.sharepoint_drive_id + '/items/';
  var sel = '/children?$top=200&$select=id,name,eTag,size,file,folder,lastModifiedDateTime';
  return {
    only_names: names,
    limit: limit,
    first_url: base + SP.inbox_folder_id + sel,
    wip_url: base + SP.wip_folder_id + sel,
    claimed_at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
  };
};
