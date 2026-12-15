/**
 * FIN-P script-2 "Contract into recogniser shape" - the step itself, hand-written. Pasted
 * BELOW the generated block (build/tray/FIN-P.text-layer.js), which supplies
 * correctFromTextLayer and textLayerFor.
 *
 * Inputs (script variables):
 *   resp   $.steps.call-workflow-1.response   DP-READ's evidence (engine contract)
 *   layer  $.steps.storage-20.value           the PDF helper's whole output; its
 *                                             raw_text_content is the PDF's own text.
 *                                             storage-18 sets it to {} and storage-19, on
 *                                             the helper's success path, to the output. A
 *                                             file the helper cannot read (it rejects PDFs
 *                                             saved with object streams) arrives as {} and
 *                                             the evidence is used as read. Referencing
 *                                             $.steps.pdf-helpers-1 directly failed this
 *                                             step whenever the helper had failed.
 *
 * FIRST, THE PDF'S OWN TEXT. Where the file carries an exact text layer, the recogniser's
 * words are confirmed or corrected from it (correctFromTextLayer, tested in lib/validation.js)
 * before anything below sees them, so the transcript, the read confidences and the stored
 * evidence all carry the corrected words.
 *
 * Adapts the engine contract back into the recogniser shape the transcript script grew up
 * on, so five hundred lines of hard-won geometry logic run byte-identical against a new
 * source of truth.
 *
 * WHY AN ADAPTER RATHER THAN A REWRITE. The transcript script's column detection, section
 * attribution and derotation each carry a numbered design note earned by a failure. A
 * rewrite to consume the contract directly re-litigates every one of them in a single
 * change; an adapter changes NOTHING about the logic, only where its input comes from, so
 * a regression can only live in the mapping below - which is thirty lines, not five
 * hundred. Fold the adapter into the transcript script only when there is a reason to
 * touch that script anyway.
 *
 * Fidelity notes, stated rather than hidden:
 * - The engine de-duplicates pages and normalises to 0..1 confidences; word confidences
 *   are scaled back to the 0..100 this consumer expects. A word the contract marks with a
 *   null confidence stays undefined here, which downstream treats as 100 - unchanged from
 *   how it treated Merlin's missing confidences.
 * - Contract table cells carry no confidence, so table tokens score as certain downstream.
 *   That was true of roughly nothing before (Merlin gave cell confidences), and is the one
 *   fidelity LOSS in this adapter; it is bounded to table cells and recorded here.
 * - An empty-but-boxed form value is a tick box, and the contract keeps it (1.3.0) exactly
 *   so the tick-box detection downstream keeps working.
 */
exports.step = function (input) {
  var layerOut = input.layer && typeof input.layer === 'object' ? input.layer : {};
  var fixed = correctFromTextLayer(input.resp || {}, layerOut.raw_text_content);
  var resp = fixed.evidence;

  var pages = (resp.pages || []).map(function (p) {
    var lines = [];
    (p.blocks || []).forEach(function (b) {
      if (b.kind === 'table') { return; }
      (b.lines || []).forEach(function (l) {
        var items = (l.words || []).map(function (w) {
          return {
            text: w.text,
            confidence: typeof w.confidence === 'number' ? w.confidence * 100 : undefined,
            bounding_box: w.box || undefined
          };
        });
        var sum = 0, n = 0;
        items.forEach(function (it) {
          if (typeof it.confidence === 'number') { sum += it.confidence; n++; }
        });
        lines.push({
          confidence: n ? sum / n : undefined,
          items: items
        });
      });
    });
    return { number: p.number, lines: lines };
  });

  var tables = [];
  (resp.pages || []).forEach(function (p) {
    (p.blocks || []).forEach(function (b) {
      if (b.kind !== 'table' || !b.table || !b.table.length) { return; }
      tables.push({
        pageNumber: p.number,
        bounding_box: b.box || undefined,
        rows: b.table.map(function (row) {
          return {
            cells: (row || []).map(function (c) {
              return { text: c.text, bounding_box: c.box || undefined };
            })
          };
        })
      });
    });
  });

  var formItems = (resp.formFields || []).map(function (f) {
    var vconf = f.value && typeof f.value.confidence === 'number' ? f.value.confidence
              : (f.key && typeof f.key.confidence === 'number' ? f.key.confidence : null);
    return {
      key: { text: f.key ? f.key.text : '' },
      value: f.value
        ? { text: f.value.text, bounding_box: f.value.box || undefined }
        : undefined,
      confidence: typeof vconf === 'number' ? vconf * 100 : undefined
    };
  });

  var signatures = (resp.handwritingRegions || []).filter(function (r) {
    return r && r.kind === 'signature';
  });

  // Several documents in one PDF: the AI reads only the first (firstDocumentOnly); evidence
  // below stays whole, so the check against what is on file finds them all and holds it to split.
  return firstDocumentOnly({
    // What the text layer did: used or not, how far it agreed, words confirmed/corrected.
    // First, so it is readable in the execution log before the long fields below.
    text_layer: fixed.report,
    // The layer itself, for WF-I's model and on-page check; '' unless the layer agreed (textLayerFor).
    layer_text: textLayerFor(layerOut.raw_text_content, fixed.report),
    pages: pages,
    tables: tables,
    form_items: formItems,
    signatures: signatures,
    // The contract extraction verbatim, so downstream can store the evidence the portal
    // overlay needs - every word with its box - without a second read.
    evidence: resp
  }, resp);
};
