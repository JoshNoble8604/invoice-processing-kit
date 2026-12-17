/* ===================================================================
 * FIN-API script-3 "Plan the decision write-back" - hand-written. Paste BELOW the generated
 * block in build/tray/FIN-API.decide-plan.js.
 *
 * FIN-API action "decide": plans the write-back for one reviewer decision.
 * Finds the newest extraction row and newest ledger row for drive_item_id, merges corrections
 * and redrawn boxes into fields_json, appends to validation_json.decisions, and names the
 * target folder. The steps after this one do the writes; this step only computes them.
 *
 * A correction is stored as { v, c: 1, by: 'human', was, wc }, wc the confidence it was read at; a redrawn box as b with
 * bb: 'human' and bwas, the box it replaced; a box for a line item, sent as line:<n>, is kept on that line as b, bb, and
 * one for a part of it, sent as line:<n>:<description|quantity|unit_price|amount>, as pb[part], bb. A box can be redrawn without the value changing,
 * and a field the pipeline never found can be added with both. A confirmed field keeps its
 * value and gains ok: 'human', with oc, the confidence it was read at, and c: 1. A field that
 * was also corrected is a correction, not a confirmation.
 *
 * Corrected line items replace line_items whole, each line's own arithmetic worked out again.
 * The list the pipeline read is kept once, as line_items_was, and Inv_Line_Items_Review records
 * { by: 'human', was, v } as counts and sums, which is what the vendor memory learns from.
 *
 * After any correction the summary is rebuilt from the corrected fields and the rules are run
 * again, so the queue and the duplicate check see what the reviewer saw. The new summary goes
 * to summary_json; what the rules find on the corrected values is kept as
 * validation_json.after_review beside the findings of the read. Unchanged when nothing changed.
 *
 * Refused (found: false, refused: true, a message the reviewer reads): an invoice already
 * approved, rejected or withdrawn, and one whose state or decision count no longer matches
 * expect, what the app saw when the reviewer opened it.
 *
 * Payment controls (added 2026-12-02). decision is approve, reject, save (corrections only, the
 * invoice stays open) or verify_bank (a call-back record: verification { method, phone,
 * contact, confirmed, note }). Who may do which, the two-approver rule and the bank call-back
 * are decided by the gate in the generated block, from approval_policy and auto_approve_limit
 * in the project's Configuration data (script-1 passes them as decide.policy and decide.limit). A refusal writes nothing to
 * the invoice. Every request that reaches this step, allowed or refused, comes out with an
 * event for the audit table (invoice_events). The PDF moves only when the invoice is settled
 * (move: true); a first of two approvals leaves it awaiting_approval.
 * =================================================================== */
