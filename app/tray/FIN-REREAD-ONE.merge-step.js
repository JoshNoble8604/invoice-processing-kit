/* ===================================================================
 * FIN-REREAD-ONE script-2 "Add what the new read found" - hand-written. Paste BELOW the
 * generated block in build/tray/FIN-REREAD-ONE.merge.js.
 *
 * Inputs (script variables):
 *   trigger        $.steps.trigger                      the whole trigger, read as data.*:
 *                    row_id (mode add, from FIN-REREAD), drive_item_id, mode ('replace' from
 *                    FIN-API's reread; else add), by (who asked), rules (the Rules page's
 *                    settings). Taken whole because a key a caller leaves out would fail a
 *                    jsonpath variable; FIN-API wraps its fire-and-forget inputs in data.
 *   ext1           $.steps.data-tables-1.elements       invoice_extractions, read just now
 *   ext2           $.steps.data-tables-2.elements       its second page
 *   read           $.steps.call-workflow-1.response     WF-I's record for the transcript
 *   evidence       $.steps.script-1.result.evidence     the page words, for boxes
 *
 * The row is read after WF-I, not before, so a decision made meanwhile is never written over.
 *
 * mode add (FIN-REREAD, one-off): only fields the row lacks are added; values already stored,
 * and anything a reviewer touched, stay as they are. added 0 means nothing to write.
 *
 * mode replace ("Read it again" in the review app, added 2026-12-10): the new read replaces the
 * machine's values on an open invoice; what people did stays, and the rules are run again
 * (rereadReplacePlan). Also returns summary_json and validation_json, written by the steps
 * under "Replacing?". A settled invoice is not written.
 *
 * fields_json '' means nothing to write. row_id is the row to write.
 * =================================================================== */
exports.step = function (input) {
  var t = (input.trigger && input.trigger.data) || input.trigger || {};
  input = { row_id: t.row_id, drive_item_id: t.drive_item_id, mode: t.mode, by: t.by, rules: t.rules && typeof t.rules === 'object' ? t.rules : null,
    ext1: input.ext1, ext2: input.ext2, read: input.read, evidence: input.evidence };
  var rows = (Array.isArray(input.ext1) ? input.ext1 : []).concat(Array.isArray(input.ext2) ? input.ext2 : []);
  if (input.mode === 'replace') {
    var plan = rereadReplacePlan(rows, input.drive_item_id, input.read || {}, input.evidence, input.rules || null, input.by, new Date().toISOString());
    return { replace: plan.write, added: plan.write ? plan.changed.length : 0, what: plan.changed || [], skipped: plan.skipped,
      row_id: plan.row_id, fields_json: plan.fields_json, summary_json: plan.summary_json, validation_json: plan.validation_json };
  }
  var none = function (why) { return { replace: false, added: 0, skipped: why, row_id: '', fields_json: '', summary_json: '', validation_json: '' }; };
  var row = rows.filter(function (r) { return r && String(r.id) === String(input.row_id); })[0];
  var stored = row && row.properties ? row.properties['KA4QOA-PX5KWB'] : null;
  if (!stored) { return none('row not found'); }
  var read = input.read || {};
  var fresh = null;
  try { fresh = typeof read.fields_json === 'string' ? JSON.parse(read.fields_json) : read.fields_json; } catch (e) { fresh = null; }
  if (!fresh || typeof fresh !== 'object') { return none('the new read could not be parsed'); }
  if (input.evidence && typeof input.evidence === 'object') { fresh = invoiceFieldBoxes(fresh, input.evidence); }
  var r = refreshFromReread(stored, fresh);
  if (!r) { return none('stored fields unreadable'); }
  // A cell holds about 4,000 characters: the least useful parts go first, and are named.
  var fit = fitFieldsToCell(r.fields);
  return { replace: false, added: r.added.length, what: r.added, dropped: fit.dropped, row_id: String(row.id),
    fields_json: JSON.stringify(fit.fields), summary_json: '', validation_json: '' };
};
