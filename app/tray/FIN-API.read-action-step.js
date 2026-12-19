/**
 * FIN-API script-1 "Read the action" - hand-written. Paste BELOW the generated block in
 * build/tray/FIN-API.read-action.js.
 *
 * Dispatch for FIN-API. The caller is authenticated by API Management (bearer token of an
 * Access control client) before this workflow runs, so there is no token check here.
 *
 * Output action is one of: sweep, list, decide, check, checks, rejection_draft, emails (and the rest below), invalid, unknown. branch-1
 * routes on it. invalid means a decide or check request failed input validation (reason in
 * invalid_reason).
 *
 * check records a person's check of a read, apart from the live record, in invoice_checks:
 * labels (field name -> 1 when the read is right, or the correct value as a string, or null
 * for a value that is not on the page), and lines, the correct line items when the read
 * ones were wrong, and boxes, where the person drew a field or a part of a line, kept in the
 * labels cell as _boxes. It decides nothing and moves nothing. checks lists every check on file.
 *
 * decide takes corrections (field name -> new value), boxes (field name -> where on the
 * page a reviewer drew it: { page, left, top, width, height }, fractions of the page) and
 * confirmed (field names a reviewer checked and found read correctly). lines, when sent, is the
 * whole corrected list of line items: [{ description, quantity, unit_price, amount }].
 * expect, when sent, is { review_state, decisions }: the invoice as the reviewer opened it.
 * script-3 refuses the decision if the row no longer matches. decision is approve, reject,
 * save (corrections only) or verify_bank (verification: { method, phone, contact, confirmed },
 * no corrections); script-3 decides whether this person may.
 *
 * The approval policy (added 2026-12-03) is kept as numbered versions in the data table
 * approval_policy_versions (policy_rows), with the number and fingerprint of the last save in
 * workflow storage (policy_head). This step reads which version is in force, or finds it broken,
 * and hands it to script-3 as decide.policy (empty when broken, so every decision is refused).
 * approval_policy in the project settings names the admins who may always repair it, and is the
 * policy until the first version is saved.
 *
 * policy (user) returns the policy, its history and what this person may do, as record.
 * policy_save (user, policy, expect_version, note) plans a new version: policy_out.row for the
 * table, policy_out.head for storage, policy_out.event for invoice_events, and the reply.
 * A refused save writes only its event.
 *
 * The field settings (added 2026-12-10): custom fields, labels, guidance and hidden fields, kept
 * the same way in field_settings_versions (field_rows), with the last save's number and
 * fingerprint in ACCOUNT storage (field_head, key field_settings_head), because WF-I checks them
 * too. Admins of the approval policy in force, and the admins named in the project settings, may
 * save them. fields (user) returns them as record; fields_save (user, settings, expect_version,
 * note) plans a new version as fields_out, shaped like policy_out.
 *
 * reread (drive_item_id, file_name, user; added 2026-12-10) asks FIN-REREAD-ONE, fire and forget, to read
 * an open invoice again from its saved page words: reread_out { ok, message, call, event }.
 * files (op, and drive_item_id, path, or name and url; added 2026-12-18): the app's files through
 * FIN-FILES, for an app with no SharePoint auth. files_input is handed to "Files: what to ask the
 * file store", which allows only the ops and folders in lib/validation.js appFileFirst.
 * post_bill (drive_item_id; added 2026-12-10) asks FIN-NSB again for the NetSuite vendor bill of
 * an approved invoice, after NetSuite refused it on approval (goods not yet received, say). It
 * is safe to repeat: FIN-NSB makes a bill only when none exists for the invoice, and only for
 * an invoice that is approved. bill_input is what FIN-NSB is called with.
 */