exports.step = function (input) {
  var C = {
    x_drive: '9WE8YL-EPJAO3', x_name: 'WWO2NY-WRVEGO', x_fields: 'KA4QOA-PX5KWB', x_valid: 'OZLW2E-6OGXGW',
    x_summary: 'MYO6LG-5WW64X',
    x_state: 'NGVEEZ-QZYAXK', x_at: 'W2WWD3-ZPLB2B',
    l_drive: 'WWW3Y4-NLPWYN', l_at: 'KXYQDV-V65XZB', l_note: 'Y8WPVW-K8JZQV'
  };
  var SP = sharepointPlaces(input, ['sharepoint_drive_id', 'processed_folder_id', 'exceptions_folder_id']);
  var FOLDERS = {
    approve: { id: SP.processed_folder_id, name: 'Processed' },
    reject: { id: SP.exceptions_folder_id, name: 'Exceptions' }
  };

  function rows(a) { return Array.isArray(a) ? a : []; }
  function cell(row, id) {
    var p = (row && row.properties) || {};
    var v = p[id];
    if (v === undefined || v === null) { return ''; }
    v = String(v);
    return v === 'null' ? '' : v;
  }
  function num(id) { var n = parseInt(id, 10); return isNaN(n) ? 0 : n; }
  function ts(s) { var t = Date.parse(s); return isNaN(t) ? 0 : t; }
  function newest(list, driveCol, atCol, d) {
    var best = null;
    list.forEach(function (r) {
      if (cell(r, driveCol) !== d) { return; }
      if (!best) { best = r; return; }
      var ta = ts(cell(r, atCol)), tb = ts(cell(best, atCol));
      if (ta > tb || (ta === tb && num(r.id) > num(best.id))) { best = r; }
    });
    return best;
  }
  function r4(n) { return Math.round(n * 10000) / 10000; }
  function r2(n) { return Math.round(n * 100) / 100; }
  function n(x) { return typeof x === 'number' && isFinite(x) ? x : null; }
  function tally(list) {
    var sum = 0;
    list.forEach(function (l) { if (l && n(l.amount) !== null) { sum += l.amount; } });
    return { count: list.length, sum: r2(sum) };
  }
  function sameLines(a, b) {
    var key = function (l) { return [String((l && l.description) || '').trim(), n(l && l.quantity), n(l && l.unit_price), n(l && l.amount)].join('|'); };
    return a.length === b.length && a.every(function (l, i) { return key(l) === key(b[i]); });
  }

  var di = input.decide || {};
  var d = String(di.drive_item_id || '');
  var decision = ['approve', 'reject', 'save', 'verify_bank', 'resolve_rejection'].indexOf(di.decision) !== -1 ? di.decision : 'approve';
  var by = di.decided_by ? String(di.decided_by) : 'unknown';
  var note = di.note ? String(di.note) : '';
  var corrections = (di.corrections && typeof di.corrections === 'object' && !Array.isArray(di.corrections)) ? di.corrections : {};
  var boxes = (di.boxes && typeof di.boxes === 'object' && !Array.isArray(di.boxes)) ? di.boxes : {};
  var toConfirm = Array.isArray(di.confirmed) ? di.confirmed.map(String) : [];
  var newLines = Array.isArray(di.lines) ? di.lines : null, linesCorrected = false;
  var now = new Date().toISOString();
  // The project's settings reach this step through script-1 (decide.policy, decide.limit).
  var policyRaw = input.policy !== undefined ? input.policy : di.policy;
  var limitRaw = input.limit !== undefined ? input.limit : di.limit;
  var policy = readApprovalPolicy(policyRaw);
  var limits = readApprovalLimits(limitRaw === undefined || limitRaw === null || limitRaw === ''
    ? [] : [{ properties: { 'Column 1': 'auto_approve_limit', 'Column 2': String(limitRaw) } }]);
  // The Rules page's limits over the project settings' (script-1 passes them as decide.rules).
  var rulesIn = di.rules && typeof di.rules === 'object' ? di.rules : null;
  limits = limitsWithRules(limits, rulesIn);

  // One audit entry per request that reaches here, allowed or refused (invoice_events).
  function event(outcome, extra) {
    var e = { at: now, drive_item_id: d, file_name: ext ? cell(ext, C.x_name) : '', action: decision, by: by,
      role: roleOf(policy, by) || '', outcome: outcome, detail: JSON.stringify(extra || {}).slice(0, 3800) };
    return e;
  }
  function refuse(message, code, extra) {
    var r = { found: false, refused: true, drive_item_id: d, message: message, code: code || 'REFUSED' };
    r.event = event('refused', { code: r.code, message: message, extra: extra || null });
    return r;
  }

  var ext = newest(rows(input.ext1).concat(rows(input.ext2)), C.x_drive, C.x_at, d);
  if (!ext) {
    var nf = { found: false, refused: false, drive_item_id: d, message: 'not found' };
    nf.event = event('not_found', {});
    return nf;
  }
  // Only an open invoice takes a decision. A decided or withdrawn one is refused, and so is one
  // that changed after the reviewer opened it: the app sends the state and the number of
  // decisions it saw, and a second reviewer's decision in between makes them differ.
  var prevState = cell(ext, C.x_state), seen = 0;
  try { var pv = JSON.parse(cell(ext, C.x_valid) || '{}'); seen = pv && Array.isArray(pv.decisions) ? pv.decisions.length : 0; } catch (e) { seen = 0; }
  // resolve_rejection (added 2026-12-10): the person who handles a rejection closes it with what
  // was done. Only on a rejected invoice with an open rejection; only its owner or an admin (or,
  // with no owner named, a manager). The invoice stays rejected and nothing moves.
  if (decision === 'resolve_rejection') {
    var vr;
    try { vr = JSON.parse(cell(ext, C.x_valid) || '{}'); } catch (e) { vr = null; }
    var rj = vr && vr.rejection && typeof vr.rejection === 'object' ? vr.rejection : null;
    if (prevState !== 'rejected' || !rj) { return refuse('This invoice has no rejection to resolve.', 'NO_REJECTION'); }
    if (rj.status !== 'open') { return refuse('This rejection is already ' + rj.status + '.', 'SETTLED'); }
    if (!mayResolveRejection(rj, by, roleOf(policy, by) || '')) {
      var ownerName = rj.owner ? ((policy.names && policy.names[rj.owner]) || 'someone else') : 'a ' + (rj.owner_role === 'admin' ? 'admin' : 'manager');
      return refuse('This rejection is handled by ' + ownerName + '.', 'NOT_OWNER');
    }
    var what = note.trim();
    if (what.length < REJECT_MIN_NOTE) { return refuse('Say what was done (at least ' + REJECT_MIN_NOTE + ' characters).', 'NOTE_REQUIRED'); }
    rj.status = 'resolved'; rj.resolved_by = by; rj.resolved_at = now; rj.resolution = what.slice(0, 600);
    if (!Array.isArray(vr.decisions)) { vr.decisions = []; }
    vr.decisions.push({ decision: 'resolve_rejection', by: by, role: roleOf(policy, by) || '', at: now, note: what.slice(0, 600), reason: rj.code });
    var ledR = newest(rows(input.led1).concat(rows(input.led2)), C.l_drive, C.l_at, d);
    var priorR = ledR ? cell(ledR, C.l_note) : '';
    return {
      found: true, drive_item_id: d, row_id: String(ext.id), file_name: cell(ext, C.x_name), previous_state: prevState, review_state: prevState,
      fields_json: cell(ext, C.x_fields), summary_json: cell(ext, C.x_summary), summary_changed: [], validation_json: JSON.stringify(vr),
      corrected: [], reboxed: [], confirmed: [], lines_corrected: false, decided_at: now,
      ledger_found: !!ledR, ledger_row_id: ledR ? String(ledR.id) : '',
      ledger_note: ledR ? (priorR ? priorR + '; ' : '') + 'rejection resolved by ' + by + ' at ' + now : '',
      move: false, message: 'Rejection resolved.', target_folder_id: FOLDERS.reject.id, target_name: FOLDERS.reject.name,
      graph_endpoint: '/drives/' + SP.sharepoint_drive_id + '/items/' + encodeURIComponent(d),
      warnings: [], event: event('recorded', { state: prevState, rejection: rj.id, reason: rj.code, resolution: what.slice(0, 500) })
    };
  }
  if (prevState === 'approved' || prevState === 'rejected' || prevState === 'withdrawn') {
    return refuse('This invoice is already ' + prevState + '.', 'SETTLED');
  }
  // A rejection needs a reason from the list and a note saying what is wrong: someone acts on it.
  var rejection = null;
  if (decision === 'reject') {
    var rr = rejectionRecord(di.reason, note, by, now, policy.rejectOwners, null);
    if (rr.error) { return refuse(rr.error, 'REASON_REQUIRED'); }
    rejection = rr.rejection;
  }
  var ex = di.expect;
  if (ex && (String(ex.review_state) !== prevState || Number(ex.decisions) !== seen)) {
    return refuse('Someone else has decided or changed this invoice since you opened it. Refresh to see it as it is now.', 'STALE');
  }

  var led = newest(rows(input.led1).concat(rows(input.led2)), C.l_drive, C.l_at, d);

  var warnings = [];
  var summaryOut = cell(ext, C.x_summary), afterReview = null;

  // fields_json: merge corrections and boxes. If the stored JSON is unreadable, leave it alone.
  var fieldsRaw = cell(ext, C.x_fields), fields = null, corrected = Object.keys(corrections), reboxed = Object.keys(boxes), confirmed = [];
  try { fields = fieldsRaw ? JSON.parse(fieldsRaw) : {}; } catch (e) { fields = null; }
  var fieldsOut = fieldsRaw;
  if (fields && typeof fields === 'object' && !Array.isArray(fields)) {
    corrected.forEach(function (k) {
      var old = fields[k], was = null, keep = {};
      if (old && typeof old === 'object' && !Array.isArray(old)) {
        was = old.v === undefined ? null : old.v;
        ['b', 'bb', 'bwas', 'learned'].forEach(function (x) { if (old[x] !== undefined) { keep[x] = old[x]; } });
      } else if (old !== undefined) { was = old; }
      var nv = corrections[k];
      fields[k] = { v: nv === null || nv === undefined ? null : String(nv), c: 1, by: 'human', was: was };
      // The confidence the value was read at, kept once, so the metrics can say whether low confidence predicted the mistake.
      var wc = old && typeof old === 'object' && !Array.isArray(old)
        ? (typeof old.wc === 'number' ? old.wc : old.by === 'human' ? null : typeof old.c === 'number' ? old.c : null) : null;
      if (wc !== null) { fields[k].wc = wc; }
      Object.keys(keep).forEach(function (x) { fields[k][x] = keep[x]; });
    });
    toConfirm.forEach(function (k) {
      var f = fields[k];
      if (!f || typeof f !== 'object' || Array.isArray(f) || corrections[k] !== undefined || f.by === 'human') { return; }
      if (f.ok !== 'human') { f.oc = typeof f.c === 'number' ? f.c : null; }
      f.ok = 'human';
      f.c = 1;
      confirmed.push(k);
    });
    reboxed.forEach(function (k) {
      if (/^line:/.test(k)) { return; }
      var bx = boxes[k];
      var f = fields[k] && typeof fields[k] === 'object' && !Array.isArray(fields[k]) ? fields[k] : { v: null, c: null };
      var prior = f.b ? f.b : null;
      f.b = { page: Number(bx.page), left: r4(bx.left), top: r4(bx.top), width: r4(bx.width), height: r4(bx.height) };
      f.bb = 'human';
      // The box the pipeline drew, kept once: a second redraw does not overwrite it.
      if (f.bwas === undefined) { f.bwas = prior; }
      fields[k] = f;
    });
    if (newLines) {
      var oldLines = Array.isArray(fields.line_items) ? fields.line_items : [];
      if (!sameLines(oldLines, newLines)) {
        // Quantity x unit price against the amount, with the tolerance WF-I uses.
        fields.line_items = newLines.map(function (l) {
          var q = n(l.quantity), p = n(l.unit_price), a = n(l.amount);
          var exp = q !== null && p !== null && a !== null ? r2(q * p) : null;
          return { description: String(l.description).slice(0, 140), quantity: q, unit_price: p, amount: a,
            expected: exp, balances: exp === null ? null : Math.abs(a - exp) <= Math.max(0.02, Math.abs(q) * 0.005) };
        });
        // A box a reviewer drew for a line stays with the line in the same place.
        fields.line_items.forEach(function (l, i) {
          var o = oldLines[i];
          if (o && o.bb === 'human') { if (o.b) { l.b = o.b; } if (o.pb) { l.pb = o.pb; } l.bb = 'human'; }
        });
        if (fields.line_items_was === undefined) { fields.line_items_was = oldLines; }
        var review = fields.Inv_Line_Items_Review && typeof fields.Inv_Line_Items_Review === 'object' ? fields.Inv_Line_Items_Review : null;
        var nowT = tally(fields.line_items);
        var wasT = review && review.was ? review.was : tally(fields.line_items_was);
        fields.Inv_Line_Items_Review = { by: 'human', was: wasT, v: nowT,
          edited: !(wasT.count !== nowT.count || wasT.sum !== nowT.sum) };
        linesCorrected = true;
      }
    }
    // A box drawn for a line ("line:<n>", counted from 0 in the list as it now stands) is kept on
    // that line item; lines are found on the page from the words otherwise, so only a person's box is stored.
    // A box for one part of a line ("line:<n>:amount") is kept under that part, as pb.amount.
    reboxed.forEach(function (k) {
      var m = /^line:(\d+)(?::(description|quantity|unit_price|amount))?$/.exec(k);
      var list = Array.isArray(fields.line_items) ? fields.line_items : [];
      if (!m || !list[+m[1]] || typeof list[+m[1]] !== 'object') { return; }
      var bx = boxes[k], line = list[+m[1]];
      var box = { page: Number(bx.page), left: r4(bx.left), top: r4(bx.top), width: r4(bx.width), height: r4(bx.height) };
      if (m[2]) { line.pb = line.pb && typeof line.pb === 'object' ? line.pb : {}; line.pb[m[2]] = box; } else { line.b = box; }
      line.bb = 'human';
    });
    var summaryRaw = cell(ext, C.x_summary);
    if (corrected.length || linesCorrected) {
      var revised = reviseAfterReview(summaryRaw, fields, rulesIn);
      if (revised) { fields = revised.fields; summaryOut = JSON.stringify(revised.summary); afterReview = revised; }
    }
    // A cell holds about 4,000 characters; corrections add to the row, so it is fitted again.
    fieldsOut = JSON.stringify(fitFieldsToCell(fields).fields);
  } else if (corrected.length || reboxed.length || newLines) {
    warnings.push('fields_json was unreadable, corrections not applied');
    corrected = [];
    reboxed = [];
    confirmed = [];
  }

  // validation_json: append to decisions. Unreadable JSON is kept verbatim under unparsed_original.
  var validRaw = cell(ext, C.x_valid), valid;
  try { valid = validRaw ? JSON.parse(validRaw) : {}; } catch (e) { valid = { unparsed_original: validRaw }; }
  if (!valid || typeof valid !== 'object' || Array.isArray(valid)) { valid = { unparsed_original: validRaw }; }
  if (!Array.isArray(valid.decisions)) { valid.decisions = []; }

  // The gate: weighed on the invoice as it will stand after this request's corrections.
  var probe = {};
  Object.keys(valid).forEach(function (k) { probe[k] = valid[k]; });
  if (afterReview) { probe.after_review = { errors: afterReview.recheck.errors }; }
  var summaryNow = null;
  try { summaryNow = JSON.parse(summaryOut || '{}'); } catch (e) { summaryNow = {}; }
  var findingsNow = gateFindings(probe, fields && typeof fields === 'object' ? fields : {});
  // A finding the Rules page now sets to warn only does not hold an invoice read before the change.
  var softNow = rulesIn && Array.isArray(rulesIn.warn_only) ? rulesIn.warn_only : [];
  findingsNow = findingsNow.filter(function (c) { return !(RULE_SOFTENABLE[c] && softNow.indexOf(c) !== -1); });
  var gate = decisionGate({
    action: decision, user: by, policy: policy, limits: limits, summary: summaryNow, findings: findingsNow,
    history: valid.decisions, corrected: corrected, lines_corrected: linesCorrected, note: note,
    verification: di.verification || null,
  });
  if (!gate.ok) {
    return refuse(gate.message, gate.code, { findings: findingsNow });
  }
  var state = gate.state || prevState;
  var move = state === 'approved' || state === 'rejected';
  var target = state === 'rejected' ? FOLDERS.reject : FOLDERS.approve;

  if (afterReview) {
    valid.after_review = { at: now, changed: afterReview.changed, errors: afterReview.recheck.errors, warnings: afterReview.recheck.warnings,
      checks: afterReview.recheck.checks };
  }
  var entry = { decision: decision, by: by, role: gate.role, at: now, note: note, corrected: corrected, reboxed: reboxed, confirmed: confirmed, lines_corrected: linesCorrected };
  if (decision === 'approve') { entry.approval = gate.approvals + ' of ' + gate.needed; }
  if (rejection && state === 'rejected') { entry.reason = rejection.code; valid.rejection = rejection; }
  if (decision === 'verify_bank') {
    var vf = di.verification || {};
    entry.bank_ref = gate.bank_ref;
    entry.method = 'call-back';
    entry.phone = String(vf.phone || '').slice(0, 40);
    entry.contact = String(vf.contact || '').slice(0, 120);
  }
  valid.decisions.push(entry);

  var ledgerNote = '';
  if (led) {
    var prior = cell(led, C.l_note);
    var add = (decision === 'save' ? 'corrected' : decision === 'verify_bank' ? 'bank call-back recorded' : state) + ' by ' + by + ' at ' + now;
    ledgerNote = prior ? prior + '; ' + add : add;
  }

  return {
    found: true,
    drive_item_id: d,
    row_id: String(ext.id),
    file_name: cell(ext, C.x_name),
    previous_state: cell(ext, C.x_state),
    review_state: state,
    fields_json: fieldsOut,
    summary_json: summaryOut,
    summary_changed: afterReview ? afterReview.changed : [],
    validation_json: JSON.stringify(valid),
    corrected: corrected,
    reboxed: reboxed,
    confirmed: confirmed,
    lines_corrected: linesCorrected,
    decided_at: now,
    ledger_found: !!led,
    ledger_row_id: led ? String(led.id) : '',
    ledger_note: ledgerNote,
    move: move,
    message: gate.message || '',
    target_folder_id: target.id,
    target_name: target.name,
    graph_endpoint: '/drives/' + SP.sharepoint_drive_id + '/items/' + encodeURIComponent(d),
    warnings: warnings,
    event: event('recorded', { state: state, approval: entry.approval || null, corrected: corrected, lines_corrected: linesCorrected,
      bank_ref: entry.bank_ref || null, findings: findingsNow, note: note.slice(0, 500),
      reason: valid.rejection && entry.reason ? entry.reason : null, owner: valid.rejection && entry.reason ? (valid.rejection.owner || 'any ' + valid.rejection.owner_role) : null })
  };
};
