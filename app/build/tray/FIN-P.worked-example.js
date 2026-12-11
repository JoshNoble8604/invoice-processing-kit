/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-P.worked-example.
 *
 * The earlier invoice shown to the model as a worked example, as prompt text
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: promptSafeName, lineFromCompact, WORKED_EXAMPLE_MAX_CHARS, workedExampleText, transcriptFromWords
 * =================================================================== */
/** A vendor name fit to sit in a prompt: one line, no template syntax, not too long. */
function promptSafeName(name) {
  return String(name || '').replace(/[\u0000-\u001f]+/g, ' ').replace(/\{\$/g, '{ $')
    .replace(/-{2,}/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80);
}

function lineFromCompact(c) {
  return Array.isArray(c) ? { description: c[0], quantity: c[1], unit_price: c[2], amount: c[3] } : (c || {});
}

var WORKED_EXAMPLE_MAX_CHARS = 6000;

/**
 * The worked example as prompt text: the earlier invoice's line table as printed (from the
 * tables kept in its Evidence, or its page words when only those were kept) and its lines as a
 * person corrected them. Capped at WORKED_EXAMPLE_MAX_CHARS. '' when there is nothing to show.
 */
function workedExampleText(example, evidence) {
  if (!example || !Array.isArray(example.lines) || !example.lines.length) { return ''; }
  var page = '';
  var tables = evidence && Array.isArray(evidence.tables) ? evidence.tables : [];
  if (tables.length) {
    page = tables.map(function (t) {
      return 'Table on page ' + (t.page || 1) + ':\n' + (t.rows || []).map(function (row) {
        return (row || []).map(function (c) { return String(c === null || c === undefined ? '' : c).replace(/\s+/g, ' ').trim(); }).join(' | ');
      }).join('\n');
    }).join('\n\n');
  } else if (evidence && Array.isArray(evidence.pages)) {
    page = transcriptFromWords(evidence).replace(/<\?\d+>/g, '').split('\n').slice(4).join('\n');
  }
  var name = String(promptSafeName(example.vendor)).replace(/[.\s]+$/, '');
  var lines = example.lines.slice(0, 40).map(function (c) {
    var l = lineFromCompact(c);
    return JSON.stringify({ description: l.description, quantity: l.quantity, unit_price: l.unit_price, amount: l.amount });
  }).join('\n');
  var head = 'WORKED EXAMPLE: AN EARLIER INVOICE FROM ' + name + ', WITH ITS LINE ITEMS AS A REVIEWER CORRECTED THEM.\n'
    + 'Use it only if this invoice is from ' + name + '. It shows how this vendor\'s layout maps to line items: which printed rows are '
    + 'billed lines and which are not, how a description that wraps onto a second row is joined, and which columns hold the quantity, '
    + 'unit price and amount. Its values belong to that earlier invoice: never copy a description or a figure from it.\n';
  var linesBlock = '--- EXAMPLE LINE ITEMS, AS CORRECTED ---\n' + lines + '\n--- END WORKED EXAMPLE ---\n';
  var room = WORKED_EXAMPLE_MAX_CHARS - head.length - linesBlock.length - 60;
  if (room < 200) { return ''; }
  page = page.trim();
  if (page.length > room) { page = page.slice(0, room) + '\n[cut]'; }
  return head + (page ? '--- EXAMPLE AS PRINTED ---\n' + page + '\n' : '') + linesBlock;
}

/**
 * The page words kept in Evidence ({ v: 1, pages: [{ n, w: [[text, left, top, width, height,
 * confidence]] }] }) as the transcript WF-I reads: one line per printed line (a word whose top
 * moves by more than half its height starts a new one), each word marked word<?nn> with its
 * confidence, as the recogniser's transcript marks it. Re-reading from these needs no
 * second OCR of the file.
 */
function transcriptFromWords(words) {
  var pages = (words && words.pages) || [];
  var out = ['DOCUMENT TRANSCRIPT',
    'OCR confidence (0-100) is marked inline after every word as word<?nn>. These markers are the ONLY evidence you have about legibility.',
    'The document has ' + pages.length + ' page' + (pages.length === 1 ? '' : 's') + ', marked below.', ''];
  pages.forEach(function (p) {
    out.push('===== PAGE ' + (p.n || 1) + ' =====');
    var line = [], lastTop = null, lastH = 0;
    (p.w || []).forEach(function (w) {
      var text = String(w[0] || ''), top = Number(w[2]) || 0, h = Number(w[4]) || 0, c = w[5];
      if (!text) { return; }
      if (lastTop !== null && Math.abs(top - lastTop) > Math.max(lastH, h) * 0.6) { out.push(line.join(' ')); line = []; }
      line.push(typeof c === 'number' ? text + '<?' + Math.round(c * 100) + '>' : text);
      lastTop = top; lastH = h;
    });
    if (line.length) { out.push(line.join(' ')); }
  });
  return out.join('\n') + '\n';
}
