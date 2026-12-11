/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-RETAIN.
 *
 * Which invoice rows are past seven years and settled, to archive
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: EXTRACTION_COLUMNS, RETENTION_OPEN, retentionPlan
 * =================================================================== */
/** invoice_extractions' columns, by key, for archive files people can read. */
var EXTRACTION_COLUMNS = { '9WE8YL-EPJAO3': 'drive_item_id', 'WWO2NY-WRVEGO': 'file_name', 'NG682Y-L4NK5X': 'doc_type',
  'MYO6LG-5WW64X': 'summary_json', 'KA4QOA-PX5KWB': 'fields_json', 'OZLW2E-6OGXGW': 'validation_json',
  'NGVEEZ-QZYAXK': 'review_state', 'W2WWD3-ZPLB2B': 'processed_at' };

var RETENTION_OPEN = { pending: 1, awaiting_approval: 1, '': 1 };

function retentionPlan(pages, now, years, limit) {
  var y = typeof years === 'number' && years > 0 ? years : 7;
  var cap = typeof limit === 'number' && limit > 0 ? limit : 50;
  var t = now ? new Date(now) : new Date();
  var cutoff = new Date(Date.UTC(t.getUTCFullYear() - y, t.getUTCMonth(), t.getUTCDate())).toISOString();
  var byItem = {};
  (pages || []).forEach(function (page) {
    var list = Array.isArray(page) ? page : (page && typeof page === 'object' ? Object.keys(page).map(function (k) { return page[k]; }) : []);
    list.forEach(function (r) {
      var p = r && r.properties;
      if (!p || !p['9WE8YL-EPJAO3']) { return; }
      (byItem[String(p['9WE8YL-EPJAO3'])] = byItem[String(p['9WE8YL-EPJAO3'])] || []).push(r);
    });
  });
  var due = [], heldOpen = 0;
  Object.keys(byItem).forEach(function (d) {
    var rows = byItem[d];
    var newest = rows.reduce(function (a, r) {
      var at = String(r.properties['W2WWD3-ZPLB2B'] || ''), aat = a ? String(a.properties['W2WWD3-ZPLB2B'] || '') : null;
      return !a || at > aat || (at === aat && Number(r.id) > Number(a.id)) ? r : a;
    }, null);
    var at = String(newest.properties['W2WWD3-ZPLB2B'] || '');
    if (!at || at >= cutoff) { return; }
    if (RETENTION_OPEN[String(newest.properties['NGVEEZ-QZYAXK'] || '')]) { heldOpen++; return; }
    rows.forEach(function (r) { due.push(r); });
  });
  due.sort(function (a, b) {
    var x = String(a.properties['W2WWD3-ZPLB2B'] || ''), z = String(b.properties['W2WWD3-ZPLB2B'] || '');
    return x < z ? -1 : x > z ? 1 : Number(a.id) - Number(b.id);
  });
  var archive = due.slice(0, cap).map(function (r) {
    var p = r.properties, named = { row_id: String(r.id), archived_at: t.toISOString() };
    Object.keys(EXTRACTION_COLUMNS).forEach(function (k) { if (p[k] !== undefined) { named[EXTRACTION_COLUMNS[k]] = p[k]; } });
    var year = String(p['W2WWD3-ZPLB2B'] || '').slice(0, 4) || 'undated';
    var safe = String(p['9WE8YL-EPJAO3']).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
    return { row_id: String(r.id), path: 'Invoice Archive/' + year + '/' + safe + '-row' + r.id + '.json', content: JSON.stringify(named) };
  });
  return { archive: archive, due: due.length, held_open: heldOpen };
}
