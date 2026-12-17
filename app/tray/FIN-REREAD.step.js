/* ===================================================================
 * FIN-REREAD script-1 "Pick invoices to bring up to date" - hand-written. Paste BELOW the
 * generated block in build/tray/FIN-REREAD.js.
 *
 * Inputs (script variables):
 *   ext1, ext2  invoice_extractions list_rows pages (keyed by column id)
 *   limit       how many to do in this run (0 or absent: all)
 *
 * One-off and manual: the newest row of each invoice read before addresses were kept part by
 * part, oldest first. FIN-REREAD-ONE adds what today's read finds; a second run picks up only
 * what is still left.
 * =================================================================== */
exports.step = function (input) {
  var rows = (Array.isArray(input.ext1) ? input.ext1 : []).concat(Array.isArray(input.ext2) ? input.ext2 : []);
  var all = rowsNeedingReread(rows);
  var limit = Number(input.limit) || 0;
  var targets = limit > 0 ? all.slice(0, limit) : all;
  return { targets: targets, count: targets.length, remaining: all.length - targets.length, rows_read: rows.length };
};
