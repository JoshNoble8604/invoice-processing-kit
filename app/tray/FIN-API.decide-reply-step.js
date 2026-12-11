/**
 * FIN-API script-4 "Build the decision reply" - hand-written, pasted as-is (no generated block).
 *
 * FIN-API action "decide": builds the 200 reply once the row, file and ledger are written.
 * plan is script-3's result; move is what the move step stored: { ok: true, status } or
 * { ok: false, message }, or nothing when the invoice was not settled and nothing was moved
 * (a saved correction, a bank call-back, or the first of two approvals). bill is what FIN-NSB
 * handed back for an approved invoice ({ bill, message }), or {} when it was not asked.
 */
exports.step = function (input) {
  var p = input.plan || {};
  var m = input.move || {};
  var moved = p.move === true && m.ok === true;
  var what = p.review_state === 'awaiting_approval' ? 'awaiting a second approval' : p.review_state;
  var parts = [p.file_name + ' ' + what];
  if (p.corrected && p.corrected.length) { parts.push('corrected ' + p.corrected.join(', ')); }
  if (p.move === true) {
    parts.push(moved ? 'file is in ' + p.target_name : 'file not moved to ' + p.target_name + ': ' + (m.message || 'move failed'));
  }
  var b = input.bill && typeof input.bill === 'object' ? input.bill : {};
  if (b.message) { parts.push(b.message); }
  else if (p.review_state === 'approved' && p.move === true) { parts.push('NetSuite did not answer about the bill'); }
  if (p.message) { parts.push(p.message); }
  if (!p.ledger_found) { parts.push('no ledger row to annotate'); }
  (p.warnings || []).forEach(function (w) { parts.push(w); });
  return {
    ok: true,
    review_state: p.review_state,
    moved_to: moved ? p.target_name : null,
    message: parts.join('; ')
  };
};
