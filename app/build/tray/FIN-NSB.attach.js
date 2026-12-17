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
 * The invoice_events row for the attach: outcome attached / failed. reply is what FIN-NSB stored:
 * the RESTlet's reply (or the error its step left), or for the SOAP route
 * { via: 'soap', file: <add File reply>, update: <update VendorBill reply>, error: <a step's error> }.
 * Same shape as the bill's own event (FIN-NSB data-tables-4).
 */
function netsuiteAttachEvent(reply, billEvent, attach, now) {
  var r = reply;
  if (typeof r === 'string') { try { r = JSON.parse(r); } catch (e) { r = { ok: false, error: r.slice(0, 200) }; } }
  var a = attach || {};
  var ok, why, detail;
  if (r && r.via === 'soap') {
    var good = function (x) { return !!(x && String(x.isSuccess) === 'true'); };
    var fileId = good(r.file) && r.file.record ? String(r.file.record.internalId || '') : '';
    ok = !!(fileId && good(r.update));
    // A refused SOAP call can come back as a step success: { response: { body: { writeResponse:
    // { status: { statusDetail: [{ code, message }] } } } }, message: 'isSuccess false' }.
    var said = function (x) {
      if (!x) { return ''; }
      var body = x.response && x.response.body;
      var wr = body && (body.writeResponse || body.addResponse || body.updateResponse);
      var st = wr && (wr.status || (wr.writeResponse && wr.writeResponse.status));
      var det = st && st.statusDetail;
      det = Array.isArray(det) ? det : det ? [det] : [];
      var ns = det.map(function (d) { return d && (d.message || d.code); }).filter(Boolean).join(' ');
      return String(ns || x.message || (body && body.message) || netsuiteErrorText(x) || '');
    };
    why = ok ? '' : !fileId ? 'NetSuite did not take the PDF into the File Cabinet: ' + (said(r.error) || said(r.file) || 'no reply')
      : 'The PDF is in the File Cabinet (file ' + fileId + ') but the bill\'s Invoice PDF field was not set: ' + (said(r.error) || said(r.update) || 'no reply');
    detail = ok ? 'PDF linked on bill ' + a.bill_id + ' as ' + a.file_name + ' (file ' + fileId + ', Invoice PDF field)' : why.slice(0, 300);
  } else {
    var want = NETSUITE_RESTLET_VERSION.split('.')[0];
    ok = !!(r && r.ok === true && String(r.version || '').split('.')[0] === want);
    why = !r ? 'The RESTlet did not reply'
      : r.ok !== true ? String(r.error || netsuiteErrorText(r) || 'The RESTlet refused').slice(0, 300)
      : !ok ? 'The RESTlet is version ' + (r.version || 'unknown') + '; this build needs ' + want + '.x' : '';
    detail = ok ? 'PDF attached to bill ' + a.bill_id + ' as ' + a.file_name + ' (file ' + r.file_id + ')' : why;
  }
  var e = billEvent || {};
  return { at: now || new Date().toISOString(), drive_item_id: e.drive_item_id || a.drive_item_id || '', file_name: e.file_name || '',
    action: 'netsuite_attach', by: e.by || 'on approval', role: e.role || 'system', outcome: ok ? 'attached' : 'failed',
    detail: detail };
}
