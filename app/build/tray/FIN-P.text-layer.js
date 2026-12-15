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
 * Included: DOC_NUMBER_RE, PAGE_OF_RE, documentsInPdf, firstDocumentOnly, applySeveralDocumentsFinding, LOOKALIKE, foldLookalikes, TEXT_LAYER_MIN_AGREEMENT, TEXT_LAYER_CONFIDENCE, correctFromTextLayer, TEXT_LAYER_MAX_CHARS, textLayerFor
 * =================================================================== */
/**
 * Apply what NetSuite holds to an invoice record ({ summary, validation, review_state }).
 * fields is fields_json (for the PO number and subtotal). Returns a new record; the snapshot
 * is kept as validation.netsuite, and the checks as validation.checks.po and .erp_vendor.
 */
/**
 * Several documents in one PDF (added 2026-12-15). Vendors and scanners often put a batch of
 * invoices in one file, and the pipeline reads one invoice per file. A page starts a new
 * document when its header names a document number ("Invoice no. X", "Credit note number Y",
 * "Receipt no. Z") other than the one before, or says "Page 1 of N" after other pages. A page
 * naming no number (a continuation) belongs to the document before it. Only the top half of a
 * page counts as its header: a number in the body ("Against invoice X", a remittance table)
 * never starts a document. The same number on every page is one long document.
 * Returns { pages, documents: [{ from, to, number }] }; documents has one entry for a single
 * document, and an empty list when there are no page words.
 */
var DOC_NUMBER_RE = /\b(?:invoice|inv|credit\s+note|credit|receipt|bill)\s*(?:no\.?|number|num\.?|#)\s*[:#]?\s*([A-Z0-9][A-Z0-9\-\/\.]{2,})/i;

var PAGE_OF_RE = /\bpage\s+(\d{1,3})\s*(?:of|\/)\s*(\d{1,3})\b/i;

function documentsInPdf(evidence) {
  var pages = (evidence && Array.isArray(evidence.pages)) ? evidence.pages : [];
  var docs = [];
  pages.forEach(function (p, i) {
    var n = Number(p && p.number) || i + 1;
    var words = [];
    (p && p.blocks || []).forEach(function (b) {
      (b && b.lines || []).forEach(function (l) {
        (l && l.words || []).forEach(function (w) {
          if (w && w.text && w.box && typeof w.box.top === 'number') { words.push(w); }
        });
      });
    });
    // Visual rows, left to right, as the page prints them: a word whose top is within half a
    // word's height of the row's joins it.
    words.sort(function (a, b) { return a.box.top - b.box.top || a.box.left - b.box.left; });
    var rows = [];
    words.forEach(function (w) {
      var r = rows.length ? rows[rows.length - 1] : null;
      var h = Math.max(Number(w.box.height) || 0, 0.004);
      if (r && Math.abs(w.box.top - r.top) <= Math.max(h, r.h) * 0.6) { r.words.push(w); }
      else { rows.push({ top: w.box.top, h: h, words: [w] }); }
    });
    var number = null, first = false;
    rows.forEach(function (r) {
      var text = r.words.sort(function (a, b) { return a.box.left - b.box.left; }).map(function (w) { return w.text; }).join(' ');
      if (!number && r.top < 0.5) {
        var m = DOC_NUMBER_RE.exec(text);
        if (m && /\d/.test(m[1])) { number = m[1].replace(/[.\-\/]+$/, '').toUpperCase(); }
      }
      var pg = PAGE_OF_RE.exec(text);
      if (pg && Number(pg[1]) === 1) { first = true; }
    });
    var cur = docs.length ? docs[docs.length - 1] : null;
    var starts = !cur || (number && cur.number && number !== cur.number) || (first && (!number || number !== cur.number));
    if (starts) { docs.push({ from: n, to: n, number: number || null }); }
    else { cur.to = n; if (!cur.number && number) { cur.number = number; } }
  });
  return { pages: pages.length, documents: docs };
}

/**
 * What FIN-P's AI read sees of a PDF holding several documents: only the first. Reading three
 * invoices as one ran the model out of output (a five-page batch, 2026-12-15) and sent the file
 * to Exceptions with nothing to split. The first document is read; the check against what is on
 * file (applySeveralDocumentsFinding) then holds it for a person to split, from the full words.
 * out is script-2's result ({ pages, tables, form_items, layer_text, ... }); returns a copy with
 * pages and tables of the first document only, no form fields (they carry no page) and no text
 * layer (it is the whole file's). One document, or none found: out unchanged.
 */
function firstDocumentOnly(out, evidence) {
  var docs = documentsInPdf(evidence).documents;
  if (docs.length < 2 || !out) { return out; }
  var first = docs[0];
  var keep = function (n) { n = Number(n); return n >= first.from && n <= first.to; };
  var r = {};
  Object.keys(out).forEach(function (k) { r[k] = out[k]; });
  r.pages = (out.pages || []).filter(function (p) { return keep(p.number); });
  r.tables = (out.tables || []).filter(function (t) { return keep(t.pageNumber); });
  r.form_items = [];
  r.layer_text = '';
  r.documents = docs;
  return r;
}

/**
 * Holds an invoice whose PDF holds several documents, with where each starts, so a reviewer can
 * split it in the review app and have each part read on its own. One document: unchanged.
 */
function applySeveralDocumentsFinding(record, evidence) {
  var found = documentsInPdf(evidence);
  if (found.documents.length < 2) { return record; }
  var r = JSON.parse(JSON.stringify(record || {}));
  r.validation = r.validation || {};
  var errors = r.validation.errors = r.validation.errors || [];
  var parts = found.documents.map(function (d) {
    return (d.from === d.to ? 'page ' + d.from : 'pages ' + d.from + '-' + d.to) + (d.number ? ' (' + d.number + ')' : '');
  });
  errors.push({ field: 'invoice_number', code: 'SEVERAL_DOCUMENTS',
    message: 'This PDF holds ' + found.documents.length + ' documents: ' + parts.join(', ') + ' — split it so each is read on its own',
    value: String(found.documents.length) });
  r.validation.split = found.documents.map(function (d) { return { from: d.from, to: d.to, number: d.number }; });
  // Held first, whatever else holds it: until it is split, nothing else on it can be trusted.
  r.summary = r.summary || {};
  r.summary.several_documents = found.documents.length;
  r.review_state = 'pending';
  r.summary.route = 'needs_review';
  r.validation.review_reason = errors[errors.length - 1].message;
  return r;
}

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
