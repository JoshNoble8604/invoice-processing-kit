/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-REREAD.
 *
 * Pick the invoices on file not yet brought up to today's fields
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: rowsNeedingReread
 * =================================================================== */
/** The newest row of each invoice that has not been brought up to today's fields. */
function rowsNeedingReread(rows) {
  var newest = {};
  (rows || []).forEach(function (r) {
    var p = (r && r.properties) || {};
    var d = p['9WE8YL-EPJAO3'];
    if (!d) { return; }
    var at = String(p['W2WWD3-ZPLB2B'] || '');
    if (!newest[d] || at > newest[d].at || (at === newest[d].at && Number(r.id) > Number(newest[d].r.id))) { newest[d] = { at: at, r: r }; }
  });
  var out = [];
  Object.keys(newest).forEach(function (d) {
    var r = newest[d].r, p = r.properties, f = null;
    try { f = JSON.parse(p['KA4QOA-PX5KWB']); } catch (e) { f = null; }
    if (!f || typeof f !== 'object' || f._reread) { return; }
    if (Object.keys(f).some(function (k) { return /_Address_/.test(k); })) { return; }
    out.push({ row_id: String(r.id), drive_item_id: d, file_name: p['WWO2NY-WRVEGO'] || null });
  });
  out.sort(function (a, b) { return Number(a.row_id) - Number(b.row_id); });
  return out;
}
