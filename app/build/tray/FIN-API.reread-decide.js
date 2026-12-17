/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-API.reread-decide.
 *
 * Read an invoice again, start a failed file again, or refuse, from the invoice rows and the invoice log
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: LINES_REVIEW_FIELD, DOCUMENT_KIND_FIELD, REREAD_OPEN_STATES, rereadTouched, replaceFromReread, rereadRequest, rereadDecide, CUSTOM_PREFIX, SHAREPOINT_PLACE_KEYS, sharepointPlaces
 * =================================================================== */
/** Where FIN-API records that a person corrected the line items: { by, v, was }, each { count, sum }. */
var LINES_REVIEW_FIELD = 'Inv_Line_Items_Review';

/**
 * The summary and the checks after a person's corrections. FIN-API wrote the corrected values
 * into fields_json but left summary_json as it was read, so the queue, the duplicate check
 * and anything downstream went on showing the old vendor, number, date or total. This
 * rebuilds the extraction from the stored fields (corrections included), runs the rules on
 * it, and returns the summary those values give, the date fields with their standard form
 * worked out again, and what the rules find now.
 *
 * Checks that need other invoices (duplicates, payments, bank history) and approval limits are
 * not run here: they need the table and the config, and FIN-P runs them on the next intake.
 */
/** Where a reviewer's correction of the document kind is kept in fields_json: { v, by: 'human', was }. */
var DOCUMENT_KIND_FIELD = 'Inv_Document_Kind';

/* ---- "Read it again" from the review app (added 2026-12-10) --------------------------------
 *
 * A person asks for an open invoice to be read again. FIN-REREAD-ONE (mode 'replace') reads the
 * page words kept in Evidence (no second OCR) with WF-I, then replaceFromReread puts the new read
 * in place of what the machine read before. Anything a person did stays: a corrected,
 * confirmed or redrawn field, edited line items, a corrected document kind, the decisions. The
 * findings of the first read (duplicates, PO, vendor, limits) stay too; the rules are run again
 * on the new values and kept as validation_json.after_review, the same way as after a
 * correction, so what holds the invoice describes what is shown.
 */
var REREAD_OPEN_STATES = { pending: 1, awaiting_approval: 1 };

function rereadTouched(e) { return !!(e && typeof e === 'object' && (e.by === 'human' || e.ok === 'human' || e.bb === 'human')); }

/** The stored fields with the new read in place of the machine's, keeping what people did. */
function replaceFromReread(oldFields, newFields) {
  var o = oldFields, n = newFields;
  if (typeof o === 'string') { try { o = JSON.parse(o); } catch (e) { o = null; } }
  if (typeof n === 'string') { try { n = JSON.parse(n); } catch (e) { n = null; } }
  if (!o || typeof o !== 'object' || Array.isArray(o) || !n || typeof n !== 'object' || Array.isArray(n)) { return null; }
  var out = {}, changed = [];
  Object.keys(o).forEach(function (k) { out[k] = o[k]; });
  var isField = function (k) { return /^Inv_/.test(k) || k.indexOf(CUSTOM_PREFIX) === 0; };
  var keep = {}; keep[LINES_REVIEW_FIELD] = 1; keep[DOCUMENT_KIND_FIELD] = 1;
  var keys = {};
  Object.keys(o).concat(Object.keys(n)).forEach(function (k) { if (isField(k) && !keep[k]) { keys[k] = 1; } });
  Object.keys(keys).forEach(function (k) {
    var was = o[k], now = n[k];
    if (rereadTouched(was)) { return; }
    var nowOk = now && typeof now === 'object' && 'v' in now;
    if (!nowOk) {
      // The new read did not find it: the old machine value goes, so nothing unread is shown as read.
      if (was !== undefined) { delete out[k]; changed.push(k); }
      return;
    }
    if (JSON.stringify(was === undefined ? null : was.v) !== JSON.stringify(now.v)) { changed.push(k); }
    out[k] = now;
  });
  // Line items: a person's edit stands; otherwise the new read's lines.
  var linesEdited = o.line_items_was !== undefined || (o[LINES_REVIEW_FIELD] && o[LINES_REVIEW_FIELD].by === 'human');
  if (!linesEdited && Array.isArray(n.line_items)) {
    if (JSON.stringify(o.line_items || []) !== JSON.stringify(n.line_items)) { changed.push('line_items'); }
    out.line_items = n.line_items;
  }
  delete out._fit;
  return { fields: out, changed: changed };
}

/**
 * FIN-API action "reread": may this person ask for an invoice to be read again? Anyone with an
 * invoice role (AP user, manager, admin) under a policy that passed its check; never someone
 * unidentified. Whether the invoice is still open is checked again by FIN-REREAD-ONE when it
 * writes. Every request, allowed or refused, comes with an event for invoice_events.
 */
