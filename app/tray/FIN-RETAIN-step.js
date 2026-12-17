/**
 * FIN-RETAIN script-1 "What to archive, and what to delete" - hand-written. Paste BELOW the
 * generated block in build/tray/FIN-RETAIN.js. (Daily since 2026-12-11; was monthly, 7 years.)
 *
 * Inputs (script variables):
 *   page                $.steps.data-tables-1          one page of invoice_extractions (1,000 rows)
 *   archive_after_days  $.config.archive_after_days    default 90
 *
 * Each run reads the page after the last one (storage retain_cursor), and starts again at the
 * top after the last page, so every row is looked at every few days. A page with more due rows
 * than one run takes is read again next run (cursor not moved).
 *
 * Returns archive [{ row_id, path, content, fields_json, validation_json }]: loop-1 writes each
 * file to SharePoint (sharepoint-1) and only on its success cuts the row down (data-tables-3/4).
 * expire [row_id]: loop-2 deletes archived rows past seven years (their file is already written).
 * cursor: where the next run starts.
 */
exports.step = function (input) {
  var page = input.page || {};
  var plan = archivePlan([page.elements], new Date().toISOString(),
    { days: Number(input.archive_after_days) || ARCHIVE_AFTER_DAYS, years: 7, limit: 50 });
  // The file goes under this environment's archive folder ($.config.archive_folder_id), so the
  // URL path drops the "Invoice Archive/" the row records; each name is encoded.
  plan.archive.forEach(function (a) { a.url_path = a.path.replace(/^Invoice Archive\//, '').split('/').map(encodeURIComponent).join('/'); });
  var info = page.pageInfo || {};
  plan.cursor = plan.more ? String(input.cursor || '') : (info.hasNextPage && info.endCursor ? String(info.endCursor) : '');
  return plan;
};
