/**
 * FIN-LIST script-1 "Add this page to the list" - hand-written. Paste BELOW the generated
 * block in build/tray/FIN-LIST.page-rows.js (listedRow and its helpers).
 *
 * Adds one page of invoice_extractions rows (list_rows keyed by column id) to what has been
 * read so far, each trimmed by listedRow to what the check against invoices already on file,
 * the vendor memory and the learned fixes need, and says whether there is another page. Never throws: a row it cannot read is
 * simply not on file. Stops after 40 pages as a guard against a cursor that never ends, and
 * says so (truncated).
 */
exports.step = function (input) {
  var MAX_PAGES = 40;
  var page = input.page || {};
  var prev = (input.prev && Array.isArray(input.prev.rows)) ? input.prev : { rows: [], pages: 0 };
  var add = (page.elements || []).map(function (e) {
    try { return listedRow(e); } catch (x) { return null; }
  }).filter(Boolean);
  var info = page.pageInfo || {};
  var pages = (Number(prev.pages) || 0) + 1;
  var next = !!(info.hasNextPage && info.endCursor);
  return {
    rows: prev.rows.concat(add),
    pages: pages,
    cursor: info.endCursor || '',
    more: next && pages < MAX_PAGES,
    truncated: next && pages >= MAX_PAGES
  };
};
