/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-BOXES.
 *
 * Pick the invoices on file that have no field boxes yet
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: rowsNeedingBoxes
 * =================================================================== */
/**
 * The invoices FIN-BOXES should give boxes to: the newest row per file whose fields_json has
 * fields and no box on any of them. Rows are list_rows elements keyed by column id.
 */
function rowsNeedingBoxes(rows) {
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
    if (!f || typeof f !== 'object') { return; }
    var keys = Object.keys(f).filter(function (k) { return f[k] && typeof f[k] === 'object' && !Array.isArray(f[k]) && 'v' in f[k]; });
    if (!keys.length || keys.some(function (k) { return f[k].b; })) { return; }
    out.push({ row_id: String(r.id), drive_item_id: d, file_name: p['WWO2NY-WRVEGO'] || null, fields_json: p['KA4QOA-PX5KWB'] });
  });
  out.sort(function (a, b) { return Number(a.row_id) - Number(b.row_id); });
  return out;
}
