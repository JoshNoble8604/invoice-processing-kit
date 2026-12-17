/* ===================================================================
 * FIN-REJECT script-2 "Check the draft" - hand-written. Paste BELOW the generated block in
 * build/tray/FIN-REJECT.check.js.
 *
 * Inputs: brief $.steps.script-1.result; model $.steps.storage-2.value (the model's reply, or
 * 'none' when it did not run or failed); trigger $.steps.trigger (data.by).
 * Returns the reply ({ ok, subject, body, to_hint, message }) and event, the invoice_events row.
 * =================================================================== */
exports.step = function (input) {
  var b = input.brief || {};
  var t = (input.trigger && input.trigger.data) || input.trigger || {};
  var out = rejectionDraftCheck(input.model === 'none' ? null : input.model, b);
  if (b.draft && input.model === 'none') { out.message = 'The agent could not be reached. Try Draft again.'; }
  out.event = { at: new Date().toISOString(), drive_item_id: String(t.drive_item_id || ''), file_name: String(b.file_name || ''),
    action: 'rejection_draft', by: String(t.by || 'unknown'), role: '', outcome: out.ok ? 'drafted' : b.draft ? 'failed' : 'none',
    detail: JSON.stringify({ rejection: b.rejection_id, reason: b.code, subject: out.subject, body: out.body, to_hint: out.to_hint, message: out.message }).slice(0, 3800) };
  return out;
};
