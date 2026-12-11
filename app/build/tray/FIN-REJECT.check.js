/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-REJECT.check.
 *
 * Take the model's draft of a rejection follow-up apart, or say why there is none
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: rejectionDraftCheck
 * =================================================================== */
/** FIN-REJECT script-2: the model's reply as { ok, subject, body, to_hint, message }; every key always present. */
function rejectionDraftCheck(model, brief) {
  var b = brief || {};
  if (!b.draft) { return { ok: false, subject: '', body: '', to_hint: '', message: String(b.message || 'Nothing to draft.') }; }
  var text = String(model === null || model === undefined ? '' : typeof model === 'object' ? (model.response || model.text || JSON.stringify(model)) : model).trim();
  var a = text.indexOf('{'), z = text.lastIndexOf('}'), parsed = null;
  if (a !== -1 && z > a) { try { parsed = JSON.parse(text.slice(a, z + 1)); } catch (e) { parsed = null; } }
  var subject = parsed && typeof parsed.subject === 'string' ? parsed.subject.trim() : '';
  var body = parsed && typeof parsed.body === 'string' ? parsed.body.trim() : '';
  if (!subject || body.length < 20) { return { ok: false, subject: '', body: '', to_hint: '', message: 'The model did not return a usable draft.' }; }
  return { ok: true, subject: subject.slice(0, 200), body: body.slice(0, 3000), to_hint: String(b.to_hint || '').slice(0, 200), message: '' };
}