exports.step = function (input) {
  var FC = { version: 'KPQVXP-DDVNAB', settings_json: 'NGR4BB-8KE3L6', saved_by: 'P3XRWZ-85BEEP', saved_at: 'NGK3WE-6XWBGQ',
    prev_fp: 'WWW8RN-BV4ABB', fp: 'WXJV2K-JGALKB', note: 'WWA8WR-GVKRB4' };
  var PC = { version: 'Y8QLGN-KYWAGX', policy_json: 'KAL5Y2-625X4B', saved_by: 'NGWDGV-D8EBGL', saved_at: 'KANY8B-GGWLZ2',
    prev_fp: 'KG52KV-GW2452', fp: 'NN3YDL-3Q6OJ8', note: 'YK6J6D-BKOA5J' };
  var t = input.t || {};
  var raw = (t.body && typeof t.body === 'object') ? t.body
        : (t.data && typeof t.data === 'object') ? t.data : t;

  // Only requests the review app signed are read (security finding F-01, 2026-12-11). The
  // user in a signed request is the app's signed-in user; anything unsigned, stale, signed
  // with a key not in app_signing_keys, or from a different release is refused here.
  var signedCheck = verifySignedRequest(raw, input.signing_keys, Date.now());
  if (!signedCheck.ok) {
    // branch-1 sends "unknown" to trigger-reply-3, which replies 400 with this refusal.
    return { action: 'unknown', requested_action: '', refusal: signedCheck.message };
  }
  var b = signedCheck.request;

  var requested = String(b.action || '').toLowerCase();
  var action = ['sweep', 'list', 'decide', 'check', 'checks', 'policy', 'policy_save', 'fields', 'fields_save', 'post_bill', 'reread', 'rejection_draft', 'emails', 'files'].indexOf(requested) !== -1 ? requested : 'unknown';

  // Pass only_names / limit to FIN-0 only when the caller sent them.
  var sweepInput = {};
  if (b.only_names !== undefined && b.only_names !== null) { sweepInput.only_names = b.only_names; }
  if (b.limit !== undefined && b.limit !== null && b.limit !== '') { sweepInput.limit = b.limit; }

  function frac(n) { return typeof n === 'number' && isFinite(n) && n >= 0 && n <= 1; }
  function badBoxes(x) {
    if (x === undefined || x === null) { return ''; }
    if (typeof x !== 'object' || Array.isArray(x)) { return 'boxes must be an object of field name to box'; }
    var bad = Object.keys(x).filter(function (k) {
      var v = x[k];
      return !v || typeof v !== 'object' || !(v.page >= 1 && v.page === Math.floor(v.page))
        || !frac(v.left) || !frac(v.top) || !frac(v.width) || !frac(v.height)
        || v.width <= 0 || v.height <= 0 || v.left + v.width > 1.0001 || v.top + v.height > 1.0001;
    });
    return bad.length ? 'boxes are not on the page for ' + bad.join(', ') : '';
  }
  function numOrNull(n) { return n === null || (typeof n === 'number' && isFinite(n)); }
  function badLines(x) {
    if (x === undefined || x === null) { return ''; }
    if (!Array.isArray(x) || x.length > 200) { return 'lines must be a list of at most 200 line items'; }
    var bad = x.some(function (l) {
      return !l || typeof l !== 'object' || typeof l.description !== 'string' || l.description.length > 500
        || !numOrNull(l.quantity) || !numOrNull(l.unit_price) || !numOrNull(l.amount);
    });
    return bad ? 'each line needs a description and numbers (or null) for quantity, unit price and amount' : '';
  }

  // The approval policy in force, read on every request (the table holds a row per change).
  var settings = input.policy === undefined || input.policy === null ? '' : String(input.policy);
  var policyRows = (Array.isArray(input.policy_rows) ? input.policy_rows : []).map(function (r) {
    var p = (r && r.properties) || {}, o = {};
    Object.keys(PC).forEach(function (k) { var v = p[PC[k]]; o[k] = v === undefined || v === null ? '' : String(v); });
    return o;
  });
  var head = input.policy_head && typeof input.policy_head === 'object' ? input.policy_head : null;
  var state = readPolicyVersions(policyRows, head, settings);
  var limitRaw = input.limit === undefined || input.limit === null ? '' : String(input.limit);
  var limits = readApprovalLimits(limitRaw ? [{ properties: { 'Column 1': 'auto_approve_limit', 'Column 2': limitRaw } }] : []);
  var policyOut = {};
  var now = new Date().toISOString();
  var asker = b.user === undefined || b.user === null ? '' : String(b.user).trim();
  // Who holds which role comes from Helix (2026-12-11): the app signs the roles the platform
  // gave the signed-in user (b.roles). Without that list (a scheduled run) the policy's own lists
  // apply; with an empty one, nothing is allowed.
  // The person acting: user on most actions, decided_by on a decision, checked_by on a check.
  var actor = asker || String(b.decided_by || b.checked_by || '').trim();
  state = withHelixRoles(state, actor, b.roles);

  if (action === 'policy') { policyOut = { record: policyView(state, asker, limits) }; }

  if (action === 'policy_save') {
    var plan = planPolicySave({ state: state, user: asker, proposed: b.policy, expect_version: b.expect_version, note: b.note, now: now, roster: b.roster });
    var who = state.policy && state.policy.admins.indexOf(asker) !== -1 ? 'admin'
      : (state.settings_admins || []).indexOf(asker) !== -1 ? 'settings admin' : '';
    var evt = { at: now, drive_item_id: 'approval_policy', file_name: '', action: 'policy_save', by: asker || 'unknown', role: who,
      outcome: plan.ok ? 'recorded' : 'refused',
      detail: JSON.stringify(plan.ok ? { version: plan.row.version, changes: plan.changes, note: plan.row.note, reset: plan.row.prev_fp === 'reset' }
        : { code: plan.code, message: plan.message }).slice(0, 3800) };
    if (plan.ok) {
      var after = readPolicyVersions(policyRows.concat([plan.row]), plan.head, settings);
      var cells = {};
      Object.keys(PC).forEach(function (k) { cells[k] = String(plan.row[k]); });
      policyOut = { ok: true, message: 'Saved as version ' + plan.row.version + (plan.changes.length ? ': ' + plan.changes.join('; ') : '') + '.',
        row: cells, head: plan.head, event: evt, record: policyView(after, asker, limits) };
    } else {
      policyOut = { ok: false, message: plan.message, code: plan.code, event: evt, record: policyView(state, asker, limits) };
    }
  }

  // The field settings in force, checked the same way.
  var fieldRows = (Array.isArray(input.field_rows) ? input.field_rows : []).map(function (r) {
    var p = (r && r.properties) || {}, o = {};
    Object.keys(FC).forEach(function (k) { var v = p[FC[k]]; o[k] = v === undefined || v === null ? '' : String(v); });
    return o;
  });
  var fieldHead = input.field_head && typeof input.field_head === 'object' ? input.field_head : null;
  var fieldState = action === 'fields' || action === 'fields_save' || action === 'decide' || action === 'reread' ? readFieldSettings(fieldRows, fieldHead) : null;
  var fieldsOut = {};
  if (action === 'fields') { fieldsOut = { record: fieldSettingsView(fieldState, state, asker, limits) }; }
  if (action === 'fields_save') {
    var fplan = planFieldSettingsSave({ state: fieldState, policy: state, user: asker, proposed: b.settings, expect_version: b.expect_version, note: b.note, now: now });
    var fevt = { at: now, drive_item_id: 'field_settings', file_name: '', action: 'fields_save', by: asker || 'unknown',
      role: state.policy && state.policy.admins.indexOf(asker) !== -1 ? 'admin' : (state.settings_admins || []).indexOf(asker) !== -1 ? 'settings admin' : '',
      outcome: fplan.ok ? 'recorded' : 'refused',
      detail: JSON.stringify(fplan.ok ? { version: fplan.row.version, changes: fplan.changes, note: fplan.row.note, reset: fplan.row.prev_fp === 'reset' }
        : { code: fplan.code, message: fplan.message }).slice(0, 3800) };
    if (fplan.ok) {
      var fafter = readFieldSettings(fieldRows.concat([fplan.row]), fplan.head);
      var fcells = {};
      Object.keys(FC).forEach(function (k) { fcells[k] = String(fplan.row[k]); });
      fieldsOut = { ok: true, message: 'Saved as version ' + fplan.row.version + (fplan.changes.length ? ': ' + fplan.changes.join('; ') : '') + '. Invoices read from now on use it.',
        row: fcells, head: fplan.head, event: fevt, record: fieldSettingsView(fafter, state, asker, limits) };
    } else {
      fieldsOut = { ok: false, message: fplan.message, code: fplan.code, event: fevt, record: fieldSettingsView(fieldState, state, asker, limits) };
    }
  }

  // decide: validate the input here so a bad request never touches the tables.
  var decideInput = {}, invalidReason = '';
  if (action === 'decide') {
    var id = b.drive_item_id === undefined || b.drive_item_id === null ? '' : String(b.drive_item_id).trim();
    var decision = String(b.decision || '').toLowerCase();
    var corr = b.corrections;
    if (!id) { invalidReason = 'drive_item_id is required'; }
    else if (['approve', 'reject', 'save', 'verify_bank', 'resolve_rejection'].indexOf(decision) === -1) { invalidReason = 'decision must be approve, reject, save, verify_bank or resolve_rejection'; }
    else if (decision === 'resolve_rejection' && ((corr && Object.keys(corr).length) || (b.lines && b.lines.length) || (b.boxes && Object.keys(b.boxes).length))) {
      invalidReason = 'a rejection is resolved on its own, without corrections';
    }
    else if (decision === 'verify_bank' && (!b.verification || typeof b.verification !== 'object' || Array.isArray(b.verification))) {
      invalidReason = 'verify_bank needs verification: { method, phone, contact, confirmed }';
    }
    else if (decision === 'verify_bank' && ((corr && Object.keys(corr).length) || (b.lines && b.lines.length))) {
      invalidReason = 'a bank call-back is recorded on its own, without corrections';
    }
    else if (corr !== undefined && corr !== null && (typeof corr !== 'object' || Array.isArray(corr))) {
      invalidReason = 'corrections must be an object of field name to string';
    }
    else if (b.confirmed !== undefined && b.confirmed !== null
        && (!Array.isArray(b.confirmed) || b.confirmed.some(function (k) { return typeof k !== 'string'; }))) {
      invalidReason = 'confirmed must be a list of field names';
    }
    else if (b.expect !== undefined && b.expect !== null && (typeof b.expect !== 'object' || Array.isArray(b.expect)
        || typeof b.expect.review_state !== 'string' || !(b.expect.decisions >= 0 && b.expect.decisions === Math.floor(b.expect.decisions)))) {
      invalidReason = 'expect must be { review_state, decisions } as the invoice was when it was opened';
    }
    else { invalidReason = badBoxes(b.boxes) || badLines(b.lines); }
    if (invalidReason) {
      action = 'invalid';
    } else {
      decideInput = {
        drive_item_id: id,
        decision: decision,
        corrections: corr || {},
        boxes: b.boxes || {},
        confirmed: b.confirmed || [],
        lines: Array.isArray(b.lines) ? b.lines : null,
        note: b.note === undefined || b.note === null ? '' : String(b.note),
        // reject: why, a code from REJECT_REASONS (lib/validation.js); script-3 refuses without one.
        reason: b.reason === undefined || b.reason === null ? '' : String(b.reason).slice(0, 40),
        decided_by: b.decided_by ? String(b.decided_by) : 'unknown',
        expect: b.expect ? { review_state: b.expect.review_state, decisions: b.expect.decisions } : null,
        // The policy version in force (empty when it is broken) and auto_approve_limit, for script-3.
        policy: state.ok && state.policy ? JSON.stringify(state.policy) : '',
        limit: limitRaw,
        // The Rules page's limits and warn-only findings, from the field settings in force.
        rules: settingsRules(fieldState),
        verification: decision === 'verify_bank' ? {
          method: String(b.verification.method || ''), phone: String(b.verification.phone || '').slice(0, 40),
          contact: String(b.verification.contact || '').slice(0, 120), confirmed: b.verification.confirmed === true
        } : null
      };
    }
  }

  // check: the person's labels, each cell fitted to what a data-table cell holds.
  var checkInput = {};
  if (action === 'check') {
    var cid = b.drive_item_id === undefined || b.drive_item_id === null ? '' : String(b.drive_item_id).trim();
    var labels = b.labels;
    var badLabel = labels && typeof labels === 'object' && !Array.isArray(labels) && Object.keys(labels).filter(function (k) {
      var v = labels[k];
      return !/^Inv_[A-Za-z_]+$/.test(k) || !(v === 1 || v === null || (typeof v === 'string' && v.length <= 500));
    });
    // Boxes drawn while checking (field or line:<n>:<part> -> where it is printed) are kept with
    // the labels as _boxes: the table has no column of its own for them.
    var cboxes = {};
    if (b.boxes && typeof b.boxes === 'object' && !Array.isArray(b.boxes)) {
      Object.keys(b.boxes).forEach(function (k) {
        var v = b.boxes[k], r = function (n) { return Math.round(n * 10000) / 10000; };
        if (v && typeof v === 'object') { cboxes[k] = { page: v.page, left: r(v.left), top: r(v.top), width: r(v.width), height: r(v.height) }; }
      });
    }
    var labelsJson = labels && typeof labels === 'object' && !Array.isArray(labels)
      ? JSON.stringify(Object.keys(cboxes).length ? Object.assign({}, labels, { _boxes: cboxes }) : labels) : '';
    var linesJson = Array.isArray(b.lines) ? JSON.stringify(b.lines) : '';
    if (!cid) { invalidReason = 'drive_item_id is required'; }
    else if (!labelsJson || !Object.keys(labels).length) { invalidReason = 'labels must be an object of field name to 1, the correct value, or null'; }
    else if (badLabel.length) { invalidReason = 'labels are not 1, a value or null for ' + badLabel.join(', '); }
    else if (labelsJson.length > 3900) { invalidReason = Object.keys(cboxes).length
      ? 'the labels and the ' + Object.keys(cboxes).length + ' boxes drawn are too long to keep together; save the check with fewer boxes'
      : 'the labels are too long to keep; check fewer fields at a time'; }
    else { invalidReason = badBoxes(b.boxes) || badLines(b.lines) || (linesJson.length > 3900 ? 'the corrected line items are too long to keep' : ''); }
    if (invalidReason) {
      action = 'invalid';
    } else {
      checkInput = {
        drive_item_id: cid,
        file_name: b.file_name ? String(b.file_name).slice(0, 300) : '',
        labels_json: labelsJson,
        lines_json: linesJson,
        checked_by: b.checked_by ? String(b.checked_by) : 'unknown',
        checked_at: new Date().toISOString()
      };
    }
  }

  // rejection_draft (added 2026-12-10): FIN-REJECT drafts the follow-up of an invoice's open
  // rejection. Managers and admins only: they are who rejections go to. FIN-REJECT checks the
  // invoice is rejected and the rejection still open.
  var rejectInput = {};
  if (action === 'rejection_draft') {
    var rjid = b.drive_item_id === undefined || b.drive_item_id === null ? '' : String(b.drive_item_id).trim();
    var rjp = state && state.ok ? state.policy : null;
    var rjRole = !rjp || !asker || asker === 'unknown' ? '' : rjp.admins.indexOf(asker) !== -1 ? 'admin' : rjp.approvers.indexOf(asker) !== -1 ? 'approver' : '';
    if (!rjid) { invalidReason = 'drive_item_id is required'; action = 'invalid'; }
    else if (!rjRole) { invalidReason = 'Only a manager or an admin can have a rejection\'s follow-up drafted.'; action = 'invalid'; }
    else { rejectInput = { drive_item_id: rjid, by: asker }; }
  }

  var billInput = {};
  if (action === 'post_bill') {
    var bid = b.drive_item_id === undefined || b.drive_item_id === null ? '' : String(b.drive_item_id).trim();
    if (!bid) { invalidReason = 'drive_item_id is required'; action = 'invalid'; }
    else { billInput = { drive_item_id: bid, by: asker || 'unknown' }; } // by: for FIN-NSB's audit row
  }

  // reread (added 2026-12-10): read an open invoice again from its saved page words. Refused
  // here for anyone without an invoice role; FIN-REREAD-ONE refuses a settled invoice.
  var rereadOut = {};
  if (action === 'reread') {
    rereadOut = rereadRequest(state, asker, b.drive_item_id, b.file_name, settingsRules(fieldState), now);
  }

  var filesInput = {};
  if (action === 'files') {
    filesInput = { op: String(b.op || ''), drive_item_id: b.drive_item_id === undefined || b.drive_item_id === null ? '' : String(b.drive_item_id),
      path: String(b.path || ''), name: String(b.name || ''), url: String(b.url || ''), expires: Number(b.expires) || 0 };
  }

  return { action: action, requested_action: requested, files_input: filesInput, refusal: action === 'unknown' ? 'unknown action: ' + requested.slice(0, 40) : '', reject_input: rejectInput, bill_input: billInput, reread_out: rereadOut, sweep_input: sweepInput, decide_input: decideInput, check_input: checkInput, invalid_reason: invalidReason,
    policy_out: policyOut, policy_problem: state.ok ? '' : state.problem, fields_out: fieldsOut };
};