function rereadRequest(state, user, driveItemId, fileName, rules, now) {
  var u = String(user || '').trim();
  var d = String(driveItemId || '').trim();
  var p = state && state.ok ? state.policy : null;
  var role = !p || !u || u === 'unknown' ? '' : p.admins.indexOf(u) !== -1 ? 'admin' : p.approvers.indexOf(u) !== -1 ? 'approver'
    : (p.reviewers === '*' || (Array.isArray(p.reviewers) && p.reviewers.indexOf(u) !== -1)) ? 'reviewer' : '';
  var message = !d ? 'Which invoice? drive_item_id is required.'
    : !p ? 'The approval policy failed its check, so nothing can be read again until an admin saves it.'
    : !role ? 'Only an AP user, a manager or an admin can have an invoice read again.' : '';
  var ok = !message;
  var at = now || new Date().toISOString();
  return {
    ok: ok,
    message: ok ? 'Reading it again from the page words saved when it was first read (no new OCR). This takes about a minute; refresh to see it. Your corrections, confirmations and decisions are kept.' : message,
    call: ok ? { drive_item_id: d, file_name: String(fileName || ''), mode: 'replace', by: u, rules: rules || null } : null,
    event: { at: at, drive_item_id: d || 'unknown', file_name: String(fileName || '').slice(0, 200), action: 'reread', by: u || 'unknown',
      role: role, outcome: ok ? 'recorded' : 'refused', detail: JSON.stringify(ok ? { mode: 'replace' } : { message: message }).slice(0, 3800) }
  };
}

/**
 * FIN-API "reread", after it has read the invoice rows and the invoice log: what to do.
 * An open invoice (pending, awaiting approval) is read again from its saved page words (mode
 * replace, FIN-REREAD-ONE). A file that failed before it was ever written (no invoice row, its
 * newest log entry failed) is started again: its PDF goes back to New Invoices and a pickup
 * runs, so it is read and checked from the start like any new file, OCR included (mode
 * restart). Anything else is refused: a settled invoice, a file in progress, one not on file.
 * req is rereadRequest's answer; a refused request stays refused.
 */
function rereadDecide(req, extRows, ledgerRows, now, places) {
  var X = { drive: '9WE8YL-EPJAO3', state: 'NGVEEZ-QZYAXK', at: 'W2WWD3-ZPLB2B' };
  var L = { drive: 'WWW3Y4-NLPWYN', status: 'YKBB5Y-NY5WDG', at: 'KXYQDV-V65XZB' };
  var r = req && typeof req === 'object' ? req : { ok: false, message: 'No request.', event: null };
  var ev = r.event ? JSON.parse(JSON.stringify(r.event)) : { at: now || new Date().toISOString(), drive_item_id: 'unknown', file_name: '', action: 'reread', by: 'unknown', role: '', outcome: 'refused', detail: '' };
  var refuse = function (msg) {
    ev.outcome = 'refused'; ev.detail = JSON.stringify({ message: msg }).slice(0, 3800);
    return { ok: false, mode: '', message: msg, call: null, restart: null, event: ev };
  };
  if (!r.ok || !r.call) { return { ok: false, mode: '', message: r.message || 'Refused.', call: null, restart: null, event: ev }; }
  var d = String(r.call.drive_item_id);
  var newest = function (rows, C) {
    var best = null;
    (rows || []).forEach(function (row) {
      var p = (row && row.properties) || {};
      if (String(p[C.drive] || '') !== d) { return; }
      var at = String(p[C.at] || ''), bat = best ? String(best.properties[C.at] || '') : '';
      if (!best || at > bat || (at === bat && Number(row.id) > Number(best.id))) { best = row; }
    });
    return best;
  };
  var ext = newest(extRows, X), led = newest(ledgerRows, L);
  if (ext) {
    var st = String(ext.properties[X.state] || '');
    if (!REREAD_OPEN_STATES[st]) { return refuse('This invoice is ' + (st ? st.replace(/_/g, ' ') : 'settled') + ', so it is not read again.'); }
    ev.detail = JSON.stringify({ mode: 'replace' });
    return { ok: true, mode: 'replace', message: r.message, call: r.call, restart: null, event: ev };
  }
  var ls = led ? String(led.properties[L.status] || '').toLowerCase() : '';
  if (ls === 'failed') {
    ev.detail = JSON.stringify({ mode: 'restart' });
    return { ok: true, mode: 'restart',
      message: 'Starting it again: the PDF goes back to New Invoices and is read from the start, OCR included. It appears in the queue in a few minutes.',
      call: null, restart: { drive_item_id: d, graph_endpoint: '/drives/' + places.sharepoint_drive_id + '/items/' + encodeURIComponent(d) + '?$select=id,name,parentReference',
        target_folder_id: places.inbox_folder_id }, event: ev };
  }
  return refuse(led ? 'This file is ' + (ls || 'being processed') + ', not failed, so it is left alone.' : 'This invoice is not on file.');
}

/** The stored name of a custom field: Custom_<key>. */
var CUSTOM_PREFIX = 'Custom_';

/** The Configuration data keys naming the SharePoint drive and folders the pipeline uses. */
var SHAREPOINT_PLACE_KEYS = ['sharepoint_drive_id', 'inbox_folder_id', 'wip_folder_id', 'processed_folder_id',
  'exceptions_folder_id', 'evidence_folder_id'];

/**
 * The SharePoint drive and folders a step needs, from the step's input (each is a script
 * variable set to $.config.<key>). Until 2026-12-11 they were literals in every script, so a
 * copy of the project (staging, a customer's) worked on production's folders. Fails closed:
 * a step that is missing one throws rather than guess, because a wrong folder moves real
 * invoices.
 */
function sharepointPlaces(input, keys) {
  var out = {};
  var missing = [];
  (keys || SHAREPOINT_PLACE_KEYS).forEach(function (k) {
    var v = input && typeof input[k] === 'string' ? input[k].trim() : '';
    if (!v || v.indexOf('{') !== -1) missing.push(k); else out[k] = v;
  });
  if (missing.length) throw new Error('This step needs ' + missing.join(', ') + ' in the project Configuration data.');
  return out;
}
