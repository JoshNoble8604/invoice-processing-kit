/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-REREAD-ONE.prepare.
 *
 * The transcript and page words of an invoice on file, from its Evidence
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: transcriptFromWords, evidenceFromWords
 * =================================================================== */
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

/** The same page words in the recogniser's shape, so boxes can be placed from them. */
function evidenceFromWords(words) {
  return {
    pages: ((words && words.pages) || []).map(function (p) {
      return { number: p.n || 1, blocks: [{ kind: 'text', lines: [{ words: (p.w || []).map(function (w) {
        return { text: String(w[0] || ''), confidence: typeof w[5] === 'number' ? w[5] : null,
          box: { left: Number(w[1]), top: Number(w[2]), width: Number(w[3]), height: Number(w[4]) } };
      }) }] }] };
    }),
  };
}
