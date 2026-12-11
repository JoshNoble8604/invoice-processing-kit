/**
 * FIN-NSB script-2 "Record the bill" - paste BELOW the generated block in build/tray/FIN-NSB.outcome.js.
 * before / after: the SuiteQL results for a bill with this invoice's external id, before and
 * after the post; post: what the post step stored ({ ok: true } or { ok: false, error }).
 * trigger: $.steps.trigger, for who asked (data.by: FIN-API's post_bill; absent on approval).
 *
 * Also returns event, the invoice_events row data-tables-4 appends (audit, added 2026-12-10):
 * action netsuite_bill, outcome made / already made / skipped / failed.
 *
 * And attach (2026-12-11): { ok, bill_id, drive_item_id, file_name } - when ok and the RESTlet
 * is set up ($.config.netsuite_restlet_url), the PDF is attached to the bill (sharepoint-1 ...
 * netsuite-4, then script-3 records it).
 */
exports.step = function (input) {
  var plan = input.plan || {};
  var row = plan.row || null;
  var now = new Date().toISOString();
  var out = netsuiteBillOutcome(plan, input.before, input.after, input.post, now, row);
  var t = (input.trigger && input.trigger.data) || input.trigger || {};
  // What this run did: found the bill already made, made it, skipped, or failed. A bill kept
  // from an earlier run (NetSuite no longer finds it) is a failure here, not "made".
  var outcome = suiteqlRows(input.before)[0] ? 'already made' : suiteqlRows(input.after)[0] ? 'made'
    : !plan.post ? 'skipped' : 'failed';
  out.event = { at: now, drive_item_id: String(t.drive_item_id || (row && row.drive_item_id) || ''), file_name: String((row && row.file_name) || ''),
    action: 'netsuite_bill', by: String(t.by || 'on approval'), role: t.by ? 'user' : 'system',
    outcome: outcome, detail: String(out.message || '').slice(0, 500) };
  out.attach = netsuiteAttachPlan(out.bill, out.event.drive_item_id, out.event.file_name);
  return out;
};
