/* ===================================================================
 * FIN-NSIN script-3 "The intake row" - hand-written. Paste BELOW the generated FIN-NSIN block.
 *
 * Inputs: item $.steps.loop-1.value, outcome $.steps.storage-4.value (taken / failed: why),
 * drive $.steps.storage-5.value (SharePoint's reply to the upload, whose id is the item id; or 'none').
 * Returns { properties } for data-tables-2 create_row on netsuite_intake.
 * =================================================================== */
exports.step = function (input) {
  var o = String(input.outcome || 'failed: unknown');
  var d = input.drive, id = d && typeof d === 'object' ? String(d.id || '') : '';
  if (!id && typeof d === 'string' && d !== 'none') { try { id = String(JSON.parse(d).id || ''); } catch (e) { id = ''; } }
  var taken = o === 'taken' && !!id;
  if (o === 'taken' && !id) { o = 'failed: SharePoint did not say where it put the file'; }
  return { properties: netsuiteIntakeRow(input.item, taken ? 'taken' : 'failed', taken ? id : '',
    taken ? '' : o.replace(/^failed:\s*/, ''), new Date().toISOString()) };
};
