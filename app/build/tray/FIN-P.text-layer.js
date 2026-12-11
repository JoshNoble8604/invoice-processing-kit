/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-P.text-layer.
 *
 * Correct the recogniser's words from the PDF's own text layer
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: LOOKALIKE, foldLookalikes, TEXT_LAYER_MIN_AGREEMENT, TEXT_LAYER_CONFIDENCE, correctFromTextLayer, TEXT_LAYER_MAX_CHARS, textLayerFor
 * =================================================================== */
var LOOKALIKE = { '0': 'o', '1': 'l', 'i': 'l', '|': 'l', '5': 's', '8': 'b', '2': 'z' };

/** A word with the characters a recogniser confuses folded together, for comparison only. */
function foldLookalikes(s) {
  return String(s || '').toLowerCase().split('').map(function (c) { return LOOKALIKE[c] || c; }).join('');
}

/** Share of the recogniser's words that must appear verbatim in the layer to trust it. */
var TEXT_LAYER_MIN_AGREEMENT = 0.6;

var TEXT_LAYER_CONFIDENCE = 0.99;

/**
 * Correct DP-READ's evidence (contract shape: pages → blocks → lines → words) from the PDF's
 * raw text. Returns { evidence, report }; the input is not modified.
 *
 *   - A word the layer contains verbatim is confirmed: confidence raised to 0.99, marked
 *     textLayer.
 *   - A word the layer does not contain, but which matches exactly ONE distinct layer word
 *     once look-alike characters are folded (I/l/1, O/0, S/5, B/8, Z/2, case), takes the
 *     layer's spelling. Two candidates is a guess, and a guess is left as read.
 *   - The layer is used at all only when most of the recogniser's words appear in it
 *     verbatim. A broken font map extracts as mojibake and agrees with nothing; a scan has
 *     no layer. Either way nothing changes.
 * Lines, table cells and form values are re-spelled word by word through the same map.
 */
function correctFromTextLayer(evidence, rawText) {
  var ev = JSON.parse(JSON.stringify(evidence || {}));
  var text = Array.isArray(rawText) ? rawText.join('\n') : String(rawText || '');
  var report = { used: false, agreement: 0, words: 0, confirmed: 0, corrected: 0 };
  var layer = text.split(/\s+/).filter(Boolean);
  if (!layer.length) { return { evidence: ev, report: report }; }

  var exact = {}, byFold = {};
  layer.forEach(function (t) {
    exact[t] = true;
    var f = foldLookalikes(t);
    byFold[f] = byFold[f] || {};
    byFold[f][t] = true;
  });

  var all = [];
  (ev.pages || []).forEach(function (p) {
    (p.blocks || []).forEach(function (b) {
      (b.lines || []).forEach(function (l) { (l.words || []).forEach(function (w) { if (w && w.text) { all.push(w); } }); });
    });
  });
  report.words = all.length;
  if (!all.length) { return { evidence: ev, report: report }; }
  var agree = all.filter(function (w) { return exact[w.text]; }).length;
  report.agreement = Math.round(agree / all.length * 1000) / 1000;
  if (report.agreement < TEXT_LAYER_MIN_AGREEMENT) { return { evidence: ev, report: report }; }
  report.used = true;

  // One spelling per token: verbatim, the single folded match, or null for "leave it".
  function spell(t) {
    if (exact[t]) { return t; }
    if (String(t).length < 3) { return null; }
    var c = Object.keys(byFold[foldLookalikes(t)] || {});
    return c.length === 1 ? c[0] : null;
  }

  all.forEach(function (w) {
    var s = spell(w.text);
    if (s === null) { return; }
    if (s !== w.text) { w.text = s; report.corrected++; } else { report.confirmed++; }
    w.confidence = Math.max(typeof w.confidence === 'number' ? w.confidence : 0, TEXT_LAYER_CONFIDENCE);
    w.textLayer = true;
  });
  function respell(str) {
    return String(str || '').split(/(\s+)/).map(function (t) { return /^\s*$/.test(t) ? t : (spell(t) || t); }).join('');
  }
  (ev.pages || []).forEach(function (p) {
    (p.blocks || []).forEach(function (b) {
      (b.lines || []).forEach(function (l) {
        if ((l.words || []).some(function (w) { return w && w.textLayer; })) {
          l.text = l.words.map(function (w) { return w.text; }).join(' ');
        }
      });
      (b.table || []).forEach(function (row) { (row || []).forEach(function (c) { if (c && c.text) { c.text = respell(c.text); } }); });
    });
  });
  (ev.formFields || []).forEach(function (f) {
    if (f && f.key && f.key.text) { f.key.text = respell(f.key.text); }
    if (f && f.value && f.value.text) { f.value.text = respell(f.value.text); }
  });
  return { evidence: ev, report: report };
}

/** Longest text layer passed on: a usage invoice's layer can run to many pages. */
var TEXT_LAYER_MAX_CHARS = 20000;

/**
 * The PDF's own text as FIN-P passes it on: only when the layer agreed with the recogniser
 * (correctFromTextLayer's report.used), and capped. '' otherwise, which every caller treats as
 * "no layer". A scan has no layer and a broken font map extracts as nonsense; neither is sent.
 */
function textLayerFor(rawText, report) {
  if (!report || !report.used) { return ''; }
  var text = Array.isArray(rawText) ? rawText.join('\n') : String(rawText || '');
  return text.trim().slice(0, TEXT_LAYER_MAX_CHARS);
}
