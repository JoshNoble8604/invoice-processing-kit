/**
 * WF-I script-2 "Collect invoice hints" - hand-written. Paste BELOW the generated block in
 * build/tray/WF-I.script-2.js (the field settings check and the prompt text for them).
 *
 * Inputs (script variables):
 *   rows   $.steps.data-tables-1.elements     extraction_hints rows
 *   layer  $.steps.trigger.data.text_layer    the PDF's own text from FIN-P; '' or absent otherwise
 *   memory $.steps.trigger.data.vendor_memory what reviewers corrected, per vendor (FIN-P script-14,
 *                                             vendorMemory); '' or absent otherwise
 *   trigger $.steps.trigger                   the whole trigger; data.worked_example.text is an
 *                                             earlier invoice from this vendor with its line items
 *                                             as a reviewer corrected them (FIN-P, workedExampleText),
 *                                             '' or absent otherwise. Whole, because a caller that
 *                                             does not send it must not fail.
 *
 * Collects the invoice extraction hints written by WF-HINT: every extraction_hints row
 * whose version_code starts with "INV-", newest first, capped at MAX_CHARS. Each hint text
 * names the vendor it applies to, so all of them go in and the model picks the one that fits.
 * Positions, shapes and counts only - never values. Returns '' when there are none, and
 * never throws: a missing hint must not stop an invoice from being read.
 *
 * The vendor memory goes in after the hints, under its own cap: it is already capped and
 * phrased by FIN-P, and is cleaned here like the hints because it carries vendor names.
 *
 * Field settings (added 2026-12-10), saved by admins in the review app:
 *   field_rows  $.steps.data-tables-N.elements   field_settings_versions rows (keyed by column id)
 *   field_head  $.steps.storage-N.value          account storage field_settings_head
 * They are checked here (the fingerprints and the last save must agree) and returned as
 * field_settings (JSON, for script-1 and the retry) and fields_block (prompt text: the custom
 * fields to return and the admins' notes on where fields are printed). Settings that fail the
 * check are not used, and script-1 holds the invoice.
 *
 * document_block is the file name and OCR transcript, cleaned, between the document markers;
 * both prompts use it in place of the raw trigger values (2026-12-10, security review F-04).
 *
 * Also frames the PDF's text layer as layer_block, which both prompts place just before the
 * document. '' when there is no layer, so a scanned invoice's prompt is unchanged.
 */
function cell(p, name, n) {
  if (!p) { return ''; }
  var v = p[name];
  if (v === undefined) { v = p['Column ' + n]; }
  if (v === undefined) { v = p['column' + n]; }
  if (v === undefined || v === null) { return ''; }
  v = String(v);
  return v === 'null' ? '' : v;
}

