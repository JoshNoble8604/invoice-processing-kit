/* ===================================================================
 * FIN-P "Check against invoices already on file" - the step itself, hand-written. Pasted
 * BELOW the generated block (build/tray/FIN-P.prior-findings.js), which supplies
 * applyPriorFindings and everything it calls.
 *
 * Inputs (script variables):
 *   state        $.steps.call-workflow-26.response                every invoice_extractions row, trimmed
 *   wfi          $.steps.call-workflow-2.response       WF-I's record for this file
 *   self_id      $.steps.script-1.result.drive_item_id  this file: its own earlier rows are not "on file"
 *   repair_note  $.steps.script-6.result.ledger_note    what the ledger note already says
 *   netsuite     $.steps.storage-26.value               FIN-NS's answer: the PO and vendor rows, or
 *                                                       { error } when NetSuite could not be asked
 *   evidence     $.steps.script-2.result.evidence       every word the recogniser read, with its box:
 *                                                       a PDF holding several documents is held to be split
 *
 * The rows are read before this run writes its own, so two copies of one invoice processed
 * at the same moment do not see each other.
 * =================================================================== */
exports.step = function (input) {
  var w = input.wfi || {};
  var rows = (input.state && input.state.rows) || [];
  var selfId = input.self_id || null;

  // Newest row per drive item: a re-run writes another row, and only the latest one counts.
  var newest = {};
  rows.forEach(function (row) {
    if (!row || !row.drive_item_id) { return; }
    var at = String(row.processed_at || ''), id = Number(row.id) || 0;
    var cur = newest[row.drive_item_id];
    if (!cur || at > cur.at || (at === cur.at && id > cur.id)) { newest[row.drive_item_id] = { at: at, id: id, row: row }; }
  });
  var priors = [], unreadable = 0;
  Object.keys(newest).forEach(function (k) {
    var row = newest[k].row, s = null;
    try { s = JSON.parse(row.summary_json); } catch (e) { s = null; }
    if (!s || typeof s !== 'object') { unreadable++; return; }
    // review_state decides whether this row's bank details count as known (bankTrusted).
    priors.push({ drive_item_id: row.drive_item_id, file_name: row.file_name || null, summary: s,
      review_state: row.review_state === undefined ? undefined : (row.review_state || null) });
  });

  function parse(v) {
    if (v && typeof v === 'object') { return v; }
    try { var o = JSON.parse(v); return o && typeof o === 'object' ? o : null; } catch (e) { return null; }
  }
  var repair = input.repair_note && input.repair_note !== 'null' ? String(input.repair_note) : '';
  var summary = parse(w.summary_json), validation = parse(w.validation_json);

  var r = summary && validation
    ? applyPriorFindings({ summary: summary, validation: validation, review_state: w.review_state }, priors, selfId)
    : null;
  // NetSuite: the purchase order and the vendor master. Held when it could not be asked.
  if (r) { r = applyNetsuiteFindings(r, input.netsuite, parse(w.fields_json)); }
  // Several invoices in one PDF: held, with where each starts, for the review app to split.
  if (r) { r = applySeveralDocumentsFinding(r, input.evidence); }
  var f = (r && r.summary.prior_findings) || {};
  var notes = [];
  if (f.duplicates && f.duplicates.length) { notes.push('duplicate of ' + f.duplicates.join(', ')); }
  if (f.possible_duplicates && f.possible_duplicates.length) { notes.push('possible duplicate of ' + f.possible_duplicates.join(', ')); }
  var partly = typeof f.balance_owed === 'number' && f.balance_owed > 0.02;
  if (f.paid_by) { notes.push((partly ? 'part paid by receipt ' : 'paid by receipt ') + f.paid_by + (partly ? ', ' + f.balance_owed + ' still owed' : '')); }
  if (f.credits && f.credits.length) {
    notes.push('credit note ' + f.credits.map(function (x) { return x.file; }).join(', ') + ' on file'
      + (!f.paid_by && typeof f.balance_owed === 'number' ? ', net ' + f.balance_owed : ''));
  }
  if (f.credit_for && f.credit_for.length) { notes.push('credits ' + f.credit_for.map(function (x) { return x.invoice_number || x.file; }).join(', ')); }
  if (f.bank_changed_from) { notes.push('bank details changed since ' + f.bank_changed_from); }
  if (f.bank_new) { notes.push('first bank details from this vendor'); }
  var nsHeld = r ? (r.validation.errors || []).filter(function (e) { return NETSUITE_HOLDS[e.code]; }) : [];
  if (nsHeld.length) { notes.push('NetSuite: ' + nsHeld.map(function (e) { return e.code.toLowerCase().replace(/_/g, ' '); }).join(', ')); }
  var priorNote = notes.join('; ');

  return {
    doc_type: w.doc_type,
    fields_json: w.fields_json,
    all_lines_json: w.all_lines_json || '',
    processed_at: w.processed_at,
    route: r ? (r.summary.route || w.route) : w.route,
    summary_json: r ? JSON.stringify(r.summary) : w.summary_json,
    validation_json: r ? JSON.stringify(r.validation) : w.validation_json,
    review_state: r ? (r.review_state || w.review_state) : w.review_state,
    prior_note: priorNote,
    ledger_note: repair && priorNote ? repair + '; ' + priorNote : (repair || priorNote),
    priors_checked: priors.length,
    priors_unreadable: unreadable
  };
};
