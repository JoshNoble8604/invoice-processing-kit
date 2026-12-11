/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-NSB.attach.
 *
 * Record attaching the invoice PDF to its NetSuite vendor bill
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: NETSUITE_RESTLET_VERSION, netsuiteErrorText, netsuiteAttachEvent
 * =================================================================== */
/**
 * The NetSuite RESTlet this build speaks to (netsuite/invoice-restlet). Its replies carry their
 * version; a different MAJOR version is refused, so a changed RESTlet cannot be half-understood.
 */
var NETSUITE_RESTLET_VERSION = '1.0.0';

/** NetSuite's error text, from what a failed raw HTTP step left ($.errors.<step>). */
function netsuiteErrorText(err) {
  if (!err) { return ''; }
  var body = err.response && err.response.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { /* text */ } }
  var details = body && body['o:errorDetails'];
  var text = Array.isArray(details) && details.length ? details.map(function (d) { return d && d.detail; }).filter(Boolean).join(' ')
    : (body && (body.title || body.message)) || err.message || (typeof err === 'string' ? err : '');
  return String(text || '').slice(0, 300);
}

/**
 * The invoice_events row for the attach: outcome attached / failed, from the RESTlet's reply
 * (or the error the step left). Same shape as the bill's own event (FIN-NSB data-tables-4).
 */
function netsuiteAttachEvent(reply, billEvent, attach, now) {
  var r = reply;
  if (typeof r === 'string') { try { r = JSON.parse(r); } catch (e) { r = { ok: false, error: r.slice(0, 200) }; } }
  var want = NETSUITE_RESTLET_VERSION.split('.')[0];
  var ok = !!(r && r.ok === true && String(r.version || '').split('.')[0] === want);
  var why = !r ? 'The RESTlet did not reply'
    : r.ok !== true ? String(r.error || netsuiteErrorText(r) || 'The RESTlet refused').slice(0, 300)
    : !ok ? 'The RESTlet is version ' + (r.version || 'unknown') + '; this build needs ' + want + '.x' : '';
  var e = billEvent || {};
  return { at: now || new Date().toISOString(), drive_item_id: e.drive_item_id || (attach && attach.drive_item_id) || '', file_name: e.file_name || '',
    action: 'netsuite_attach', by: e.by || 'on approval', role: e.role || 'system', outcome: ok ? 'attached' : 'failed',
    detail: ok ? 'PDF attached to bill ' + (attach && attach.bill_id) + ' as ' + (attach && attach.file_name) + ' (file ' + r.file_id + ')' : why };
}
