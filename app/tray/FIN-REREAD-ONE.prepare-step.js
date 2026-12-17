/* ===================================================================
 * FIN-REREAD-ONE script-1 "Transcript from the page words" - hand-written. Paste BELOW the
 * generated block in build/tray/FIN-REREAD-ONE.prepare.js.
 *
 * Inputs (script variables):
 *   words_text  $.steps.file-helpers-1          Evidence/<drive_item_id>.json: the download step whole
 *               (its result is the text), so a failed download still resolves; script-5 the same
 *               with file-helpers-2, the second try after a SharePoint hiccup.
 *
 * The invoice is read again from the words kept when it was first read, so the file is not
 * sent to OCR a second time. No words, or words that cannot be read: skipped, and the row is
 * left as it is.
 * =================================================================== */
exports.step = function (input) {
  var words = null;
  var raw = input.words_text;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) { raw = raw.result !== undefined ? raw.result : raw; }
  if (raw && typeof raw === 'object') { words = raw; } else { try { words = JSON.parse(String(raw || '')); } catch (e) { words = null; } }
  var pages = words && Array.isArray(words.pages) ? words.pages : [];
  var count = pages.reduce(function (n, p) { return n + ((p && p.w) || []).length; }, 0);
  if (!count) { return { ok: false, skipped: 'no page words on file', ocr_text: '', evidence: null, words: 0 }; }
  return { ok: true, ocr_text: transcriptFromWords(words), evidence: evidenceFromWords(words), words: count, pages: pages.length };
};
