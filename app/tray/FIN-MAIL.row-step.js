/* ===================================================================
 * FIN-MAIL script-5 "The intake row" - hand-written. Paste BELOW the generated FIN-MAIL block.
 *
 * Inputs: item $.steps.loop-1.value, result $.steps.script-3.result, put $.steps.storage-7.value
 * (one entry per file loop-2 tried: { name, sp_name, ok, drive }), refused $.steps.storage-8.value
 * (script-4's refused, or [] when no files were looked for), columns $.steps.script-1.result.columns.
 * folder_ids $.steps.script-1.result.folder_ids (Processed, Not invoices, Check by name).
 * Returns { properties, folder, folder_id, route }: data-tables-2 writes the row, microsoft-outlook-5
 * moves the email to folder_id.
 * =================================================================== */
exports.step = function (input) {
  var put = Array.isArray(input.put) ? input.put : [];
  var files = put.map(function (p) {
    var d = p && p.drive, id = d && typeof d === 'object' ? String(d.id || '') : '';
    if (!id && typeof d === 'string') { try { id = String(JSON.parse(d).id || ''); } catch (e) { id = ''; } }
    var ok = !!(p && p.ok && id);
    return { name: p && p.name, sp_name: p && p.sp_name, drive_item_id: ok ? id : '', ok: ok, why: ok ? '' : (p && p.ok ? 'SharePoint did not say where it put the file' : 'SharePoint would not take the file') };
  });
  (Array.isArray(input.refused) ? input.refused : []).forEach(function (r) { files.push({ name: r.name, sp_name: '', drive_item_id: '', ok: false, why: r.why }); });
  var o = mailOutcome(input.result, files);
  // Filed under this environment's own intake folder ($.config.mail_intake_folder).
  o.folder = mailFolderIn(input.mail_folder, o.folder);
  var r = { route: o.route, kind: input.result && input.result.kind, confidence: input.result && input.result.confidence, folder: o.folder, reason: o.detail };
  var ids = input.folder_ids || {};
  var folderId = ids[String(o.folder).split('/').pop()] || ids.Check || '';
  return { properties: mailIntakeRow(input.columns, input.item, r, files, o.detail, new Date().toISOString()), folder: o.folder, folder_id: folderId, route: o.route };
};