function clean(s) {
  return String(s)
    .replace(/-{2,}\s*(BEGIN|END)\s+DOCUMENT\s*-{2,}/gi, '[marker removed]')
    .replace(/-{2,}\s*(BEGIN|END)\s+PDF TEXT LAYER\s*-{2,}/gi, '[marker removed]')
    .replace(/\{\$/g, '{ $')
    .trim();
}

// The document as the model sees it: the file name (one safe line) and the OCR transcript, both
// cleaned of the markers and template syntax, inside the markers. Everything a sender controls
// sits between them, and the prompt says to treat it as data. Never throws.
function documentBlock(t) {
  var name = '', text = '';
  try { name = promptSafeName(t.file_name || ''); } catch (e) { name = ''; }
  try { text = clean(t.ocr_text || ''); } catch (e) { text = ''; }
  return '--- BEGIN DOCUMENT ---\n' + (name ? 'Source file: ' + name + '\n\n' : '') + text + '\n--- END DOCUMENT ---';
}

function layerBlock(layer) {
  var text = clean(layer || '');
  if (!text) { return ''; }
  return '--- BEGIN PDF TEXT LAYER (the file\'s own text, exact; no layout) ---\n' + text
    + '\n--- END PDF TEXT LAYER ---\n\n';
}

var FIELD_COLUMNS = { version: 'KPQVXP-DDVNAB', settings_json: 'NGR4BB-8KE3L6', saved_by: 'P3XRWZ-85BEEP', saved_at: 'NGK3WE-6XWBGQ',
  prev_fp: 'WWW8RN-BV4ABB', fp: 'WXJV2K-JGALKB', note: 'WWA8WR-GVKRB4' };

// The field settings in force, as { ok, version, settings, problem }; never throws.
function fieldSettingsIn(input) {
  try {
    var rows = (Array.isArray(input.field_rows) ? input.field_rows : []).map(function (r) {
      var p = (r && r.properties) || {}, o = {};
      Object.keys(FIELD_COLUMNS).forEach(function (k) { var v = p[FIELD_COLUMNS[k]]; o[k] = v === undefined || v === null ? '' : String(v); });
      return o;
    });
    var head = input.field_head && typeof input.field_head === 'object' ? input.field_head : null;
    var st = readFieldSettings(rows, head);
    return { ok: st.ok, version: st.version, settings: st.settings, problem: st.problem };
  } catch (e) {
    return { ok: false, version: 0, settings: null, problem: 'The field settings could not be read: ' + String((e && e.message) || e) };
  }
}

exports.step = function (input) {
  var MAX_CHARS = 3000, MEMORY_MAX_CHARS = 3000, EXAMPLE_MAX_CHARS = 6500;
  var fs = fieldSettingsIn(input);
  var fieldsBlock = '';
  try { fieldsBlock = fieldsPromptBlock(fs); } catch (e) { fieldsBlock = ''; }
  var fieldOut = { field_settings: JSON.stringify(fs), fields_block: fieldsBlock, fields_version: fs.version, fields_ok: fs.ok };
  var block = '', memory = '', example = '';
  var t = (input.trigger && input.trigger.data) || input.trigger || {};
  fieldOut.document_block = documentBlock(t);
  var we = input.example !== undefined ? input.example : t.worked_example;
  if (we && typeof we === 'object') { we = we.text; }
  try { example = clean(we || '').slice(0, EXAMPLE_MAX_CHARS); } catch (e) { example = ''; }
  try { block = layerBlock(input.layer); } catch (e) { block = ''; }
  try { memory = clean(input.memory || '').slice(0, MEMORY_MAX_CHARS); } catch (e) { memory = ''; }
  if (memory) { memory += '\n\n'; }
  // The worked example goes last, after what applies to every vendor.
  if (example) { memory += example + '\n\n'; }
  try {
    var latest = {};
    (input.rows || []).forEach(function (row) {
      var p = row && row.properties;
      var version = cell(p, 'version_code', 1).trim().toUpperCase();
      if (version.indexOf('INV-') !== 0) { return; }
      var text = clean(cell(p, 'hints', 2));
      if (!text) { return; }
      var cand = { version: version, text: text,
                   at: Date.parse(cell(p, 'updated_at', 4)) || 0, id: parseInt(row.id, 10) || 0 };
      var cur = latest[version];
      if (!cur || cand.at > cur.at || (cand.at === cur.at && cand.id > cur.id)) { latest[version] = cand; }
    });
    var rows = Object.keys(latest).map(function (k) { return latest[k]; });
    rows.sort(function (a, b) { return (b.at - a.at) || (b.id - a.id); });

    var out = '', used = 0;
    rows.forEach(function (r) {
      var chunk = r.text + '\n\n';
      if (out.length + chunk.length > MAX_CHARS) { return; }   // skip; a shorter one may fit
      out += chunk; used++;
    });
    return Object.assign({ hints: out + memory, count: used, available: rows.length, memory: memory.length > 0, example: example.length > 0, layer_block: block }, fieldOut);
  } catch (err) {
    return Object.assign({ hints: memory, count: 0, available: 0, memory: memory.length > 0, example: example.length > 0, layer_block: block }, fieldOut);
  }
};
