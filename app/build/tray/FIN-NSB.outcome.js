/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-NSB.outcome.
 *
 * Record the NetSuite vendor bill made for an invoice, or why none was
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: parseMoney, suiteqlRows, netsuiteErrorText, netsuiteBillOutcome, netsuiteAttachPlan
 * =================================================================== */
/** '$2,447.91', '£1,200.00', '(150.00)', '-1,889.57', 1200 -> number, or null. */
function parseMoney(v) {
  if (typeof v === 'number') { return isFinite(v) ? v : null; }
  var s = String(v === null || v === undefined ? '' : v).trim();
  if (!s) { return null; }
  var neg = /^\(.*\)$/.test(s) || /^-/.test(s) || /-$/.test(s) || /\bCR$/i.test(s);
  var digits = s.replace(/[^0-9.]/g, '');
  if (!/^\d*\.?\d+$/.test(digits)) { return null; }
  var n = parseFloat(digits);
  return neg ? -n : n;
}

/** Rows as SuiteQL returns them (an array, or { items }). */
function suiteqlRows(v) {
  if (Array.isArray(v)) { return v; }
  if (v && Array.isArray(v.items)) { return v.items; }
  return [];
}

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
 * What FIN-NSB records and replies, from the plan, the bill rows found before and after the
 * post, and what the post left ({ ok } or the error). bill is what goes in
 * validation.netsuite.bill: { id, number, ref, status, total, at } or { error, at }.
 */
function netsuiteBillOutcome(plan, before, after, post, now, row) {
  var found = suiteqlRows(after)[0] || suiteqlRows(before)[0] || null;
  var at = now || new Date().toISOString();
  var bill;
  if (found) {
    bill = { id: String(found.id), number: found.transactionnumber || null, ref: found.tranid || null,
      status: String(found.status || '').replace(/^Bill\s*:\s*/i, '') || null,
      total: found.foreigntotal === undefined ? null : Math.abs(parseMoney(found.foreigntotal) || 0), at: at };
  } else if (!plan || !plan.post) {
    bill = { error: (plan && plan.reason) || 'Nothing to post', skipped: true, at: at };
  } else {
    var text = netsuiteErrorText(post && post.ok === false ? post.error : null) || 'NetSuite did not make the bill';
    if (/invalid reference|can ?not initialize/i.test(text)) {
      text = 'NetSuite would not bill PO ' + plan.po_number + ': in this account a PO is billed only after its goods are received. Receive it in NetSuite, then post again. (' + text + ')';
    }
    bill = { error: text.slice(0, 400), at: at };
  }
  var validation = JSON.parse(JSON.stringify((row && row.validation) || {}));
  validation.netsuite = validation.netsuite || {};
  // A bill once made is kept; a later failure to find it (NetSuite down) does not erase it.
  var had = validation.netsuite.bill;
  var keep = bill.error && had && had.id;
  if (!keep) { validation.netsuite.bill = bill; }
  var shown = keep ? had : bill;
  return {
    bill: shown,
    write: !!(row && row.row_id) && !keep,
    row_id: row ? row.row_id : '',
    validation_json: JSON.stringify(validation),
    message: shown.id ? 'NetSuite bill ' + (shown.number || shown.id) + (shown.status ? ' (' + shown.status + ')' : '') : 'not posted to NetSuite: ' + shown.error
  };
}

/**
 * FIN-NSB: attach the invoice PDF to its vendor bill, through the RESTlet (attach_to_bill).
 * The name is what the File Cabinet keeps: the invoice's own file name, made unique by its
 * SharePoint id (the RESTlet reuses a file of the same name, so a retry never attaches twice).
 * Returns { ok, bill_id, drive_item_id, file_name } - ok only when a bill exists and the
 * invoice's file is known.
 */
function netsuiteAttachPlan(bill, driveItemId, fileName) {
  var id = bill && bill.id ? String(bill.id) : '';
  var item = String(driveItemId || '').replace(/[^A-Za-z0-9_-]/g, '');
  var base = String(fileName || '').split(/[\\/]/).pop().replace(/[\\/:*?"<>|#%\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  var stem = base.replace(/\.pdf$/i, '').trim() || 'invoice';
  var tail = item ? ' (' + item.slice(-10) + ')' : '';
  var name = stem.slice(0, 170 - tail.length).trim() + tail + '.pdf';
  return { ok: !!(id && item), bill_id: id, drive_item_id: item, file_name: name };
}
