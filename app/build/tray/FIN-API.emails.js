/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-API.emails.
 *
 * The emails FIN-MAIL handled, for the review app
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: MAIL_INTAKE_FIELDS, mailIntakeColumns, mailIntakeList
 * =================================================================== */
/* ----- Email intake (FIN-MAIL, added 2026-12-15) -----
 * Invoices that arrive by email. FIN-MAIL reads the watched mailbox folder, screens each new
 * message cheaply (a PDF attached, not an auto-reply, not our own mail), has the model say what
 * the email is, and routes it:
 *   take          the PDFs go to New Invoices, where the ordinary pipeline reads them
 *   not_invoices  a statement, remittance, reminder or other mail: filed, nothing taken
 *   check         unsure, or the model's answer was unusable: filed for a person, listed in the app
 * Nothing is dropped silently: every message gets a mail_intake row and is moved to a folder
 * that says what happened. The email itself (sender, subject, received) is kept on the row as
 * evidence for each file taken. Column ids differ per environment, so they come from the
 * Configuration value mail_intake_columns (a JSON map of the fields below to column ids). */
var MAIL_INTAKE_FIELDS = ['message_key', 'received_at', 'from_address', 'from_name', 'subject', 'route', 'kind',
  'confidence', 'files_json', 'folder', 'at', 'detail'];

/** The mail_intake column map: a JSON string or object of field -> column id. Every field must have one. */
function mailIntakeColumns(v) {
  var m = v;
  if (typeof m === 'string') { try { m = JSON.parse(m); } catch (e) { m = null; } }
  if (!m || typeof m !== 'object') { return null; }
  for (var i = 0; i < MAIL_INTAKE_FIELDS.length; i++) {
    if (typeof m[MAIL_INTAKE_FIELDS[i]] !== 'string' || !m[MAIL_INTAKE_FIELDS[i]]) { return null; }
  }
  return m;
}

/**
 * The emails FIN-MAIL handled, for the review app (FIN-API action "emails"): mail_intake
 * list_rows pages read through the column map, newest first, at most limit. files is parsed.
 * The list is returned as `invoices`: FIN-API's API Management reply schema allows no other list.
 */
function mailIntakeList(pages, cols, opts) {
  var cap = (opts && opts.limit) || 200;
  if (!cols) { return { ok: false, invoices: [], message: 'Email intake is not set up (mail_intake_columns).' }; }
  var out = [];
  (pages || []).forEach(function (page) {
    var list = Array.isArray(page) ? page : (page && typeof page === 'object' ? Object.keys(page).map(function (k) { return page[k]; }) : []);
    list.forEach(function (r) {
      var p = (r && r.properties) || {}, o = {};
      MAIL_INTAKE_FIELDS.forEach(function (f) { var v = p[cols[f]]; o[f] = v === undefined || v === null ? '' : String(v); });
      if (!o.message_key) { return; }
      var files = [];
      try { files = JSON.parse(o.files_json || '[]'); } catch (e) { files = []; }
      delete o.files_json;
      o.files = (Array.isArray(files) ? files : []).map(function (f) {
        return { name: String((f && f.name) || ''), drive_item_id: String((f && f.drive_item_id) || ''), ok: !!(f && f.ok), why: String((f && f.why) || '') };
      });
      o.confidence = o.confidence === '' ? null : Number(o.confidence);
      out.push(o);
    });
  });
  out.sort(function (a, b) { return String(b.received_at).localeCompare(String(a.received_at)); });
  return { ok: true, invoices: out.slice(0, cap), message: '' };
}
