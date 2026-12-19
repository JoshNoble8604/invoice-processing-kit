/**
 * The deterministic checks the pipeline routes on, as plain functions.
 *
 * WHY THESE LIVE HERE. Every rule in this file runs inside a Tray script step, where it
 * cannot be unit tested: the only way to exercise it is to push a document through the
 * whole pipeline and read what came out the other end. That is how every defect in this
 * build was found, and it is a bad way to find them — a full sweep takes minutes, only
 * covers the fourteen documents that happen to be in the demo set, and tells you a value
 * is wrong without telling you which rule got it wrong.
 *
 * So the rules are written once, here, with tests. The Tray scripts inline the same
 * implementations, and that inlining used to be done by hand — which is a duplication, and
 * it drifted twice. WF-B's re-read pass kept a 0.75 confidence floor for several rounds
 * after the first pass moved to 0.85, so a document that took the re-read path was judged
 * against a different bar, silently, and only on the documents that most needed the
 * stricter test. `classifyVariance` then had to be changed in two places on the same
 * afternoon. Both were found by accident.
 *
 * THE TRANSCRIPTION STEP IS GONE. `tools/gen-tray-prelude.mjs` slices these declarations
 * out of this file verbatim — no transpilation, because the Tray script runtime turns out
 * to accept everything modern — and emits the block to paste into each step, resolving
 * dependencies so a bundle cannot be short a helper. `npm run build` fails if the emitted
 * blocks are stale, and tests/tray-prelude.test.ts runs these same assertions against the
 * generated text in a sandbox with no Node globals, so the pasted code is provably the
 * tested code.
 *
 * What that does NOT establish is that the steps deployed right now match. Those were
 * transcribed by hand before the generator existed, and the Tray Build API needs a
 * workspace token this machine does not hold, so they cannot be fetched and diffed from
 * here. They are verified behaviourally instead — by the corpus run and the routing it
 * produces — and the honest summary is that the hole is closed going forward, not backward.
 *
 * Everything in this file is pure: same input, same output, no clock, no network. It has to
 * be: the Tray sandbox exposes no `process`, no `require` and no filesystem.
 */

/* ---- NPI ---------------------------------------------------------------- */

/** The check digit an NPI should end with: Luhn over '80840' + the 9-digit base. */
function npiCheckDigit(nine) {
  const p = '80840' + String(nine).slice(0, 9);
  let total = 0, dbl = true;
  for (let i = p.length - 1; i >= 0; i--) {
    let n = parseInt(p.charAt(i), 10);
    if (dbl) { n *= 2; if (n > 9) { n -= 9; } }
    total += n;
    dbl = !dbl;
  }
  return String((10 - (total % 10)) % 10);
}

/** True when a 10-digit NPI passes its own check digit. */
function npiValid(npi) {
  const s = String(npi || '');
  if (!/^\d{10}$/.test(s)) { return false; }
  return npiCheckDigit(s.slice(0, 9)) === s.charAt(9);
}

/* ---- Shapes -------------------------------------------------------------
 * The failure mode confidence cannot see: a value read perfectly that is still not a
 * value of that kind. A truncated ZIP scores exactly as well as a correct one.
 * Street address is deliberately absent — there is no shape an address must have, and a
 * rule invented for one would reject real ones. */

/* ---- OCR confidence ----------------------------------------------------
 * WF-A marks every word it read below 85% inline as word<?nn>. An unmarked word is
 * therefore known to be at least 0.85 and no better — a floor, not a measurement. */

const UNMARKED = 0.85;

/** Split an annotated transcript into (word, confidence) pairs in reading order. */
function tokenise(transcript) {
  const out = [];
  String(transcript || '').split(/\s+/).forEach((tok) => {
    if (!tok) { return; }
    const m = tok.match(/^(.*?)<\?(\d{1,3})>$/);
    const word = m ? m[1] : tok;
    const conf = m ? parseInt(m[2], 10) / 100 : UNMARKED;
    const norm = normaliseWord(word);
    if (norm) { out.push({ w: norm, c: conf }); }
  });
  return out;
}

function normaliseWord(w) { return String(w).toLowerCase().replace(/[^a-z0-9]/g, ''); }

/**
 * How well a value was read: locate its words as a run in the transcript and return the
 * WEAKEST word in that run, because one bad word is enough to change the value.
 *
 * Charitable about placement, strict within the value. Where the same text appears more
 * than once — both blocks of a form are in the same city, so 'Columbus' appears twice —
 * the run with the highest minimum wins, because we do not know which occurrence the
 * model read and a field should not be punished for a coincidence elsewhere.
 *
 * Returns null when the value cannot be located, which is reported rather than guessed:
 * a value the model normalised or assembled from a table has no token to vouch for it.
 */
function ocrConfidence(tokens, value) {
  const want = String(value == null ? '' : value).split(/\s+/)
    .map(normaliseWord).filter(Boolean);
  if (!want.length) { return null; }

  const positions = {};
  tokens.forEach((tk, i) => {
    if (!positions[tk.w]) { positions[tk.w] = []; }
    positions[tk.w].push(i);
  });

  let best = null;
  (positions[want[0]] || []).forEach((at) => {
    let ok = true, lo = 1;
    for (let k = 0; k < want.length; k++) {
      const tk = tokens[at + k];
      if (!tk || tk.w !== want[k]) { ok = false; break; }
      if (tk.c < lo) { lo = tk.c; }
    }
    if (ok && (best === null || lo > best)) { best = lo; }
  });
  if (best !== null) { return best; }

  // No contiguous run: the value may have been reassembled across a line break or out of
  // a table cell. Score each word at its best occurrence and take the weakest of those.
  let lowest = 1, found = 0;
  want.forEach((w) => {
    const occ = positions[w];
    if (!occ || !occ.length) { return; }
    let hi = 0;
    occ.forEach((i) => { if (tokens[i].c > hi) { hi = tokens[i].c; } });
    found++;
    if (hi < lowest) { lowest = hi; }
  });
  // Half the words missing means we are not looking at the same text.
  return found && found >= Math.ceil(want.length / 2) ? lowest : null;
}

/* ---- Scoring a value against the block it should have come from ---------
 * Two weaknesses of ocrConfidence above, and this is the fix for both.
 *
 * FIRST, IT SEARCHES THE WHOLE PAGE. A five-digit ZIP appearing anywhere vouches for a ZIP
 * field, including the other block's — which is exactly how the landscape variant filed the
 * prescriber's 43221 as the patient's and auto-approved. Given the tokens grouped by the
 * section they were printed under, a patient field can be scored against the patient block
 * and a value that exists only in the prescriber block can be named as what it is.
 *
 * The blocks come from WF-A, which labels each column by the section heading found inside
 * it rather than by which side of the page it is on. That distinction is what makes this
 * survive a page fed in upside down: the heading is a fact about the document, the side is
 * a fact about the scan.
 *
 * SECOND, CONFIDENCE WAS EFFECTIVELY BINARY. The transcript marks a word only when the OCR
 * read it below 85%, so an unmarked word scored exactly 0.85 and every mean was a mean of a
 * two-valued distribution. The connector reports a confidence for EVERY word; WF-A was
 * throwing away the ones above the threshold because the transcript only needed the doubtful
 * ones. The blocks carry the real number, so a field read at 0.97 is now distinguishable
 * from one read at 0.86.
 *
 * `shared` holds full-width lines, single-column pages and table cells: text that belongs to
 * the document rather than to one side of it. Both sides may legitimately match there.
 */

/* ---- Confidence floor -------------------------------------------------- */

const DEFAULT_FLOOR = 0.85;

/**
 * The floor comes from the environment table so the Settings page means something.
 * An unreadable or nonsensical value falls back to the default rather than to zero,
 * because a floor of zero silently approves everything.
 */
function readFloor(envRows) {
  let floor = DEFAULT_FLOOR, source = 'default';
  (envRows || []).forEach((row) => {
    const p = (row && row.properties) || {};
    const key = p['Column 1'];
    if (key !== 'review_confidence_floor') { return; }
    const parsed = parseFloat(p['Column 2']);
    if (!isNaN(parsed) && parsed > 0 && parsed <= 1) { floor = parsed; source = 'environment table'; }
  });
  return { floor, source };
}

/* ---- More than one document in one file --------------------------------
 * The dangerous case, because it does not look like a failure: the first document reads
 * perfectly and the rest are silently dropped. Counted DISTINCT, because a two-page form
 * repeats its own header and footer. */

/** Whether a ten-digit number on this document could be an NPI. On a vendor invoice it is an
 *  account, a reference or a phone number, and one in ten of those passes the NPI check
 *  digit by chance — two on one bill would read as "two prescribers" and drop it as several
 *  documents. Only invoices are excluded: prior auths, clinical notes and unclassified pages
 *  can genuinely carry NPIs, and their page splitting is relied on as it is. */
function npiBearing(docType) {
  return docType !== 'invoice';
}

function detectMultipleDocuments(transcript, docType) {
  const plain = String(transcript || '').replace(/<\?\d{1,3}>/g, '');

  const npis = [];
  if (npiBearing(docType)) {
    (plain.match(/\d{10}/g) || []).forEach((n) => {
      if (npiValid(n) && npis.indexOf(n) === -1) { npis.push(n); }
    });
  }

  const codes = [];
  (plain.toUpperCase().match(/A-(?:VYN|ZUR)-US-\d{4,6}-\d/g) || []).forEach((c) => {
    if (codes.indexOf(c) === -1) { codes.push(c); }
  });

  const reasons = [];
  if (npis.length > 1) { reasons.push(`${npis.length} different prescriber NPIs (${npis.join(', ')})`); }
  if (codes.length > 1) { reasons.push(`${codes.length} different form version codes (${codes.join(', ')})`); }

  return { multiple: reasons.length > 0, reasons, npis, codes };
}

/* ---- Single-column forms with numbered sections -------------------------
 * Requiring a two-column split treats one layout as if it were the only layout.
 *
 * The Vyntara form prints the patient on the left and the prescriber on the right, so
 * resolving the columns is what makes attribution possible and failing to resolve them is a
 * real problem. The Zurixia form does not: it runs one column down the page with numbered
 * section headings — SECTION 1 PATIENT DEMOGRAPHICS, then SECTION 3 PRESCRIBER — so
 * attribution is by reading order and there is no split to find.
 *
 * The column detector correctly refused to split it, reporting 'unbalanced columns 12/34'.
 * Downstream then read that refusal as unresolved geometry and sent every Zurixia form to a
 * human however cleanly it read — three clean ones in the roster, held for a problem the
 * document does not have. The rate that produced was not a measurement of quality, it was a
 * measurement of one layout not matching the other layout's assumptions.
 *
 * So a form whose sections appear in order, one after another, is as attributable as one
 * with two columns. The headings have to be in the right order: patient before prescriber,
 * as the form prints them. Finding them the other way round is not a single-column form, it
 * is a page read upside down, and that genuinely is unresolved.
 */

/* ---- Attestation -------------------------------------------------------
 * A prescriber signature is a hard requirement and was not being checked at all.
 *
 * It is not in the `required` list, and deliberately so: that list scopes the block-bleed
 * check to fields printed inside the two columns, and the signature sits in the attestation
 * block at the foot of the form. But absent from that list meant absent from every check,
 * and an enrolment form with an unsigned attestation went through as clean — auto-approved,
 * no findings, on a page where every word read perfectly.
 *
 * An unsigned form is not a bad scan, it is an incomplete document: the prescriber has not
 * attested that the drug is medically necessary, so there is nothing to act on and a
 * benefits investigation cannot start. A busy office genuinely sends these, which is why it
 * was in the adversarial set — and why it auto-approving was the most useful thing that set
 * found.
 */

/* ---- The same document twice in one file --------------------------------
 * detectMultipleDocuments keys on DISTINCT prescriber NPIs and form codes, which catches
 * two different enrolments in one fax and cannot catch two copies of the SAME one. A
 * practice putting one form through the machine twice presents one NPI and one code, and
 * reads as a single document — so the second copy is processed as though it were page two
 * of the first, which is how a patient gets enrolled once from a fax that asked twice, or
 * worse, how fields from two impressions of the same page get mixed.
 *
 * Two copies of a page are near-identical text; page two of a genuine form is not. On the
 * reference set: a second impression of the same form scores 0.92 against the first, the
 * real second page of a two-page form scores 0.08, and a different patient's form scores
 * 0.29. The threshold sits in a wide gap rather than being tuned to a boundary.
 *
 * Compared as a set of words rather than a sequence, because OCR reorders and misreads a
 * few tokens between two impressions of the same paper and an exact match would miss it. */

/* ---- Page orientation --------------------------------------------------
 * Merlin corrects reading ORDER but leaves box COORDINATES in the scanned space. That
 * asymmetry is what makes this solvable: the order is ground truth for how the document
 * runs, so the boxes can be checked against it. On an upright page successive lines have
 * increasing `top`; upside down, decreasing; sideways, `top` barely moves and `left` does
 * the marching instead. */

/* ---- EOB reconciliation ------------------------------------------------
 * For money, arithmetic is a stronger check than confidence: a misread digit breaks the
 * identity. Confidence is used to attribute an imbalance, not to gate approval. */

const MONEY_TOLERANCE = 0.02;

/**
 * Whose error is it? Only meaningful for a line that does not balance.
 *   read cleanly -> the payer's arithmetic, and a finding worth escalating
 *   read poorly  -> possibly ours, and nobody should be told the payer underpaid
 *
 * BOTH DIRECTIONS ARE THE PAYER'S ERROR. An overpayment used to classify as its own
 * thing, which meant it was counted as neither a payer discrepancy nor a suspected
 * misread and reached the portal as a line that visibly failed to reconcile and belonged
 * to nobody. The sign does not change whose arithmetic it is; it changes what happens
 * next, because an overpayment gets recovered later against an unrelated remittance. So
 * the class is one and the direction is carried alongside it.
 */
function classifyVariance(variance, readConfidence, floor) {
  if (readConfidence === null || readConfidence === undefined || readConfidence < floor) {
    return { finding: 'SUSPECTED_MISREAD', direction: null };
  }
  return {
    finding: 'PAYER_DISCREPANCY',
    direction: variance < 0 ? 'underpaid' : 'overpaid',
  };
}

/** Adjustment sign is a printing convention, so it is compared on magnitude. */
const SIGN_AGNOSTIC_TOTALS = { adjustment: true };

function totalsDiffer(field, summed, printed) {
  if (printed === null || printed === undefined) { return null; }
  const diff = SIGN_AGNOSTIC_TOTALS[field]
    ? Math.round((Math.abs(summed) - Math.abs(printed)) * 100) / 100
    : Math.round((summed - printed) * 100) / 100;
  return Math.abs(diff) > MONEY_TOLERANCE
    ? { field, summed, printed, difference: diff,
        comparedOn: SIGN_AGNOSTIC_TOTALS[field] ? 'magnitude' : 'signed value' }
    : null;
}

/**
 * Where one document ends and the next begins, inside a single file.
 *
 * The pipeline has always been able to NOTICE that a file holds more than one document —
 * two distinct prescriber NPIs, two form version codes, a page repeated. What it did with
 * that was refuse the file and tell somebody to split the fax and resend. That is the right
 * answer to a fax somebody sent twice by accident, and the wrong answer to the actual
 * business: the discovery notes describe a 20-25K backlog of scanned material and ask twice
 * about attachments holding many documents, so at volume the refusal path IS the workload.
 *
 * Attribution is per page, and identity is whatever the page declares about WHOSE document
 * it is: a prescriber NPI that passes its own check digit, or a printed form version code. A
 * page that declares nothing is a continuation of the page before it — which is what the
 * second page of a two-page Zurixia enrolment looks like, and why "count the NPIs" alone
 * would cut that form in half.
 *
 * A NEW DOCUMENT STARTS ONLY ON A CONFLICT, never on the mere arrival of an identity. The
 * first page of a form carries the NPI; the second may repeat it; a third carrying a
 * DIFFERENT one is a new document. Splitting on "this page has an NPI" would split every
 * form whose header repeats, which is most of them.
 *
 * Returns one group when there is nothing to split, so the caller can treat the single- and
 * multi-document cases identically rather than branching on a count.
 */
function pageGroups(pageTexts, docType) {
  var pages = pageTexts || [];
  if (pages.length <= 1) { return pages.length ? [[1]] : []; }

  // What this page declares about WHICH document it belongs to. Three kinds, because no one
  // of them appears on every kind of document:
  //
  //   a prescriber NPI        - enrolment forms
  //   a printed version code  - enrolment forms
  //   a payment reference     - remittances
  //
  // THE PAYMENT REFERENCE IS THE FIX FOR A BUG THIS FUNCTION SHIPPED WITH. The first version
  // knew only about NPIs and version codes, which is enrolment-shaped. A stack of remittances
  // from one payer carries the SAME billing NPI on every page and no version codes at all, so
  // it found one identity, no conflict, one group - and would have merged a dozen separate
  // payments into a single document without erroring. Nothing in the demo corpus exposed it,
  // because the corpus has no stack of EOBs.
  //
  // AND THE OBVIOUS KEY IS THE WRONG ONE. The instinct is to split on the claim number, and
  // it is wrong: a consolidated remittance pays several claims under one cheque, on purpose -
  // Payer-F in this set is exactly that, two patients and two claims in one advice with one
  // grand total. Splitting on the claim would cut it in half. One remittance is one PAYMENT,
  // so the cheque or EFT reference is what identifies the document and the claim number does
  // not.
  //
  // The reference is read from its printed label rather than by pattern-matching loose
  // alphanumerics, because a bare regex for "something that looks like a reference" matches
  // dates, member ids and phone numbers, and a false identity SPLITS a document - which is
  // the failure that hides, since each half looks complete.
  var PAYMENT_LABEL =
    /(?:check|cheque)\s*(?:\/|or)?\s*(?:eft)?\s*(?:number|no\.?|#)?\s*[:#]?\s*((?:eft|chk|ach)?\s*[a-z0-9][a-z0-9-]{3,})/i;

  function identityOf(text) {
    var plain = String(text || '').replace(/<\?\d{1,3}>/g, '');
    var npis = {}, codes = {}, payments = {};
    if (npiBearing(docType)) {
      (plain.match(/\d{10}/g) || []).forEach(function (n) {
        if (npiValid(n)) { npis[n] = true; }
      });
    }
    (plain.toUpperCase().match(/A-(?:VYN|ZUR)-US-\d{4,6}-\d/g) || []).forEach(function (c) {
      codes[c] = true;
    });
    var pay = PAYMENT_LABEL.exec(plain);
    if (pay) {
      payments[pay[1].toUpperCase().replace(/\s+/g, ' ').trim()] = true;
    }
    return {
      npis: Object.keys(npis),
      codes: Object.keys(codes),
      payments: Object.keys(payments)
    };
  }

  // Does this page contradict what the group has already established about itself?
  function conflicts(group, id) {
    if (!id.npis.length && !id.codes.length && !id.payments.length) { return false; }
    var clash = false;
    function disjoint(seen, found) {
      return seen.length && found.length && found.every(function (v) {
        return seen.indexOf(v) === -1;
      });
    }
    if (disjoint(group.npis, id.npis)) { clash = true; }
    if (disjoint(group.codes, id.codes)) { clash = true; }
    if (disjoint(group.payments, id.payments)) { clash = true; }
    return clash;
  }

  var groups = [], current = null, state = null;
  pages.forEach(function (text, i) {
    var pageNo = i + 1;
    var id = identityOf(text);
    if (!current || conflicts(state, id)) {
      current = [];
      state = { npis: [], codes: [], payments: [] };
      groups.push(current);
    }
    current.push(pageNo);
    ['npis', 'codes', 'payments'].forEach(function (kind) {
      id[kind].forEach(function (v) {
        if (state[kind].indexOf(v) === -1) { state[kind].push(v); }
      });
    });
  });
  return groups;
}

/* ---- Tick-box fields --------------------------------------------------------
 * Sex, phone type, the consent questions and the preferred channel are answered by a tick,
 * and the engine reports the BOX — its position, empty text — never whether it is ticked.
 * So when the extractor fills one, it has guessed from the printed option labels, and the
 * confidence the block scorer then gives it is the confidence of reading the word "Female"
 * printed beside the box: about 1.0, whichever box was ticked. On the demo set that sent
 * two documents to Salesforce with the wrong sex and phone type.
 *
 * The rule: a filled tick-box field is never confident on the strength of its label. Its
 * confidence is capped below the floor unless something actually looked at the tick
 * (`tickVerified`) — which the portal's pre-read does, by reading the box itself. */

/* ---- Diagnosis codes --------------------------------------------------------
 * ICD-10 is a letter, a digit, a letter-or-digit, then an optional dot and up to four
 * more. The recogniser confuses 1 with I and 0 with O, and drops the dot. Past the first
 * character, ICD-10-CM does not use the letters I or O — they were left out precisely
 * because they are confusable — so mapping them to 1 and 0 there is not a guess. The first
 * character is left alone: O is a real chapter. Returns null when the value cannot be made
 * into a well-formed code, so the caller can flag it rather than pass it on. */

/* ---- What the fields imply about each other ---------------------------------
 * Checks a single field's confidence cannot make. Each was a confident wrong value on the
 * demo set:
 *  - A state licence number carries its state ("IL-036.118293"). One read as "AL-…" at 95%
 *    for an Illinois prescriber is a misread, however sure the engine was.
 *  - A signature date on a form with no signature is a date from somewhere else — on the
 *    unsigned form it was the hyperthyroidism diagnosis date, read at 100%.
 * Returns the fields that are suspect and why; the caller drops each below the floor. */

/* ---- Per-field floors ---------------------------------------------------------
 * The floor is one number for every field, and the accuracy record says it should not be:
 * a field reviewers keep correcting while the engine was sure of it needs a person more
 * often. The portal sends per-field floors with the extraction hints; a field's floor is
 * the higher of the two, so a hint can only ever send MORE to a person, never less. */

/* ---- Dates by their printed label ------------------------------------------------
 * The VYNTARA form has four dates and the extractor confuses them: it put the signature
 * date into the TED diagnosis date on seven forms of sixteen, read confidently, and six of
 * those auto-approved. Prompt rules ("never use the same date twice") did not hold.
 *
 * The engine already knows which date is which. Its form pairs bind each printed label to
 * the value beside it by position — "Date of initial Thyroid Eye Disease (TED) diagnosis"
 * → "03/14/2026", "Date*" → "08/18/2026" — and on the demo set those pairs are right for
 * all four. So for a field with a known label, an unambiguous date-shaped pair wins over
 * the extractor. Ambiguous (the label appears twice) or not a date: the pair is ignored and
 * the extractor's value stands. */

/* ---- Vendor invoices ---------------------------------------------------------
 * The same stance as the EOB: for money, arithmetic beats confidence. An invoice has more
 * identities than a remittance line, and every one a misread digit would break —
 *
 *   lines        qty × unit price = line amount
 *   subtotal     Σ line amounts = subtotal
 *   total        subtotal − discount + tax + shipping = total
 *   balance      total − amount paid = balance due
 *   tax          subtotal × printed rate = tax
 *
 * — and three checksums that do not depend on the page at all: UK VAT numbers, IBANs and
 * the due date the printed terms imply. The sample set is real AP traffic: US and UK
 * vendors, USD and GBP, invoices beside receipts, "paid" copies and past-due notices for
 * the same number. Each rule says what it catches in that set. */

/** '$2,447.91', '£1,200.00', '(150.00)', '-1,889.57', 1200 -> number, or null. */
function parseMoney(v) {
  if (typeof v === 'number') { return isFinite(v) ? v : null; }
  var s = String(v === null || v === undefined ? '' : v).trim();
  if (!s) { return null; }
  var neg = /^\(.*\)$/.test(s) || /^-/.test(s) || /-$/.test(s) || /\bCR$/i.test(s);
  var digits = s.replace(/[^0-9.]/g, '');
  if (!/^\d*\.?\d+$/.test(digits)) { return null; }
  var n = parseFloat(digits);
  return neg ? -n : n;
}

var CURRENCY_SYMBOLS = { '$': 'USD', '£': 'GBP', '€': 'EUR', '¥': 'JPY', 'C$': 'CAD', 'A$': 'AUD' };

/** A bare '$' in these countries is their own dollar, not the US one. */
var DOLLAR_COUNTRIES = { CA: 'CAD', AU: 'AUD', NZ: 'NZD', SG: 'SGD', HK: 'HKD' };

/**
 * 'USD', 'usd', '$', '£', 'GBP (£)' -> ISO code, or null. A bare '$' is USD unless the
 * vendor is in a country with its own dollar: Lakeside Promotions (Ontario, charging HST) prints '$'
 * and bills in CAD, and was filed as USD.
 */
function currencyCode(v, vendorCountry) {
  var s = String(v || '').trim();
  if (!s) { return null; }
  var iso = /\b([A-Z]{3})\b/.exec(s.toUpperCase());
  if (iso) { return iso[1]; }
  var keys = Object.keys(CURRENCY_SYMBOLS).sort(function (a, b) { return b.length - a.length; });
  for (var i = 0; i < keys.length; i++) {
    if (s.indexOf(keys[i]) !== -1) {
      var code = CURRENCY_SYMBOLS[keys[i]];
      var local = DOLLAR_COUNTRIES[String(vendorCountry || '').trim().toUpperCase()];
      return keys[i] === '$' && local ? local : code;
    }
  }
  return null;
}

function round2(n) { return Math.round(n * 100) / 100; }

/**
 * One line's own arithmetic. Only checked when all three are printed: a subscription line
 * ("Acme: Professional Subscription, QTY 4, $2,447.91") has a quantity and an amount and
 * no unit price, and inventing one to check against would flag every prorated seat.
 * Tolerance scales with quantity, because a unit price printed to the cent and multiplied
 * by 20 days can be 10¢ out without anyone having made a mistake.
 */
function invoiceLineBalances(line) {
  var q = parseMoney(line && line.quantity);
  var p = parseMoney(line && line.unit_price);
  var a = parseMoney(line && line.amount);
  if (q === null || p === null || a === null) { return null; }
  var expected = round2(q * p);
  var variance = round2(a - expected);
  var tolerance = Math.max(MONEY_TOLERANCE, Math.abs(q) * 0.005);
  return { expected: expected, variance: variance, balances: Math.abs(variance) <= tolerance };
}

/**
 * Every printed total the document's own figures disagree with. Each comparison is made
 * only when both sides exist — a missing subtotal is not an error, a subtotal that the
 * lines do not add up to is.
 *
 * DISCOUNTS ARE PRINTED BOTH WAYS. Adventure Lodging prints "-$1,889.57" as a line; others print a
 * positive "Discount" beside the subtotal. A negative line is summed as it stands, and a
 * separate discount is subtracted by magnitude, so either convention reconciles.
 *
 * With no subtotal, the lines stand in for it — otherwise an invoice whose only figures are
 * lines, VAT and a total would never have its total checked at all.
 *
 * SOME FINDINGS ARE SOFT (`soft: true`): the page itself does not itemise everything, so the
 * lines cannot be expected to add up and the extraction is not shown wrong. Three shapes on
 * the real set, all held as "does not add up" though every figure was read correctly:
 *   - a line with no amount printed (Wingtip Films lists crew under a section total);
 *   - no subtotal, so the lines are the only base (Fabrikam prints proration lines and a total,
 *     with the plan's own charge only in the header);
 *   - lines whose amount column includes tax (Adatum and Woodgrove Furnishings print Subtotal / Tax / Total
 *     per line): they sum to the total, not the subtotal.
 * validateInvoice turns a soft finding into a warning when the total itself was read cleanly.
 */
function invoiceTotalsFindings(inv) {
  var out = [];
  var lines = (inv && inv.line_items) || [];
  var amounts = lines.map(function (l) { return parseMoney(l && l.amount); })
    .filter(function (n) { return n !== null; });
  var summed = amounts.length ? round2(amounts.reduce(function (a, b) { return a + b; }, 0)) : null;
  var unpriced = amounts.length < lines.length;

  var subtotal = parseMoney(inv && inv.subtotal);
  var discount = parseMoney(inv && inv.discount);
  var tax = parseMoney(inv && inv.tax_amount);
  var shipping = parseMoney(inv && inv.shipping);
  var total = parseMoney(inv && inv.total);
  var paid = parseMoney(inv && inv.amount_paid);
  var balance = parseMoney(inv && inv.balance_due);

  if (summed !== null && subtotal !== null) {
    // Adventure Lodging prints the price before its discount as the subtotal and the discount as a
    // negative line; the positive lines are what the subtotal sums.
    var gross = round2(amounts.filter(function (n) { return n > 0; }).reduce(function (a, b) { return a + b; }, 0));
    var d1 = totalsDiffer('subtotal', summed, subtotal);
    if (d1 && !totalsDiffer('subtotal', gross, subtotal)) { d1 = null; }
    if (d1 && total !== null && tax && !totalsDiffer('total', summed, total)) {
      d1.soft = true; d1.why = 'tax_inclusive_lines';
    } else if (d1 && unpriced) {
      d1.soft = true; d1.why = 'unpriced_lines';
    }
    if (d1) { out.push(d1); }
  }
  var base = subtotal !== null ? subtotal : summed;
  if (base !== null && total !== null) {
    var expectTotal = round2(base - Math.abs(discount || 0) + (tax || 0) + (shipping || 0));
    // A negative discount line already in the sum must not be taken off twice.
    if (subtotal === null && discount !== null && amounts.some(function (n) { return n < 0; })) {
      expectTotal = round2(base + (tax || 0) + (shipping || 0));
    }
    var d2 = totalsDiffer('total', expectTotal, total);
    // Woodgrove Furnishings prints "Adjustment ($14.40)" in a line's own column and "Adjustments ($14.40)"
    // beside the subtotal; read as a negative line with no discount, the subtotal excludes
    // it and nothing took it off. With no discount read, the negative lines are the discount.
    var negatives = round2(amounts.filter(function (n) { return n < 0; }).reduce(function (a, b) { return a + b; }, 0));
    if (d2 && subtotal !== null && discount === null && negatives < 0
        && !totalsDiffer('total', round2(subtotal + negatives + (tax || 0) + (shipping || 0)), total)) { d2 = null; }
    // Tax-inclusive lines with no subtotal: the lines are the total already.
    if (d2 && subtotal === null && tax && !totalsDiffer('total', summed, total)) { d2 = null; }
    if (d2 && subtotal === null) { d2.soft = true; d2.why = unpriced ? 'unpriced_lines' : 'lines_only'; }
    if (d2) { out.push(d2); }
  }
  if (total !== null && balance !== null) {
    var d3 = totalsDiffer('balance_due', round2(total - (paid || 0)), balance);
    if (d3) { out.push(d3); }
  }
  return out;
}

/**
 * Tax against its printed rate. UK VAT is charged on the subtotal and rounded once, so the
 * tolerance is a cent either side of that one rounding: Coho Consulting's £21,666.67 × 20% is
 * £4,333.334, printed £4,333.33.
 */
function taxRateFinding(subtotal, taxAmount, ratePercent, shipping, discount) {
  var s = parseMoney(subtotal), t = parseMoney(taxAmount), r = parseMoney(ratePercent);
  if (s === null || t === null || r === null) { return null; }
  // Tax is charged on the subtotal, or on what is actually sold: after the discount and
  // with shipping. Lakeside Promotions (Ontario, 13% HST) taxes its shipping; either base is a
  // legitimate invoice, so a mismatch is only reported when neither fits.
  var sh = parseMoney(shipping) || 0, di = Math.abs(parseMoney(discount) || 0);
  var bases = [s, round2(s - di + sh), round2(s + sh), round2(s - di)];
  var fits = bases.some(function (b) { return Math.abs(round2(t - round2(b * r / 100))) <= MONEY_TOLERANCE; });
  if (fits) { return null; }
  var expected = round2(s * r / 100);
  return { field: 'tax_amount', expected: expected, printed: t, rate: r, difference: round2(t - expected) };
}

/* Dates. The set mixes '9/20/2021' (US), '16/03/2021' (UK), '8 September 2021' and
 * 'April 19, 2022'. A numeric date with both parts ≤ 12 cannot be read without knowing the
 * convention, and guessing silently is how a due date moves by months — so the caller says
 * which convention applies (the vendor's country, or GBP/EUR) and the result says whether
 * the guess was needed. */

var MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function isoDate(y, m, d) {
  var dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) { return null; }
  return dt.toISOString().slice(0, 10);
}

/** -> { iso, ambiguous } or null. `dayFirst` decides 03/04/2021 and nothing else. */
function parseInvoiceDate(raw, dayFirst) {
  var s = String(raw || '').trim();
  if (!s) { return null; }
  var m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) {
    var iso0 = isoDate(+m[1], +m[2], +m[3]);
    return iso0 ? { iso: iso0, ambiguous: false } : null;
  }
  // Wingtip Films prints '04 - 03 - 2022': spaces around the separators are not part of the date.
  m = /^(\d{1,2})\s*[\/.\-]\s*(\d{1,2})\s*[\/.\-]\s*(\d{2,4})$/.exec(s);
  if (m) {
    var a = +m[1], b = +m[2], y = +m[3];
    if (y < 100) { y += 2000; }
    var ambiguous = a <= 12 && b <= 12 && a !== b;
    var day = a > 12 ? a : b > 12 ? b : dayFirst ? a : b;
    var month = a > 12 ? b : b > 12 ? a : dayFirst ? b : a;
    var iso1 = isoDate(y, month, day);
    return iso1 ? { iso: iso1, ambiguous: ambiguous } : null;
  }
  // '04-OCT-21' (Tailspin News's billing system) and '8-Sep-2021': a month name between
  // dashes or dots reads like the spaced forms once the separators are spaces.
  // 'Feb-23-2021' (Blue Yonder Testing) the same way round the other way.
  var words = s.toLowerCase().replace(/,/g, ' ').replace(/[\-.\/]/g, ' ').replace(/(\d)(st|nd|rd|th)\b/g, '$1')
    .split(/\s+/).filter(function (w) { return w && !/^(mon|tue|wed|thu|fri|sat|sun)[a-z]*$/.test(w); });
  var mi = -1, nums = [];
  words.forEach(function (w) {
    var k = MONTHS.indexOf(w.slice(0, 3));
    if (k !== -1 && /^[a-z]+$/.test(w)) { mi = k; } else if (/^\d+$/.test(w)) { nums.push(+w); }
  });
  // 'September 2022' (Proseware): a billing month, not a day. Read as the 1st and said so,
  // because a due-date check against an invented day would be noise.
  if (mi !== -1 && nums.length === 1 && nums[0] > 31) {
    var iso3 = isoDate(nums[0], mi + 1, 1);
    return iso3 ? { iso: iso3, ambiguous: false, monthOnly: true } : null;
  }
  if (mi === -1 || nums.length !== 2) { return null; }
  var yr = nums[0] > 31 ? nums[0] : nums[1];
  var dd = nums[0] > 31 ? nums[1] : nums[0];
  if (yr < 100) { yr += 2000; }
  var iso2 = isoDate(yr, mi + 1, dd);
  return iso2 ? { iso: iso2, ambiguous: false } : null;
}

/**
 * Days the printed terms allow: 'Net 14 days' 14, 'Net30' 30, '14 days from invoice date'
 * 14, 'Due upon receipt' 0. Null for terms that do not name a period (e.g. 'End of month'),
 * which are left unchecked rather than guessed at.
 */
function termsDays(terms) {
  var s = String(terms || '').toLowerCase();
  if (!s.trim()) { return null; }
  if (/(upon|on) receipt|immediate/.test(s)) { return 0; }
  var m = /net\s*(\d{1,3})/.exec(s) || /(\d{1,3})\s*days?/.exec(s);
  return m ? +m[1] : null;
}

/**
 * Does the printed due date match the printed terms? A difference is a WARNING, not an
 * error: Acme prints "Due Upon Receipt" beside a pay-by date six days later, which is a
 * vendor being generous, not a misread. A due date BEFORE the invoice date is an error —
 * that is a date read the wrong way round.
 */
function dueDateFinding(invoiceIso, dueIso, terms) {
  if (!invoiceIso || !dueIso) { return null; }
  var inv = Date.parse(invoiceIso), due = Date.parse(dueIso);
  if (isNaN(inv) || isNaN(due)) { return null; }
  var actual = Math.round((due - inv) / 86400000);
  if (actual < 0) { return { severity: 'error', code: 'DUE_BEFORE_INVOICE', days: actual }; }
  var allowed = termsDays(terms);
  // FAR OUT IS A HOLD, NOT A NOTE. Alpine Partners printed Net 60 and was read as due
  // 1,096 days later — a misread year, or an invoice nobody should pay on autopilot either
  // way — and auto-approved a $311,308 bill on a warning. Over a year out is always held;
  // so is more than twice the printed terms, or more than 30 days on "due on receipt".
  // Smaller differences stay warnings: Acme's six generous days on "Due Upon Receipt" is a
  // vendor being kind, not a reason to stop a bill.
  var implausible = actual > 365
    || (allowed !== null && allowed > 0 && actual > 2 * allowed)
    || (allowed === 0 && actual > 30);
  if (implausible) {
    return { severity: 'error', code: 'DUE_DATE_IMPLAUSIBLE', days: actual, termsDays: allowed };
  }
  if (allowed === null || actual === allowed) { return null; }
  return { severity: 'warning', code: 'DUE_DATE_TERMS_MISMATCH', days: actual, termsDays: allowed };
}

/* Checksums. Like the NPI, these fail on a single misread digit no matter how confident
 * the read, which is exactly the failure confidence cannot see. */

/**
 * UK VAT registration number: 9 digits, weights 8..2 on the first seven, plus the last two
 * as a number; valid when the sum is ≡ 0 (mod 97), or ≡ 0 after adding 55 (the scheme
 * HMRC moved to in 2010). 'GB 353 2773 94' and '353277394' are the same number.
 * 12-digit branch-trader numbers are checked on their first nine.
 */
function ukVatValid(v) {
  var s = String(v || '').toUpperCase().replace(/^GB/, '').replace(/[\s.\-]/g, '');
  if (!/^\d{9}(\d{3})?$/.test(s)) { return false; }
  var sum = 0;
  for (var i = 0; i < 7; i++) { sum += (8 - i) * parseInt(s.charAt(i), 10); }
  sum += parseInt(s.slice(7, 9), 10);
  return sum % 97 === 0 || (sum + 55) % 97 === 0;
}

/** ISO 13616 IBAN: country, check digits, BBAN; rearranged and taken mod 97 must be 1. */
function ibanValid(v) {
  var s = String(v || '').toUpperCase().replace(/\s/g, '');
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) { return false; }
  var r = s.slice(4) + s.slice(0, 4);
  var rem = 0;
  for (var i = 0; i < r.length; i++) {
    var c = r.charAt(i);
    var n = /\d/.test(c) ? c : String(c.charCodeAt(0) - 55);
    for (var j = 0; j < n.length; j++) { rem = (rem * 10 + parseInt(n.charAt(j), 10)) % 97; }
  }
  return rem === 1;
}

/** UK sort code: six digits, printed '12-34-56'. */
function sortCodeValid(v) { return /^\d{6}$/.test(String(v || '').replace(/[\s\-]/g, '')); }

/** US ABA routing number: nine digits, weights 3-7-1, sum ≡ 0 (mod 10). */
function abaRoutingValid(v) {
  var s = String(v || '').replace(/\D/g, '');
  if (s.length !== 9) { return false; }
  var w = [3, 7, 1], sum = 0;
  for (var i = 0; i < 9; i++) { sum += w[i % 3] * parseInt(s.charAt(i), 10); }
  return sum % 10 === 0;
}

/**
 * The key two invoices share when they are the same bill. Vendor names arrive as
 * 'Acme Widgets Inc', 'ACME WIDGETS, INC.' and 'Acme'; invoice numbers as 'INV-0367', 'INV 0367' and
 * '0367'. Legal suffixes, punctuation, case and leading zeros are dropped; the digits and
 * letters that identify the bill are kept.
 */
/** A company name reduced to what identifies it: case, punctuation and legal suffixes go. */
function companyKey(name) {
  // 'Contoso Holdings, Inc. dba Contoso' and 'Contoso, Inc.' are the same vendor: the trading name is
  // what identifies it. Contoso 1918 arrived under both, with different bank details, and the
  // change went unseen because the two names never matched.
  var trading = /\b(?:dba|d\/b\/a|t\/a|trading as)\b\.?\s*(.+)$/i.exec(String(name || ''));
  return String(trading ? trading[1] : name || '').toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\b(inc|incorporated|ltd|limited|llc|plc|corp|corporation|co|gmbh|sa|bv|pty)\b\.?/g, ' ')
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Is the "vendor" actually the customer? The second read of Alpine Partners' invoice named
 * Northbridge Systems — the Bill To — as the vendor, and only the amount saved it from
 * being filed under the wrong company. A vendor that matches the bill-to, or one of our own
 * names (config `own_company_names`), is a misread, and a person should look.
 */
function vendorIsCustomer(vendor, billTo, ownNames) {
  var v = companyKey(vendor);
  if (!v) { return null; }
  var firstLine = String(billTo || '').split(/\n|,/)[0];
  var b = companyKey(firstLine);
  if (b && b.length >= 3 && (v === b || v.indexOf(b) === 0 || b.indexOf(v) === 0)) { return 'bill_to'; }
  var own = (ownNames || []).map(companyKey).filter(function (n) { return n.length >= 3; });
  for (var i = 0; i < own.length; i++) {
    if (v === own[i] || v.indexOf(own[i]) === 0) { return 'own_company'; }
  }
  return null;
}

/** A legal suffix: the bill-to names a company, not just the person it is for. */
var COMPANY_SUFFIX = /\b(inc|incorporated|ltd|limited|llc|llp|plc|corp|corporation|gmbh|ag|bv|pty|sa)\b\.?/i;

/**
 * Is the invoice addressed to a company that isn't us? Sample 10 (billed to Oakhurst
 * Logistics, not the customer) auto-approved because nothing looked at the bill-to beyond
 * VENDOR_IS_CUSTOMER. Bill-tos on file are often a person ('JANE DOE'), an email
 * ('ap@northwind.example') or a person at us ('Sam Lee, Northwind Traders'), so this fires only when the
 * bill-to names a company (it carries a legal suffix) and none of our own names appear
 * anywhere in it. Returns the company line, or null. Without own names nothing is judged.
 */
function billedToOtherCompany(billTo, ownNames) {
  var text = String(billTo || '');
  var own = (ownNames || []).map(companyKey).filter(function (n) { return n.length >= 3; });
  if (!own.length || !COMPANY_SUFFIX.test(text)) { return null; }
  var whole = companyKey(text.replace(/\n/g, ' '));
  for (var i = 0; i < own.length; i++) {
    if (whole.indexOf(own[i]) !== -1) { return null; }
  }
  var line = text.split(/\n/).filter(function (l) { return COMPANY_SUFFIX.test(l); })[0] || text;
  return line.trim();
}

function invoiceKey(vendor, invoiceNumber) {
  var v = companyKey(vendor);
  // Prefixes stack: Litware prints '#INV100245' on the invoice and '370784' on its receipt.
  // One pass stripped only the '#', so the receipt never matched and a paid bill was queued.
  var n = String(invoiceNumber || '').toUpperCase().trim(), prev;
  do { prev = n; n = n.replace(/^(INVOICE|INV|NO|NUMBER|#)[\s.:#\-]*/, ''); } while (n !== prev && n);
  n = n.replace(/[^A-Z0-9]/g, '').replace(/^0+(?=.)/, '');
  return v && n ? v + '|' + n : null;
}

/**
 * Validate one extracted invoice and decide where it goes. Pure: everything it needs is
 * passed in, including the per-field read confidence, so the Tray step and the tests run
 * the same decision.
 *
 *   inv          the extraction (vendor_name, invoice_number, dates, money, line_items,
 *                bank details, document_kind)
 *   confidence   { fieldName: 0..1 } — the read confidence of each field, where known
 *   floor        the review floor (readFloor of the environment)
 *
 * Returns { errors, warnings, low_confidence_fields, route, review_reason, payable }.
 *
 * NOT EVERY DOCUMENT IN AN AP INBOX IS A BILL. A receipt, a "paid" copy and a payment
 * confirmation all carry a vendor, a number and a total, and the expensive mistake is
 * paying one of them. `payable` is false for those, and they are filed rather than queued.
 */
var INVOICE_REQUIRED = ['vendor_name', 'invoice_number', 'invoice_date', 'total', 'currency'];
var NOT_PAYABLE_KINDS = { receipt: true, payment_confirmation: true, credit_note: true, statement: true,
  purchase_order: true, quote: true, not_a_bill: true };

/**
 * Documents that are not bills at all. An AP inbox also receives purchase orders, quotes and
 * things that are not finance documents; forced into the nearest kind, the Alpine purchase
 * order from Northbridge was read as an invoice and held only because other checks happened to
 * fail. These are never paid, and always held, so a person sees one that was misjudged.
 */
var NOT_A_BILL_KINDS = { purchase_order: 'a purchase order', quote: 'a quote', not_a_bill: 'not a bill' };

/* ---- Which checks ran, and how each came out --------------------------------------------
 * The findings say what failed. They cannot say what passed: no finding is also what an
 * invoice read before a rule existed looks like, and what a check that had nothing to work
 * on looks like (no tax rate printed, so the tax was never compared). So every check that
 * actually ran says so here, with its outcome:
 *   p  passed
 *   w  passed with a note (a warning, nothing held)
 *   f  failed: a finding holds the invoice
 * A check with nothing to work on is left out, so absent means "not run", never "passed".
 * It is stored in validation_json beside the findings; one letter per check keeps it short,
 * because the cell holds about 4,000 characters. The review app shows the figures behind
 * each one from the fields. The ids are a contract with lib/passed.ts in the review app:
 * add new ones freely, never rename one. */

/** The ids of the checks an invoice can record, in the order they are shown. */
var INVOICE_CHECK_IDS = ['is_bill', 'required', 'page_text', 'on_page', 'confidence', 'currency', 'totals', 'lines',
  'tax_rate', 'dates', 'due_date', 'vendor', 'bill_to', 'vat', 'iban', 'sort_code', 'routing', 'limit',
  'duplicate', 'paid', 'bank', 'custom', 'erp_vendor', 'po'];

/** Did the arithmetic have anything to compare? The same inputs the totals check compares. */
function totalsCheckable(inv) {
  var lines = (inv && inv.line_items) || [];
  var summed = lines.some(function (l) { return parseMoney(l && l.amount) !== null; });
  var subtotal = parseMoney(inv && inv.subtotal), total = parseMoney(inv && inv.total), balance = parseMoney(inv && inv.balance_due);
  return (summed && subtotal !== null) || ((subtotal !== null || summed) && total !== null) || (total !== null && balance !== null);
}

/**
 * The checks the routing rules ran on one read, as { id: 'p' | 'w' | 'f' }. `ran` says what only
 * the caller knows: whether the dates parsed, whether the limit applied, and so on.
 */
function invoiceChecksRun(inv, confidence, errors, warnings, low, ran) {
  var has = function (x) { return x !== null && x !== undefined && String(x).trim() !== ''; };
  var failed = function (codes) { return errors.some(function (e) { return codes.indexOf(e.code) !== -1; }); };
  var noted = function (test) { return warnings.some(function (w) { return test(String(w.field || '')); }); };
  var out = {};
  var put = function (id, codes, warnTest) { out[id] = failed(codes) ? 'f' : warnTest && noted(warnTest) ? 'w' : 'p'; };
  put('is_bill', ['NOT_A_BILL']);
  put('required', ['MISSING_REQUIRED']);
  var STOPPERS = ['vendor_name', 'invoice_number', 'invoice_date', 'total', 'currency', 'due_date',
    'bank_account_number', 'bank_iban', 'bank_sort_code', 'bank_routing_number', 'bank_swift'];
  if (STOPPERS.some(function (k) { return k in confidence && has(inv[k]); })) {
    put('on_page', ['NOT_ON_PAGE'], function (f) { return f === 'currency'; });
  }
  if (Object.keys(confidence).some(function (k) { return typeof confidence[k] === 'number'; })) {
    out.confidence = low.some(function (l) { return l.required; }) ? 'f' : low.length ? 'w' : 'p';
  }
  if (has(inv.currency)) { put('currency', ['UNKNOWN_CURRENCY']); }
  if (totalsCheckable(inv)) {
    put('totals', ['DOES_NOT_ADD_UP', 'SUSPECTED_MISREAD'], function (f) { return f === 'subtotal' || f === 'total' || f === 'balance_due'; });
  }
  if ((inv.line_items || []).some(function (l) { return invoiceLineBalances(l || {}); })) {
    out.lines = noted(function (f) { return f.indexOf('line_items[') === 0; }) ? 'w' : 'p';
  }
  if (parseMoney(inv.subtotal) !== null && parseMoney(inv.tax_amount) !== null && parseMoney(inv.tax_rate) !== null) {
    put('tax_rate', ['TAX_RATE_MISMATCH']);
  }
  if (has(inv.invoice_date)) {
    put('dates', ['BAD_DATE'], function (f) { return f === 'invoice_date'; });
  }
  if (ran.dueChecked) {
    put('due_date', ['DUE_BEFORE_INVOICE', 'DUE_DATE_IMPLAUSIBLE', 'DUE_DATE_TERMS_MISMATCH'], function (f) { return f === 'due_date'; });
  }
  if (has(inv.vendor_name)) { put('vendor', ['VENDOR_IS_CUSTOMER']); }
  if (has(inv.bill_to) && !ran.vendorIsCustomer) { put('bill_to', ['BILLED_TO_OTHER_COMPANY']); }
  if (ran.ukVat && has(inv.vendor_vat_number) && /^(GB)?[\s\d]+$/i.test(String(inv.vendor_vat_number).trim())) {
    put('vat', ['VAT_CHECKSUM']);
  }
  if (has(inv.bank_iban)) { put('iban', ['IBAN_CHECKSUM']); }
  if (has(inv.bank_sort_code)) { put('sort_code', ['BAD_SORT_CODE']); }
  if (has(inv.bank_routing_number)) { put('routing', ['ROUTING_CHECKSUM']); }
  if (ran.limitChecked) { put('limit', ['OVER_APPROVAL_LIMIT', 'NO_APPROVAL_LIMIT']); }
  return out;
}

function validateInvoice(inv, confidence, floor, opts) {
  inv = inv || {};
  opts = opts || {};
  confidence = confidence || {};
  var errors = [], warnings = [], low = [];
  var f = typeof floor === 'number' ? floor : DEFAULT_FLOOR;

  INVOICE_REQUIRED.forEach(function (k) {
    // A receipt often prints no number of its own (Proseware: "September 2022 Receipt" is its
    // title); it settles a bill, it is not paid, so it is not held for want of one.
    if (k === 'invoice_number' && PAYMENT_KINDS[String(inv.document_kind || '').toLowerCase()]) { return; }
    var val = inv[k];
    if (val === null || val === undefined || String(val).trim() === '') {
      errors.push({ field: k, code: 'MISSING_REQUIRED', message: k.replace(/_/g, ' ') + ' was not found' });
    }
  });
  // An account number is paid to a bank, so it needs the bank's name with it.
  var blank = function (x) { return x === null || x === undefined || String(x).trim() === ''; };
  if (!blank(inv.bank_account_number) && blank(inv.bank_name)) {
    errors.push({ field: 'bank_name', code: 'MISSING_REQUIRED', message: 'Bank name was not found; it is needed with the account number' });
  }

  var cur = currencyCode(inv.currency, inv.vendor_country);
  if (inv.currency && !cur) {
    errors.push({ field: 'currency', code: 'UNKNOWN_CURRENCY', message: 'Currency not recognised', value: String(inv.currency) });
  }

  // Arithmetic. A total that does not reconcile is the vendor's error only if every figure
  // in it was read cleanly — the same attribution the EOB uses.
  var SOFT_WHY = {
    tax_inclusive_lines: 'the line amounts include tax and add up to the total instead',
    unpriced_lines: 'some lines print no amount',
    lines_only: 'there is no printed subtotal, so the lines may not itemise the whole charge',
  };
  invoiceTotalsFindings(inv).forEach(function (d) {
    var c = confidence[d.field];
    // A soft finding holds only when the total is in doubt too. Read cleanly, the printed
    // total is the bill, and a person reviewing it would only be told the page is laid out
    // the way it is.
    var totalClean = typeof confidence.total === 'number' && confidence.total >= f;
    if (d.soft && totalClean) {
      warnings.push({ field: d.field, message: 'Lines add up to ' + d.summed + ' against a printed '
        + d.field.replace(/_/g, ' ') + ' of ' + d.printed + '; ' + SOFT_WHY[d.why] });
      return;
    }
    // NOT "the vendor's error". On the EOB that attribution is earned: payers do get their
    // own arithmetic wrong. Vendor billing systems almost never do, and on the real AP set
    // every sum that failed on a cleanly read page was the EXTRACTION missing or misreading
    // lines (Fabrikam: totals of ~2,400 against lines summing to ~20). So a clean read that
    // does not add up is reported as exactly that, and a person checks the lines.
    var finding = classifyVariance(d.difference, typeof c === 'number' ? c : null, f).finding;
    var clean = finding === 'PAYER_DISCREPANCY';
    errors.push({
      field: d.field,
      code: clean ? 'DOES_NOT_ADD_UP' : 'SUSPECTED_MISREAD',
      message: (clean ? 'Printed ' : 'Possibly misread: printed ') + d.field.replace(/_/g, ' ')
        + ' ' + d.printed + ', but the extracted figures give ' + d.summed + ' — check the lines against the page',
      value: String(d.printed),
    });
  });
  (inv.line_items || []).forEach(function (line, i) {
    var r = invoiceLineBalances(line);
    if (r && !r.balances) {
      warnings.push({ field: 'line_items[' + i + ']', message: 'Quantity × unit price is ' + r.expected
        + ', line shows ' + parseMoney(line.amount) });
    }
  });
  var tf = taxRateFinding(inv.subtotal, inv.tax_amount, inv.tax_rate, inv.shipping, inv.discount);
  if (tf) {
    errors.push({ field: 'tax_amount', code: 'TAX_RATE_MISMATCH',
      message: tf.rate + '% of the subtotal is ' + tf.expected + ', printed ' + tf.printed, value: String(tf.printed) });
  }

  // Dates, in the vendor's convention — unless the printed terms say otherwise.
  //
  // THE CONVENTION GUESS WAS WRONG ON A REAL INVOICE. Contoso (Contoso Holdings) bills in GBP from a
  // US entity and prints 02/08/2021, due 03/10/2021, Net 30. Read day-first (the GBP
  // guess) that is 2 Aug -> 3 Oct, 62 days; read month-first it is 8 Feb -> 10 Mar, exactly
  // 30. When the dates are ambiguous and the terms name a period, the reading under which
  // the terms hold is the one used; the currency/country guess only breaks a tie.
  var guessDayFirst = cur === 'GBP' || cur === 'EUR' || /^(GB|UK|IE|FR|DE|ES|IT|NL|AU|NZ)$/i.test(String(inv.vendor_country || ''));
  var dayFirst = guessDayFirst, resolvedByTerms = false;
  var period = termsDays(inv.payment_terms);
  var probeInv = parseInvoiceDate(inv.invoice_date, guessDayFirst);
  var probeDue = parseInvoiceDate(inv.due_date, guessDayFirst);
  if (period !== null && probeInv && probeDue && (probeInv.ambiguous || probeDue.ambiguous)) {
    var fits = [guessDayFirst, !guessDayFirst].filter(function (df) {
      var a = parseInvoiceDate(inv.invoice_date, df), b = parseInvoiceDate(inv.due_date, df);
      return a && b && Math.round((Date.parse(b.iso) - Date.parse(a.iso)) / 86400000) === period;
    });
    if (fits.length === 1) { dayFirst = fits[0]; resolvedByTerms = true; }
  }
  var invD = parseInvoiceDate(inv.invoice_date, dayFirst);
  var dueD = parseInvoiceDate(inv.due_date, dayFirst);
  if (inv.invoice_date && !invD) {
    errors.push({ field: 'invoice_date', code: 'BAD_DATE', message: 'Invoice date is not a date', value: String(inv.invoice_date) });
  }
  if (!resolvedByTerms) {
    [['invoice_date', invD], ['due_date', dueD]].forEach(function (p) {
      if (p[1] && p[1].ambiguous) {
        warnings.push({ field: p[0], message: 'Day and month are both 12 or under; read as '
          + (dayFirst ? 'day/month' : 'month/day') + ' (' + p[1].iso + ')' });
      }
    });
  }
  if (invD && invD.monthOnly) {
    warnings.push({ field: 'invoice_date', message: 'Only a month is printed; read as ' + invD.iso });
  }
  var dd = invD && invD.monthOnly ? null : dueDateFinding(invD && invD.iso, dueD && dueD.iso, inv.payment_terms);
  if (dd && dd.code === 'DUE_BEFORE_INVOICE') {
    errors.push({ field: 'due_date', code: dd.code, message: 'Due date is before the invoice date', value: String(inv.due_date) });
  } else if (dd && dd.severity === 'error') {
    errors.push({ field: 'due_date', code: dd.code, value: String(inv.due_date),
      message: 'Due ' + dd.days + ' days after the invoice' + (dd.termsDays !== null ? '; terms say ' + dd.termsDays : '')
        + ' — check the due date against the page' });
  } else if (dd) {
    warnings.push({ field: 'due_date', message: 'Due ' + dd.days + ' days after the invoice; terms say ' + dd.termsDays });
  }

  var who = vendorIsCustomer(inv.vendor_name, inv.bill_to, opts.ownCompanyNames);
  if (who) {
    errors.push({ field: 'vendor_name', code: 'VENDOR_IS_CUSTOMER', value: String(inv.vendor_name),
      message: 'The vendor was read as ' + inv.vendor_name + ', which is '
        + (who === 'bill_to' ? 'the Bill To' : 'our own company') + ' — check who issued this invoice' });
  }
  var other = who ? null : billedToOtherCompany(inv.bill_to, opts.ownCompanyNames);
  if (other) {
    errors.push({ field: 'bill_to', code: 'BILLED_TO_OTHER_COMPANY', value: other,
      message: 'Addressed to ' + other + ', not to us — check it was meant for us before paying' });
  }

  // Checksums on what the payment would be sent to.
  // Only a UK number gets the UK check. Lakeside Promotions (Ontario) prints a Canadian business
  // number — nine digits, like a UK VAT number, and no reason to pass HMRC's checksum.
  var ukVat = /^GB/i.test(String(inv.vendor_vat_number || '').trim())
    || /^(GB|UK)$/i.test(String(inv.vendor_country || ''));
  if (inv.vendor_vat_number && ukVat && /^(GB)?[\s\d]+$/i.test(String(inv.vendor_vat_number).trim())
      && !ukVatValid(inv.vendor_vat_number)) {
    errors.push({ field: 'vendor_vat_number', code: 'VAT_CHECKSUM', message: 'UK VAT number fails its check digits', value: String(inv.vendor_vat_number) });
  }
  if (inv.bank_iban && !ibanValid(inv.bank_iban)) {
    errors.push({ field: 'bank_iban', code: 'IBAN_CHECKSUM', message: 'IBAN fails its check digits', value: String(inv.bank_iban) });
  }
  if (inv.bank_sort_code && !sortCodeValid(inv.bank_sort_code)) {
    errors.push({ field: 'bank_sort_code', code: 'BAD_SORT_CODE', message: 'Sort code is not six digits', value: String(inv.bank_sort_code) });
  }
  if (inv.bank_routing_number && !abaRoutingValid(inv.bank_routing_number)) {
    errors.push({ field: 'bank_routing_number', code: 'ROUTING_CHECKSUM', message: 'Routing number fails its check digit', value: String(inv.bank_routing_number) });
  }

  // Confidence: required fields and money stop the document; the rest are notes.
  var stoppers = { vendor_name: 1, invoice_number: 1, invoice_date: 1, total: 1, currency: 1,
    due_date: 1, bank_account_number: 1, bank_iban: 1, bank_sort_code: 1, bank_routing_number: 1, bank_swift: 1 };
  Object.keys(confidence).forEach(function (k) {
    var c = confidence[k];
    if (typeof c === 'number' && c < f && inv[k] !== null && inv[k] !== undefined && inv[k] !== '') {
      low.push({ field: k, confidence: c, required: !!stoppers[k] });
    }
  });

  // NOT ON THE PAGE. A confidence of null means the value was looked for and is not there,
  // and it used to pass as if it had read cleanly: an invented bank account auto-approved. A
  // value that decides the payment and cannot be found on the page holds the document. A key
  // left out of `confidence` was never measured and is not judged here.
  // The one exception is a currency nobody printed (Wide World Freight's US bill prints no '$'):
  // between two US parties that is US dollars, and saying so is enough.
  var bothUSParties = isUnitedStates(inv.vendor_country) && isUnitedStates(inv.bill_to_country);
  Object.keys(stoppers).forEach(function (k) {
    if (!(k in confidence) || confidence[k] !== null) { return; }
    if (inv[k] === null || inv[k] === undefined || String(inv[k]).trim() === '') { return; }
    if (k === 'currency' && bothUSParties) {
      warnings.push({ field: k, message: 'No currency is printed; read as USD because the vendor and bill-to are both in the US' });
      return;
    }
    errors.push({ field: k, code: 'NOT_ON_PAGE', value: String(inv[k]),
      message: k.replace(/_/g, ' ') + ' ' + String(inv[k]) + ' was not found on the page — check it against the document' });
  });

  var kind = String(inv.document_kind || 'invoice').toLowerCase();
  var balance = parseMoney(inv.balance_due), total = parseMoney(inv.total), paid = parseMoney(inv.amount_paid);
  var settled = (balance !== null && Math.abs(balance) <= MONEY_TOLERANCE && total !== null && Math.abs(total) > MONEY_TOLERANCE)
    || (paid !== null && total !== null && paid >= total - MONEY_TOLERANCE && total > 0);
  var payable = !NOT_PAYABLE_KINDS[kind] && !settled;
  if (!payable && kind === 'invoice') {
    warnings.push({ field: 'balance_due', message: 'Marked as already paid; filed, not queued for payment' });
  }
  if (NOT_A_BILL_KINDS[kind]) {
    // First, so it is the reason a person sees: nothing else about the document matters until
    // someone agrees it is not a bill.
    errors.unshift({ field: 'document_kind', code: 'NOT_A_BILL', value: kind,
      message: 'This looks like ' + NOT_A_BILL_KINDS[kind] + ', not an invoice: there is nothing to pay. Reject it, or correct the kind if it is a bill' });
  }

  // A bill this size goes to a person however cleanly it read. The limit is per currency and
  // never converted: one number across currencies held a ¥15,000 bill (about $100) and passed
  // €9,999. A currency with no limit of its own takes the USD one only when both the vendor and
  // the bill-to are in the US; otherwise nobody has said what is safe, and a person looks.
  var limits = opts.autoApproveLimits
    || (typeof opts.autoApproveLimit === 'number' ? { USD: opts.autoApproveLimit } : null);
  if (payable && limits && total !== null && cur) {
    var bothUS = isUnitedStates(inv.vendor_country) && isUnitedStates(inv.bill_to_country);
    var limit = typeof limits[cur] === 'number' ? limits[cur]
      : bothUS && typeof limits.USD === 'number' ? limits.USD : null;
    if (limit === null) {
      errors.push({ field: 'total', code: 'NO_APPROVAL_LIMIT', value: String(total),
        message: 'No auto-approval limit is set for ' + cur + ', and the vendor and bill-to are not both in the US' });
    } else if (total > limit) {
      errors.push({ field: 'total', code: 'OVER_APPROVAL_LIMIT', value: String(total),
        message: 'Total ' + total + ' ' + cur + ' is over the auto-approval limit of ' + limit + ' '
          + (typeof limits[cur] === 'number' ? cur : 'USD') });
    }
  }

  var checks = invoiceChecksRun(inv, confidence, errors, warnings, low, {
    invDate: invD, dueDate: dueD, dueChecked: !!(invD && !invD.monthOnly && dueD), ukVat: ukVat,
    limitChecked: !!(payable && limits && total !== null && cur), vendorIsCustomer: !!who,
  });

  var blocking = errors.length > 0 || low.some(function (l) { return l.required; });
  var reason = errors.length ? errors[0].message
    : low.some(function (l) { return l.required; }) ? 'Low read confidence on ' + low.filter(function (l) { return l.required; })
      .map(function (l) { return l.field.replace(/_/g, ' '); }).join(', ')
    : null;

  return {
    errors: errors, warnings: warnings, low_confidence_fields: low, checks: checks,
    review_reason: reason, payable: payable,
    route: blocking ? 'needs_review' : payable ? 'auto_approved' : 'filed',
    currency: cur, invoice_date_iso: invD ? invD.iso : null, due_date_iso: dueD ? dueD.iso : null,
    date_order: invD && (invD.ambiguous || (dueD && dueD.ambiguous))
      ? (resolvedByTerms ? 'resolved by terms' : 'assumed') + ' ' + (dayFirst ? 'day/month' : 'month/day') : null,
    invoice_key: invoiceKey(inv.vendor_name, inv.invoice_number),
  };
}

/* ---- Finding a field on the page by what kind of field it is ---------------------------
 * ocrConfidence matches normalised words, which fails three kinds of invoice field in
 * opposite directions. A currency printed only as '£' normalises to nothing, so it is never
 * found. A date the model wrote as '2021-03-16' where the page prints '16/03/2021' is never
 * found either. And a bank number is found too easily: half the groups of an IBAN appearing
 * anywhere on the page vouched for the whole of it. Each kind gets its own matcher. */

/** The transcript as printed words, symbols kept, each with its confidence. */
function tokeniseRaw(transcript) {
  var out = [];
  String(transcript || '').split(/\s+/).forEach(function (tok) {
    if (!tok) { return; }
    var m = tok.match(/^(.*?)<\?(\d{1,3})>$/);
    out.push({ t: m ? m[1] : tok, c: m ? parseInt(m[2], 10) / 100 : UNMARKED });
  });
  return out;
}

/** How each currency is printed besides its ISO code. */
var CURRENCY_PRINTED = { USD: ['$'], GBP: ['£'], EUR: ['€'], JPY: ['¥', '円'], CAD: ['$'], AUD: ['$'],
  NZD: ['$'], SGD: ['$'], HKD: ['$'] };

/**
 * A currency is found if its code or its symbol is printed anywhere ('$' is usually stuck to
 * a figure: '$1,200.00'). The model writes 'GBP' where the page prints only '£', and that
 * is the same currency. The best-read occurrence counts.
 */
function currencyConfidence(raw, value) {
  var s = String(value || '').trim();
  if (!s) { return null; }
  var iso = /\b([A-Z]{3})\b/.exec(s.toUpperCase());
  var cands = iso ? [iso[1]].concat(CURRENCY_PRINTED[iso[1]] || []) : [s];
  var best = null;
  raw.forEach(function (tk) {
    var hit = cands.some(function (c) {
      return /^[A-Z]{3}$/.test(c)
        ? new RegExp('(^|[^A-Z])' + c + '([^A-Z]|$)').test(tk.t.toUpperCase())
        : tk.t.indexOf(c) !== -1;
    });
    if (hit && (best === null || tk.c > best)) { best = tk.c; }
  });
  return best;
}

/**
 * A date is found if some run of up to seven printed words reads as the same day, in either
 * day/month order. Every word in the run must hold a digit or name a month or weekday, and a
 * bare month ('Jan 2025') stands for a day only when the value is a bare month too.
 */
function dateConfidence(raw, value) {
  var want = {}, monthOnly = false;
  [true, false].forEach(function (df) {
    var p = parseInvoiceDate(value, df);
    if (p) { want[p.iso] = true; monthOnly = monthOnly || !!p.monthOnly; }
  });
  if (!Object.keys(want).length) { return null; }
  // A bare separator belongs in the run too: Wingtip Films prints '04 - 03 - 2022'.
  var sep = function (t) { return /^[\-\/.,]+$/.test(t); };
  var datey = function (t) { return /\d/.test(t) || sep(t) || MONTHS.indexOf(t.toLowerCase().replace(/[^a-z]/g, '').slice(0, 3)) !== -1
    || /^(mon|tue|wed|thu|fri|sat|sun)/i.test(t); };
  var best = null;
  for (var i = 0; i < raw.length; i++) {
    if (!datey(raw[i].t) || sep(raw[i].t)) { continue; }
    var lo = 1, words = [];
    for (var n = 0; n < 7 && i + n < raw.length && datey(raw[i + n].t); n++) {
      words.push(raw[i + n].t);
      if (raw[i + n].c < lo) { lo = raw[i + n].c; }
      var s = words.join(' ').replace(/^[(\[]+|[,;:.)\]\-\/\s]+$/g, '');
      var hit = [true, false].some(function (df) { var p = parseInvoiceDate(s, df); return p && want[p.iso] && (!p.monthOnly || monthOnly); });
      if (hit && (best === null || lo > best)) { best = lo; }
    }
  }
  return best;
}

/** Fields that say where the money goes: matched in full or not at all. */
var BANK_FIELDS = { bank_account_number: 1, bank_iban: 1, bank_sort_code: 1, bank_routing_number: 1, bank_swift: 1 };

/**
 * The whole value, as consecutive printed words, spacing ignored: 'GB48 HBUK 4024 ...' and
 * 'GB48HBUK4024...' are the same IBAN, and an account number the page prints in two groups is
 * still found. Unlike ocrConfidence there is no partial credit: a payment identifier half of
 * which is on the page is not on the page.
 */
function exactRunConfidence(tokens, value, raw) {
  var target = normaliseWord(String(value === null || value === undefined ? '' : value).replace(/\s+/g, ''));
  if (!target) { return null; }
  // A label printed against its value ('SWIFT:HBUKGB4141B', Fourth Coffee) is split off first.
  if (raw) {
    var pieces = [];
    raw.forEach(function (tk) {
      String(tk.t).split(':').forEach(function (part) { var w = normaliseWord(part); if (w) { pieces.push({ w: w, c: tk.c }); } });
    });
    var viaRaw = exactRunConfidence(pieces, value);
    if (viaRaw !== null) { return viaRaw; }
  }
  var best = null;
  for (var i = 0; i < tokens.length; i++) {
    if (target.indexOf(tokens[i].w) !== 0) { continue; }
    var acc = '', lo = 1;
    for (var j = i; j < tokens.length; j++) {
      acc += tokens[j].w;
      if (tokens[j].c < lo) { lo = tokens[j].c; }
      if (acc === target) { if (best === null || lo > best) { best = lo; } break; }
      if (target.indexOf(acc) !== 0) { break; }
    }
  }
  return best;
}

/**
 * How well an invoice field was read. ocrConfidence matches words, and money defeats it:
 * the model returns 26000 where the page prints '26,000.00', and the two normalise to
 * different tokens. So a number is tried in each way an invoice prints it, and the best
 * reading that can be located wins. Null, as before, when none can be.
 */
function invoiceFieldConfidence(tokens, value, field, raw) {
  if (field === 'currency' && raw) { return currencyConfidence(raw, value); }
  if ((field === 'invoice_date' || field === 'due_date') && raw) {
    var dc = dateConfidence(raw, value);
    if (dc !== null) { return dc; }
  }
  if (BANK_FIELDS[field]) { return exactRunConfidence(tokens, value, raw); }
  if (typeof value === 'number' && isFinite(value)) {
    var abs = Math.abs(value);
    var fixed = abs.toFixed(2);
    var grouped = fixed.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    var tries = [grouped, fixed, String(abs), grouped.replace(/\.00$/, '')];
    var best = null;
    tries.forEach(function (t) {
      var c = ocrConfidence(tokens, t);
      if (c !== null && (best === null || c > best)) { best = c; }
    });
    return best;
  }
  // An identifier the model wrote without the page's spacing ('04-03-2022-2' for Wingtip Films's
  // '04 - 03 - 2022- 2') is still the whole value, found in full.
  var oc = ocrConfidence(tokens, value);
  return oc !== null ? oc : exactRunConfidence(tokens, value, raw);
}

/**
 * Where a payment would go, as one comparable string: spaces, dashes and case dropped;
 * which parts are present is part of the string, so a vendor switching from a sort code to
 * an IBAN also reads as a change. Computed here, once, and stored on the summary — the
 * portal compares these strings and never normalises bank details itself.
 */
function invoiceBankRef(inv) {
  var n = function (v) { return String(v === null || v === undefined ? '' : v).toUpperCase().replace(/[\s\-]/g, ''); };
  var parts = [['iban', n(inv.bank_iban)], ['acct', n(inv.bank_account_number)], ['sort', n(inv.bank_sort_code)],
    ['aba', n(inv.bank_routing_number)], ['swift', n(inv.bank_swift)]]
    .filter(function (p) { return p[1]; });
  return parts.length ? parts.map(function (p) { return p[0] + ':' + p[1]; }).join('|') : null;
}

/* The extraction's field names, and the portal's. The portal groups fields by these names
 * (INVOICE_GROUPS in app/DocumentDetail.tsx), so the two lists change together. */
var INVOICE_FIELDS = {
  vendor_name: 'Inv_Vendor_Name', invoice_number: 'Inv_Invoice_Number', invoice_date: 'Inv_Invoice_Date',
  due_date: 'Inv_Due_Date', payment_terms: 'Inv_Payment_Terms', po_number: 'Inv_PO_Number',
  bill_to: 'Inv_Bill_To', currency: 'Inv_Currency', subtotal: 'Inv_Subtotal', discount: 'Inv_Discount',
  tax_rate: 'Inv_Tax_Rate', tax_amount: 'Inv_Tax_Amount', shipping: 'Inv_Shipping', total: 'Inv_Total',
  amount_paid: 'Inv_Amount_Paid', balance_due: 'Inv_Balance_Due', vendor_vat_number: 'Inv_Vendor_VAT_Number',
  vendor_tax_id: 'Inv_Vendor_Tax_ID', bank_name: 'Inv_Bank_Name', bank_account_number: 'Inv_Bank_Account_Number',
  bank_sort_code: 'Inv_Bank_Sort_Code', bank_routing_number: 'Inv_Bank_Routing_Number', bank_iban: 'Inv_Bank_IBAN',
  bank_swift: 'Inv_Bank_SWIFT',
  vendor_address_street: 'Inv_Vendor_Address_Street', vendor_address_city: 'Inv_Vendor_Address_City',
  vendor_address_region: 'Inv_Vendor_Address_Region', vendor_address_postal_code: 'Inv_Vendor_Address_Postal_Code',
  vendor_address_country: 'Inv_Vendor_Address_Country',
  bill_to_address_street: 'Inv_Bill_To_Address_Street', bill_to_address_city: 'Inv_Bill_To_Address_City',
  bill_to_address_region: 'Inv_Bill_To_Address_Region', bill_to_address_postal_code: 'Inv_Bill_To_Address_Postal_Code',
  bill_to_address_country: 'Inv_Bill_To_Address_Country',
  remit_to_address_street: 'Inv_Remit_To_Address_Street', remit_to_address_city: 'Inv_Remit_To_Address_City',
  remit_to_address_region: 'Inv_Remit_To_Address_Region', remit_to_address_postal_code: 'Inv_Remit_To_Address_Postal_Code',
  remit_to_address_country: 'Inv_Remit_To_Address_Country',
  ship_to_address_street: 'Inv_Ship_To_Address_Street', ship_to_address_city: 'Inv_Ship_To_Address_City',
  ship_to_address_region: 'Inv_Ship_To_Address_Region', ship_to_address_postal_code: 'Inv_Ship_To_Address_Postal_Code',
  ship_to_address_country: 'Inv_Ship_To_Address_Country',
};

/**
 * The model returns each address as an object (vendor_address: { street, city, region,
 * postal_code, country }); it is stored as one field per part, so each part is checked against
 * the page and boxed on it like any other value. A flat part the extraction already carries wins.
 */
var ADDRESS_ROLES = ['vendor', 'bill_to', 'remit_to', 'ship_to'];
var ADDRESS_PARTS = ['street', 'city', 'region', 'postal_code', 'country'];

function flattenAddresses(ex) {
  var out = {};
  Object.keys(ex || {}).forEach(function (k) { out[k] = ex[k]; });
  ADDRESS_ROLES.forEach(function (role) {
    var a = out[role + '_address'];
    if (!a || typeof a !== 'object' || Array.isArray(a)) { return; }
    ADDRESS_PARTS.forEach(function (part) {
      var key = role + '_address_' + part, v = a[part];
      if (out[key] !== undefined && out[key] !== null && out[key] !== '') { return; }
      if (v === undefined || v === null) { return; }
      var t = String(v).replace(/\s+/g, ' ').trim();
      if (t) { out[key] = t; }
    });
  });
  return out;
}

/**
 * One extracted invoice -> the row the portal reads. Everything WF-P writes for an invoice
 * comes from here, so the Tray step only parses the model's JSON and calls this.
 *
 *   ex          the model's extraction (see the WF-I prompt for its shape)
 *   transcript  WF-A's annotated OCR text, for read confidence
 *   envRows     the environment table, for the review floor
 *   cls         WF-A's classification ({ classification_confidence, ocr_quality }), optional
 */
var INVOICE_LINES_STORED = 40;

/**
 * Per-currency limits, each roughly the USD one, so currencies the AP set already sees keep
 * auto-approving. Overridden by `auto_approve_limit_<ISO>` config rows (`auto_approve_limit`
 * alone is the USD one). A currency not listed here or in config has no limit of its own.
 */
var DEFAULT_AUTO_APPROVE_LIMITS = { USD: 10000, GBP: 7500, EUR: 8500, CAD: 13500, AUD: 15000, JPY: 1500000 };

function isUnitedStates(country) {
  return /^(US|USA|UNITED STATES( OF AMERICA)?)$/i.test(String(country || '').trim());
}

/** The per-currency limits from config rows over the defaults. */
function readApprovalLimits(envRows) {
  var limits = {};
  Object.keys(DEFAULT_AUTO_APPROVE_LIMITS).forEach(function (k) { limits[k] = DEFAULT_AUTO_APPROVE_LIMITS[k]; });
  var legacy = readNumberSetting(envRows, 'auto_approve_limit', null);
  if (legacy !== null) { limits.USD = legacy; }
  (envRows || []).forEach(function (row) {
    var p = (row && row.properties) || {};
    var m = /^auto_approve_limit_([A-Za-z]{3})$/.exec(String(p['Column 1'] || '').trim());
    if (!m) { return; }
    var n = readNumberSetting([row], p['Column 1'], null);
    if (n !== null) { limits[m[1].toUpperCase()] = n; }
  });
  return limits;
}

/** Our own names, so an invoice that names us as the vendor is caught. Config `own_company_names`. */
var DEFAULT_OWN_COMPANY_NAMES = [];

/** A comma-separated list setting from config rows, or the default. */
function readListSetting(envRows, key, fallback) {
  var value = fallback;
  (envRows || []).forEach(function (row) {
    var p = (row && row.properties) || {};
    if (p['Column 1'] !== key) { return; }
    var list = String(p['Column 2'] || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
    if (list.length) { value = list; }
  });
  return value;
}

/** A numeric setting from config rows shaped like the environment table, or the default. */
function readNumberSetting(envRows, key, fallback) {
  var value = fallback;
  (envRows || []).forEach(function (row) {
    var p = (row && row.properties) || {};
    if (p['Column 1'] !== key) { return; }
    // Strict: '10000abc' and 'Infinity' are not limits, and parseFloat would take both.
    var s = String(p['Column 2'] === null || p['Column 2'] === undefined ? '' : p['Column 2']).trim();
    if (!/^\d+(\.\d+)?$/.test(s)) { return; }
    var n = parseFloat(s);
    if (isFinite(n)) { value = n; }
  });
  return value;
}

/**
 * A remit-to address is where the vendor is paid, so it is never the customer's. Fourth Coffee's
 * payment advice ("To: Example Payments Ltd, 1 High Street") was read with the customer's own
 * address as the remit-to. Street and postcode the same as the bill-to's means a misread.
 */
function remitToIsBillTo(ex) {
  var key = function (role) {
    var st = normaliseWord(ex[role + '_address_street']), pc = normaliseWord(ex[role + '_address_postal_code']);
    return st && pc ? st + '|' + pc : null;
  };
  var r = key('remit_to');
  return !!r && r === key('bill_to');
}

/**
 * The bill-to as a name. The model copies the whole block ('Northwind Traders 1 Market Square
 * Market Square Sampleford SF1 0AA') though the address is read part by part beside it; where
 * the bill-to street is found inside it, what comes before is the name.
 */
function billToName(billTo, street) {
  var b = String(billTo || ''), st = String(street || '').trim();
  if (!b || !st) { return billTo; }
  var at = b.toLowerCase().indexOf(st.toLowerCase());
  if (at <= 0) { return billTo; }
  var name = b.slice(0, at).replace(/[\s,;\n]+$/, '').trim();
  return name || billTo;
}

/**
 * Is this an invoice number, or a title the model copied instead? Proseware's receipts print no
 * number, only "September 2022 Receipt", and that was stored as the number. A number holds a
 * digit, and is not a month and year with "receipt", "invoice" or "statement" after it.
 */
function looksLikeDocumentNumber(n) {
  var t = String(n || '').trim();
  if (!/\d/.test(t)) { return false; }
  return !new RegExp('^(' + MONTHS.join('|') + ')[a-z]*\\.?\\s+(\\d{1,2},?\\s+)?\\d{4}(\\s+(receipt|invoice|statement|bill|usage))*$', 'i').test(t);
}

function shapeInvoiceRecord(ex, transcript, envRows, cls, opts) {
  ex = flattenAddresses(ex || {});
  opts = opts || {};
  // The field settings admins saved (readFieldSettings): fields they hid are dropped here.
  var fieldState = opts.fields || null;
  hideFields(fieldState, ex);
  // Fixes applied before this (applyLearnedFixes): a learned value is vouched for by the people
  // who made the same change before, not by the page, so it is not held as NOT_ON_PAGE.
  var learned = Array.isArray(opts.learned) ? opts.learned : [];
  var learnedField = {};
  learned.forEach(function (a) {
    if (a && a.field && a.field !== 'line_items' && learnNorm(ex[a.field]) === learnNorm(a.now)) { learnedField[a.field] = a; }
  });
  var titleAsNumber = ex.invoice_number && !looksLikeDocumentNumber(ex.invoice_number) ? String(ex.invoice_number) : null;
  if (titleAsNumber) { ex.invoice_number = null; }
  ex.bill_to = billToName(ex.bill_to, ex.bill_to_address_street);
  var remitDropped = remitToIsBillTo(ex);
  if (remitDropped) { ADDRESS_PARTS.forEach(function (p) { delete ex['remit_to_address_' + p]; }); }
  cls = cls || {};
  var tokens = tokenise(transcript);
  var raw = tokeniseRaw(transcript);
  var floor = readFloor(envRows).floor;

  var fields = {}, confidence = {};
  Object.keys(INVOICE_FIELDS).forEach(function (k) {
    var val = ex[k];
    if (val === undefined || val === null || val === '') { return; }
    var c = learnedField[k] ? 1 : invoiceFieldConfidence(tokens, val, k, raw);
    confidence[k] = c;
    fields[INVOICE_FIELDS[k]] = { v: val, c: c };
    if (learnedField[k]) { fields[INVOICE_FIELDS[k]].learned = { was: learnedField[k].was, times: learnedField[k].times }; }
  });

  // The row is a data-table cell, and a usage invoice can run to hundreds of lines. The
  // arithmetic is checked on every line (validateInvoice reads ex, not this list); only what
  // is stored for display is capped, and the cap is said out loud.
  var allLines = ex.line_items || [];
  var shapeLine = function (l) {
    var r = invoiceLineBalances(l || {});
    return {
      description: l && l.description ? String(l.description).slice(0, 140) : '',
      quantity: parseMoney(l && l.quantity), unit_price: parseMoney(l && l.unit_price),
      amount: parseMoney(l && l.amount),
      expected: r ? r.expected : null, balances: r ? r.balances : null,
    };
  };
  var lines = allLines.slice(0, INVOICE_LINES_STORED).map(shapeLine);
  fields.line_items = lines;

  // No page text at all: nothing can vouch for any value, so the values are not judged one
  // by one (that would be a NOT_ON_PAGE for every field); the document is held once, saying why.
  var noText = !tokens.length;
  var rules = settingsRules(fieldState);
  var v = validateInvoice(ex, noText ? {} : confidence, floor, {
    autoApproveLimits: limitsWithRules(readApprovalLimits(envRows), rules),
    ownCompanyNames: rules && rules.own_company_names ? rules.own_company_names : readListSetting(envRows, 'own_company_names', DEFAULT_OWN_COMPANY_NAMES),
  });
  applyWarnOnly(v, rules);
  // How FIN-P treats the NetSuite checks (the Rules page): kept on the record so the step that
  // applies them needs no settings of its own. Absent means hold.
  if (rules && rules.netsuite && rules.netsuite !== 'hold') { v.netsuite_mode = rules.netsuite; }
  if (noText) {
    v.errors.unshift({ field: 'extraction', code: 'NO_PAGE_TEXT',
      message: 'The page has no readable text, so none of the extracted values could be checked against it' });
    v.review_reason = v.errors[0].message;
    v.route = 'needs_review';
  }
  v.checks.page_text = noText ? 'f' : 'p';
  // Custom fields: read, checked against the page, and held for review when a required one is
  // missing or unsure. Settings that failed their check hold the invoice.
  applyFieldSettingsToRecord(fieldState, ex, fields, v, tokens, raw, floor, noText);
  if (v.route === 'needs_review' && !v.review_reason && v.errors.length) { v.review_reason = v.errors[0].message; }
  // A line copied from the worked example is not on this invoice: a person looks.
  var copied = linesFromExample(ex, opts.exampleLines, transcript);
  if (copied.length) {
    v.errors.push({ field: 'line_items', code: 'LINE_FROM_EXAMPLE',
      message: 'Line' + (copied.length === 1 ? '' : 's') + ' "' + copied.slice(0, 3).join('", "') + '" match the earlier invoice shown as an example and '
        + (copied.length === 1 ? 'its amount is' : 'their amounts are') + ' not printed on this page' });
    v.route = 'needs_review';
    if (!v.review_reason) { v.review_reason = v.errors[v.errors.length - 1].message; }
  }
  learned.forEach(function (a) {
    if (a && (a.field === 'line_items' || learnedField[a.field])) {
      v.warnings.push({ field: a.field, code: 'LEARNED', message: learnedFixMessage(a) });
    }
  });
  var learnedLines = learned.filter(function (a) { return a && a.field === 'line_items'; });
  if (learnedLines.length) {
    fields.line_items_learned = learnedLines.map(function (a) {
      var o = { rule: a.rule, rows: a.rows, times: a.times };
      if (a.removed) { o.removed = a.removed; }
      return o;
    });
  }
  // Each date as printed, with the day it was read as: what the summary, the due-date check and
  // an ERP use. assumed says the day/month order was a guess (both 12 or under, terms no help).
  [['invoice_date', v.invoice_date_iso], ['due_date', v.due_date_iso]].forEach(function (d) {
    var f = fields[INVOICE_FIELDS[d[0]]];
    if (!f || !d[1]) { return; }
    f.iso = d[1];
    if (v.date_order && v.date_order.indexOf('assumed') === 0) { f.assumed = true; }
  });
  if (titleAsNumber) {
    v.warnings.push({ field: 'invoice_number', message: 'Read "' + titleAsNumber + '" as the invoice number; that is a title, not a number, so it was left empty' });
  }
  if (remitDropped) {
    v.warnings.push({ field: 'remit_to_address', message: 'The remit-to address was read as the bill-to address; left out' });
  }
  if (allLines.length > lines.length) {
    v.warnings.push({ field: 'line_items', message: allLines.length + ' lines on the invoice; the first '
      + lines.length + ' are shown. All were checked.' });
  }
  var scored = Object.keys(confidence).map(function (k) { return confidence[k]; })
    .filter(function (c) { return typeof c === 'number'; });

  return {
    doc_type: 'invoice',
    summary: {
      vendor_name: ex.vendor_name || null, invoice_number: ex.invoice_number || null,
      document_kind: String(ex.document_kind || 'invoice').toLowerCase(),
      invoice_date: v.invoice_date_iso, due_date: v.due_date_iso, currency: v.currency,
      total: parseMoney(ex.total), balance_due: parseMoney(ex.balance_due),
      payable: v.payable, invoice_key: v.invoice_key, bank_ref: invoiceBankRef(ex),
      // What a receipt says it paid. Relecloud's receipt 1234-5678 is numbered as a receipt and
      // prints the invoice it settles beside it; keyed by its own number it matched nothing.
      paid_invoice_numbers: Array.isArray(ex.paid_invoice_numbers) ? ex.paid_invoice_numbers.map(String) : [],
      paid_invoice_keys: (Array.isArray(ex.paid_invoice_numbers) ? ex.paid_invoice_numbers : [])
        .map(function (n) { return invoiceKey(ex.vendor_name, n); }).filter(Boolean),
      date_order: v.date_order,
      // Kept so a stored row can be re-validated as it was read (the regression cases): the
      // '$' of a Canadian vendor and the both-in-the-US limit rule both turn on them.
      vendor_country: ex.vendor_country || null, bill_to_country: ex.bill_to_country || null,
      line_count: allLines.length,
      learned_fixes: learned.length,
      mean_confidence: scored.length ? Math.round(scored.reduce(function (a, b) { return a + b; }, 0) / scored.length * 1000) / 1000 : null,
      classification_confidence: typeof cls.classification_confidence === 'number' ? cls.classification_confidence : null,
      ocr_quality: cls.ocr_quality || null,
      route: v.route,
    },
    fields: fields,
    // Every line, when there were more than the cell keeps. FIN-P files them in Evidence beside
    // the page words, so the review app can show a long invoice whole.
    all_line_items: allLines.length > lines.length ? allLines.map(shapeLine) : null,
    validation: {
      errors: v.errors, warnings: v.warnings, low_confidence_fields: v.low_confidence_fields,
      review_reason: v.review_reason, checks: v.checks,
    },
    // A filed receipt needs nobody, so it is auto-approved like any other clean document;
    // summary.payable is what says it is not a bill.
    review_state: v.route === 'needs_review' ? 'pending' : 'auto_approved',
  };
}

/* ---- Every field by its printed label -------------------------------------------
 * pairedDate showed the engine's form pairs beat the extractor on dates. Most fields have a
 * printed label too, but the same labels appear in both columns ("Zip code*" is printed for
 * the patient AND the prescriber), and confusing the two is the wrong-person error. So each
 * pair is placed in a SECTION first: the section heading (PATIENT, PRESCRIBER, REFERRING,
 * DIAGNOSIS, INSURANCE) nearest above it in its own column. That is decided by the headings
 * as printed, not by "left means patient", so a page scanned the wrong way round — whose
 * columns come back mirrored — is placed correctly too. */

/* ---- A second look at the money -----------------------------------------------------
 * About 11 of the 15 reviews on the real AP set were figures the model missed or misread —
 * Fabrikam totals near 2,400 against extracted lines summing to ~20 — not invoices that are
 * wrong. When the extracted figures do not add up, WF-I asks once more, for the amounts
 * alone, and keeps the second answer only if it reconciles. A second read that still does
 * not add up changes nothing: the first stands and a person looks, as before. */

var AMOUNT_FIELDS = ['line_items', 'subtotal', 'discount', 'tax_rate', 'tax_amount', 'shipping', 'total', 'amount_paid', 'balance_due'];

/** Does this extraction's arithmetic fail? Only those get a second read. */
function needsAmountsRetry(ex) {
  return invoiceTotalsFindings(ex || {}).length > 0;
}

/**
 * What the second read is told to look for: each printed total the first read's figures miss,
 * and by how much. Woodgrove Furnishings's −$14.40 adjustment was dropped on one read and kept on another;
 * a re-read asked only to "read the amounts again" has no reason to find what the first one
 * missed, and one told "you are 14.40 over the printed total" knows what it is looking for.
 */
function amountsGapHint(ex) {
  return invoiceTotalsFindings(ex || {}).map(function (d) {
    var gap = round2(Math.abs(d.difference)).toFixed(2);
    return 'Your figures give a ' + d.field.replace(/_/g, ' ') + ' of ' + d.summed + ', but the page prints '
      + d.printed + ': ' + gap + (d.difference > 0 ? ' too much' : ' too little')
      + '. Look for a line, discount, adjustment, credit, fee or tax of ' + gap
      + ' that was missed, counted twice or given the wrong sign.';
  }).join('\n');
}

/**
 * Merge a second, amounts-only read into the first. The money fields are taken from the
 * retry only when, with them, every total reconciles; otherwise the first read is returned
 * unchanged. Identity, dates and bank details always stay from the first read.
 *
 * @returns { ex, used: boolean }
 */
/**
 * The money figures of an extraction: every line amount and every total, as numbers.
 */
function amountFigures(x) {
  var out = [];
  ((x && x.line_items) || []).forEach(function (l) { var n = parseMoney(l && l.amount); if (n !== null) { out.push(n); } });
  AMOUNT_FIELDS.forEach(function (k) {
    if (k === 'line_items' || k === 'tax_rate') { return; }
    var n = parseMoney(x && x[k]);
    if (n !== null) { out.push(n); }
  });
  return out;
}

/**
 * With `transcript` (the OCR text the reads were made from), a re-read that brings in a
 * figure the page does not print is refused, however well it reconciles. Told the exact gap
 * to find, a model will sometimes write it in: Fabrikam's January invoice gained a
 * "Team Monthly subscription 2505.16" line, which is the printed total less the printed
 * lines and appears nowhere on the page, and Wingtip Films gained a £600 line that the page
 * only implies. A figure is printed if it can be located in the transcript at all.
 */
function mergeAmountsRetry(ex, retry, transcript) {
  var base = ex || {};
  if (!retry || typeof retry !== 'object') { return { ex: base, used: false }; }
  var merged = {};
  Object.keys(base).forEach(function (k) { merged[k] = base[k]; });
  AMOUNT_FIELDS.forEach(function (k) { if (retry[k] !== undefined) { merged[k] = retry[k]; } });
  // Used when it reconciles, or when it turns a hard failure into only the soft kind.
  var hard = function (x) { return invoiceTotalsFindings(x).filter(function (d) { return !d.soft; }).length; };
  var after = invoiceTotalsFindings(merged);
  if (hard(merged) || (after.length && !hard(base))) { return { ex: base, used: false }; }
  // A retry that reconciles by dropping the total is not an answer.
  if (parseMoney(merged.total) === null) { return { ex: base, used: false }; }
  if (transcript !== undefined && transcript !== null) {
    var tokens = tokenise(transcript);
    var known = amountFigures(base).map(function (n) { return round2(Math.abs(n)); });
    var unprinted = amountFigures(merged).filter(function (n) {
      var a = round2(Math.abs(n));
      return a !== 0 && known.indexOf(a) === -1 && invoiceFieldConfidence(tokens, a) === null;
    });
    if (unprinted.length) { return { ex: base, used: false, unprinted: unprinted }; }
  }
  return { ex: merged, used: true };
}

/* ---- Against what is already on file -----------------------------------------------
 * The three costliest AP mistakes are relationships between documents, invisible to
 * validateInvoice: the same bill twice (Lakeside Promotions 5346 was re-dropped and approved a second
 * time; Contoso 1918 arrived under two vendor names with two different bank accounts), a bill
 * a receipt already shows as paid (both Tailspin News invoices), and a vendor whose bank
 * details changed. FIN-P runs this after extraction, against the summaries already stored,
 * and before anything is approved. Matching is exact — a key or an exact amount — never
 * "similar": wrongly blocking a vendor's payment is a cost too. */

var PAYMENT_KINDS = { receipt: true, payment_confirmation: true };

/**
 * Bank details are only as trustworthy as the document that carried them. A row someone held,
 * or rejected, has not had its bank details accepted by anybody, so it is no baseline; one that
 * was approved, by a person or automatically, is. A prior given with no review_state (an older
 * caller) is taken as before.
 */
var TRUSTED_STATES = { auto_approved: true, approved: true };
function bankTrusted(p) { return !p || p.review_state === undefined || p.review_state === null || !!TRUSTED_STATES[String(p.review_state)]; }

/**
 * A summary's key, recomputed from its vendor and number when they are stored. Keys written
 * by an earlier version of invoiceKey stay on old rows: Litware's receipt was stored as
 * 'litware|INV100245' before prefixes were stripped repeatedly, and its invoice never
 * matched it. Comparing recomputed keys makes a fix to the key apply to rows on file too.
 */
function summaryKey(s) {
  return (s && invoiceKey(s.vendor_name, s.invoice_number)) || (s && s.invoice_key) || null;
}
function summaryPaidKeys(s) {
  var nums = s && Array.isArray(s.paid_invoice_numbers) ? s.paid_invoice_numbers : null;
  if (nums) { return nums.map(function (n) { return invoiceKey(s.vendor_name, n); }).filter(Boolean); }
  return (s && s.paid_invoice_keys) || [];
}

function keyNumber(key) { var k = String(key || ''); var i = k.indexOf('|'); return i === -1 ? '' : k.slice(i + 1); }
function keyVendor(key) { var k = String(key || ''); var i = k.indexOf('|'); return i === -1 ? '' : k.slice(0, i); }

/**
 * The same bill under a number that reads differently: a re-scan where the recogniser took an
 * O for a 0, or a copy whose number was misread or left off. An exact match on vendor and
 * number is DUPLICATE_INVOICE; this is the near miss, held as POSSIBLE_DUPLICATE for a person.
 * Same vendor, same currency and same total, and then either the same invoice date or a number
 * that matches once look-alike characters are folded together. A monthly subscription repeats
 * its amount but not its date or its number, so it is not caught.
 */
function nearDuplicate(c, s, key, sKey) {
  if (!keyVendor(key) || keyVendor(key) !== keyVendor(sKey)) { return false; }
  if (!c.currency || c.currency !== s.currency || typeof c.total !== 'number' || typeof s.total !== 'number') { return false; }
  if (Math.abs(c.total - s.total) > MONEY_TOLERANCE || c.total === 0) { return false; }
  var sameDate = !!c.invoice_date && c.invoice_date === s.invoice_date;
  var a = keyNumber(key), b = keyNumber(sKey);
  var sameNumberFolded = !!a && !!b && foldLookalikes(a) === foldLookalikes(b);
  return sameDate || sameNumberFolded;
}

/**
 * @param current  this document's summary, as WF-I shaped it
 * @param priors   [{ drive_item_id, file_name, summary, review_state }] already on file — other
 *                 documents only; rows for the same drive_item_id (a re-run of this file) are ignored
 * @param selfId   this document's drive_item_id
 * @returns { duplicates: [file names], paid_by: file name | null, bank_changed_from: file name | null,
 *            bank_new: boolean, payments, credits, paid_amount, credited_amount, balance_owed,
 *            credit_for, open_invoices, net_owed }
 *
 * WHAT IS STILL OWED. Receipts and credit notes on file against this invoice are added up in
 * its currency: payments and credits list each one with its amount, and balance_owed is what
 * is left (null when an amount is missing or in another currency, so it cannot be worked out).
 * For a credit note, credit_for is the invoices it names, or open_invoices the vendor's unpaid
 * ones when it names none, and net_owed what those come to after the credit.
 */
function priorFindings(current, priors, selfId) {
  var c = current || {};
  var key = summaryKey(c);
  var kind = String(c.document_kind || 'invoice');
  // A row taken out of the queue (a test copy) is not on file: it never counts as a duplicate or a payment.
  // Nor is a PDF of several documents: its parts are, once it is split, and part 1 would otherwise
  // always be a duplicate of the PDF it came from.
  var others = (priors || []).filter(function (p) {
    return p && p.summary && p.drive_item_id !== selfId && p.review_state !== 'withdrawn' && !(p.summary.several_documents > 1);
  });
  var out = { duplicates: [], possible_duplicates: [], paid_by: null, bank_changed_from: null, bank_new: false, vendor_new: false,
    payments: [], credits: [], paid_amount: null, credited_amount: null, balance_owed: null,
    credit_for: [], open_invoices: [], net_owed: null };
  if (!key) { return out; }

  // An amount in this document's currency, or null when it cannot be compared.
  var sameMoney = function (s) {
    return s && typeof s.total === 'number' && s.currency && s.currency === c.currency ? Math.abs(s.total) : null;
  };
  var names = function (s) { return summaryKey(s) === key || summaryPaidKeys(s).indexOf(key) !== -1; };

  if (kind === 'credit_note') {
    var vendorKey = keyVendor(key);
    var invoices = others.filter(function (p) {
      var k = String(p.summary.document_kind || 'invoice');
      return !PAYMENT_KINDS[k] && k !== 'credit_note' && keyVendor(summaryKey(p.summary)) === vendorKey;
    });
    var credited = summaryPaidKeys(c);
    var linked = invoices.filter(function (p) { return credited.indexOf(summaryKey(p.summary)) !== -1; });
    var open = linked.length ? [] : invoices.filter(function (p) {
      var pk = summaryKey(p.summary);
      var settled = others.some(function (q) { return PAYMENT_KINDS[String(q.summary.document_kind)] && (summaryKey(q.summary) === pk || summaryPaidKeys(q.summary).indexOf(pk) !== -1); });
      return p.summary.payable !== false && p.review_state !== 'rejected' && !settled;
    });
    var against = linked.length ? linked : open;
    var row = function (p) { return { file: p.file_name || p.drive_item_id, invoice_number: p.summary.invoice_number || null, total: sameMoney(p.summary) }; };
    out.credit_for = linked.map(row);
    out.open_invoices = open.slice(0, 10).map(row);
    var owed = against.map(function (p) { return sameMoney(p.summary); });
    if (against.length && typeof c.total === 'number' && owed.every(function (n) { return n !== null; })) {
      out.net_owed = round2(owed.reduce(function (a, b) { return a + b; }, 0) - Math.abs(c.total));
    }
  }

  if (!PAYMENT_KINDS[kind] && kind !== 'credit_note') {
    var amountKey = keyNumber(key) && c.currency && typeof c.total === 'number'
      ? keyNumber(key) + '|' + c.currency + '|' + c.total : null;
    others.forEach(function (p) {
      var s = p.summary;
      var sKind = String(s.document_kind || 'invoice');
      if (PAYMENT_KINDS[sKind]) {
        if (names(s)) {
          if (!out.paid_by) { out.paid_by = p.file_name || p.drive_item_id; }
          out.payments.push({ file: p.file_name || p.drive_item_id, amount: sameMoney(s) });
        }
        return;
      }
      if (sKind === 'credit_note') {
        if (summaryPaidKeys(s).indexOf(key) !== -1) { out.credits.push({ file: p.file_name || p.drive_item_id, amount: sameMoney(s) }); }
        return;
      }
      var sKey = summaryKey(s);
      var pAmount = keyNumber(sKey) && s.currency && typeof s.total === 'number'
        ? keyNumber(sKey) + '|' + s.currency + '|' + s.total : null;
      if (sKey === key || (amountKey && pAmount === amountKey)) {
        out.duplicates.push(p.file_name || p.drive_item_id);
      } else if (nearDuplicate(c, s, key, sKey)) {
        out.possible_duplicates.push(p.file_name || p.drive_item_id);
      }
    });
  }

  var sum = function (list) {
    return list.every(function (x) { return x.amount !== null; })
      ? round2(list.reduce(function (a, x) { return a + x.amount; }, 0)) : null;
  };
  if (out.payments.length) { out.paid_amount = sum(out.payments); }
  if (out.credits.length) { out.credited_amount = sum(out.credits); }
  if ((out.payments.length || out.credits.length) && typeof c.total === 'number'
      && (!out.payments.length || out.paid_amount !== null) && (!out.credits.length || out.credited_amount !== null)) {
    out.balance_owed = round2(Math.abs(c.total) - (out.paid_amount || 0) - (out.credited_amount || 0));
  }

  // Bank details: checked against every approved document from the same vendor that printed
  // any. Invoices that print none are not a change — most SaaS bills are paid by card.
  //   - none approved yet: these are the vendor's first bank details, and nobody has confirmed
  //     them. A vendor's first invoice with bank details used to auto-approve; on a bill that
  //     is how a fraudulent account gets paid. Held when the document is a bill.
  //   - approved ones exist, none with these details: the details changed.
  // Invoice dates do not order this: a backdated arrival is compared like any other.
  if (c.bank_ref) {
    var vendor = keyVendor(key);
    var known = others.filter(function (p) {
      return keyVendor(summaryKey(p.summary)) === vendor && p.summary.bank_ref && bankTrusted(p);
    });
    if (!known.length) {
      out.bank_new = c.payable !== false;
    } else if (!known.some(function (p) { return p.summary.bank_ref === c.bank_ref; })) {
      known.sort(function (a, b) { return String(b.summary.invoice_date || '').localeCompare(String(a.summary.invoice_date || '')); });
      out.bank_changed_from = known[0].file_name || known[0].drive_item_id;
    }
  }
  // A vendor nobody has approved anything from. Without this, a made-up bill from a made-up
  // vendor that adds up, prints no bank details and is under the limit was approved with no
  // person ever seeing it. The first bill from each vendor waits for a person; once one is
  // approved the vendor's later bills flow as before. Covered already when it is held for bank details.
  if (c.payable !== false && !PAYMENT_KINDS[kind] && kind !== 'credit_note' && !out.bank_new) {
    var vendorNow = keyVendor(key);
    out.vendor_new = vendorNow !== '' && !others.some(function (p) {
      return keyVendor(summaryKey(p.summary)) === vendorNow && p.review_state !== 'rejected' && bankTrusted(p);
    });
  }
  return out;
}

/**
 * Fold priorFindings into an invoice record as WF-I shaped it: each finding is an error
 * that holds the document for a person, and the summary carries what was found so the
 * portal can show it. Returns a new record; the input is not modified.
 */
function applyPriorFindings(record, priors, selfId, opts) {
  var r = JSON.parse(JSON.stringify(record || {}));
  r.summary = r.summary || {};
  r.validation = r.validation || {};
  var errors = r.validation.errors = r.validation.errors || [];
  // Runs twice per invoice (again once it is on file): never add the same error again.
  var addError = function (e) { if (!errors.some(function (x) { return x && x.code === e.code && x.message === e.message; })) { errors.push(e); } };
  var f = priorFindings(r.summary, priors, selfId);

  if (f.duplicates.length) {
    addError({ field: 'invoice_number', code: 'DUPLICATE_INVOICE', value: String(r.summary.invoice_number || ''),
      message: 'Already on file as ' + f.duplicates.join(', ') + ' — do not pay twice' });
  } else if (f.possible_duplicates.length) {
    addError({ field: 'invoice_number', code: 'POSSIBLE_DUPLICATE', value: String(r.summary.invoice_number || ''),
      message: 'Same vendor and amount as ' + f.possible_duplicates.join(', ')
        + ' with a number that reads differently — check it is not the same bill' });
  }
  // Paid, part paid, or credited. Whatever is on file against this invoice, it is held: paying
  // the printed total would pay twice, or pay what was credited. What changes is what the
  // person is told: a receipt below the total is a part payment with a balance, not "paid".
  var cur = r.summary.currency ? ' ' + r.summary.currency : '';
  var settledOnFile = f.balance_owed !== null && f.balance_owed <= MONEY_TOLERANCE;
  var files = function (list) { return list.map(function (x) { return x.file; }).join(', '); };
  if (f.paid_by && (settledOnFile || f.balance_owed === null)) {
    addError({ field: 'invoice_number', code: 'ALREADY_PAID', value: String(r.summary.invoice_number || ''),
      message: 'A receipt for this invoice is already on file (' + files(f.payments) + ')'
        + (f.credits.length ? ', and a credit note (' + files(f.credits) + ')' : '') });
  } else if (f.paid_by) {
    addError({ field: 'invoice_number', code: 'PARTLY_PAID', value: String(f.balance_owed),
      message: 'Partly paid: ' + f.paid_amount + cur + ' paid by ' + files(f.payments)
        + (f.credits.length ? ' and ' + f.credited_amount + cur + ' credited by ' + files(f.credits) : '')
        + '; ' + f.balance_owed + cur + ' of ' + Math.abs(r.summary.total) + cur + ' is still owed' });
  } else if (f.credits.length) {
    addError({ field: 'invoice_number', code: 'CREDIT_NOTE_ON_FILE', value: String(f.balance_owed),
      message: 'A credit note is on file against this invoice (' + files(f.credits) + ')'
        + (f.balance_owed !== null ? '; net to pay ' + f.balance_owed + cur : ' — check the net amount before paying') });
  }
  // A credit note is not paid, so it is not held for this; it says what it applies to.
  var warnings = r.validation.warnings = r.validation.warnings || [];
  if (f.credit_for.length || f.open_invoices.length) {
    var list = f.credit_for.length ? f.credit_for : f.open_invoices;
    warnings.push({ field: 'credit_for', message: (f.credit_for.length ? 'Credits ' : 'Not linked to an invoice; open invoices from this vendor: ')
      + list.map(function (x) { return (x.invoice_number || x.file) + (x.total !== null ? ' (' + x.total + cur + ')' : ''); }).join(', ')
      + (f.net_owed !== null ? '. Net owed after this credit: ' + f.net_owed + cur : '') });
  }
  if (f.bank_changed_from) {
    addError({ field: 'bank_details', code: 'BANK_DETAILS_CHANGED',
      message: 'Bank details differ from ' + f.bank_changed_from + ' — confirm with the vendor on a known number before paying' });
  }
  if (f.bank_new) {
    addError({ field: 'bank_details', code: 'NEW_BANK_DETAILS',
      message: 'First bank details on file for ' + (r.summary.vendor_name || 'this vendor')
        + ' — confirm them with the vendor on a known number before paying' });
  }
  // Backfills re-check history: a vendor's first bill approved long ago is not re-held.
  if (f.vendor_new && !(opts && opts.history)) {
    addError({ field: 'vendor_name', code: 'NEW_VENDOR',
      message: 'First bill from ' + (r.summary.vendor_name || 'this vendor')
        + ' — nothing from them has been approved yet, so a person checks the vendor is real before it is paid' });
  }
  r.summary.prior_findings = f;
  // Which of the checks against what is on file ran, in the same one-letter form as the read's
  // own checks. Without a vendor and number there is nothing to match on, so then none ran.
  var checks = r.validation.checks = r.validation.checks && typeof r.validation.checks === 'object' ? r.validation.checks : {};
  var heldBy = function (codes) { return errors.some(function (e) { return codes.indexOf(e.code) !== -1; }) ? 'f' : 'p'; };
  var kindNow = String(r.summary.document_kind || 'invoice');
  if (summaryKey(r.summary) && !PAYMENT_KINDS[kindNow] && kindNow !== 'credit_note') {
    checks.duplicate = heldBy(['DUPLICATE_INVOICE', 'POSSIBLE_DUPLICATE']);
    checks.paid = heldBy(['ALREADY_PAID', 'PARTLY_PAID', 'CREDIT_NOTE_ON_FILE']);
  }
  if (summaryKey(r.summary) && r.summary.bank_ref) { checks.bank = heldBy(['BANK_DETAILS_CHANGED', 'NEW_BANK_DETAILS']); }
  var heldFor = { DUPLICATE_INVOICE: 1, POSSIBLE_DUPLICATE: 1, ALREADY_PAID: 1, PARTLY_PAID: 1, CREDIT_NOTE_ON_FILE: 1, BANK_DETAILS_CHANGED: 1, NEW_BANK_DETAILS: 1, NEW_VENDOR: 1 };
  if (errors.some(function (e) { return heldFor[e.code]; })) {
    r.review_state = 'pending';
    r.summary.route = 'needs_review';
    // A finding against what is on file is the reason a person sees first: it is the one
    // that costs money if missed.
    r.validation.review_reason = (errors.filter(function (e) { return heldFor[e.code]; })[0] || errors[0]).message;
  }
  return r;
}

/* ---------------------------------------------------------------------------------------
 * NetSuite: the purchase order and the vendor master (FIN-NS).
 *
 * FIN-NS runs two read-only SuiteQL queries for an invoice: the purchase order its PO number
 * names, line by line, and the vendors whose name shares the invoice vendor's longest word.
 * It decides nothing; these do, so the rules have tests like every other.
 *
 * Fails closed: when NetSuite could not be asked, the invoice is held saying so, never passed
 * as if the checks had run. An invoice with no PO number printed is not held for that alone
 * (many bills, subscriptions say, have none); the vendor is still checked.
 * ------------------------------------------------------------------------------------- */

/** NetSuite PO statuses that cannot be billed against. */
var PO_UNBILLABLE = /closed|fully billed|rejected|cancel|pending supervisor approval/i;

/** The findings that hold an invoice, beside the ones against what is on file. */
var NETSUITE_MODES = ['hold', 'warn', 'off'];
var NETSUITE_HOLDS = { NETSUITE_UNAVAILABLE: 1, VENDOR_NOT_IN_NETSUITE: 1, VENDOR_INACTIVE_IN_NETSUITE: 1,
  PO_NOT_FOUND: 1, PO_VENDOR_MISMATCH: 1, PO_NOT_OPEN: 1, PO_CURRENCY_MISMATCH: 1, PO_AMOUNT_EXCEEDED: 1 };

/** The SuiteQL text for a value: single quotes doubled, at most 100 characters. */
function suiteqlText(v) {
  return String(v === null || v === undefined ? '' : v).slice(0, 100).replace(/'/g, "''");
}

/**
 * What FIN-NS should ask NetSuite for this invoice. The PO number is matched exactly as
 * NetSuite keeps it (tranid), after the usual prefixes ("PO", "PO#", "No.") are taken off;
 * the vendor by its longest word, then decided here by companyKey. A query with nothing to
 * look for asks for nothing (WHERE 1 = 0), so the workflow needs no branches.
 */
function netsuiteQueries(summaryJson, fieldsJson) {
  var s = summaryJson, f = fieldsJson;
  if (typeof s === 'string') { try { s = JSON.parse(s); } catch (e) { s = null; } }
  if (typeof f === 'string') { try { f = JSON.parse(f); } catch (e) { f = null; } }
  s = s && typeof s === 'object' ? s : {};
  f = f && typeof f === 'object' ? f : {};
  var poField = f[INVOICE_FIELDS.po_number];
  var po = poField && typeof poField === 'object' ? poField.v : poField;
  po = po === null || po === undefined ? '' : String(po).trim().replace(/^(?:purchase\s*order|p\.?\s*o\.?)\s*(?:no\.?|number|#)?\s*[:#\-]?\s*/i, '');
  var vendor = String(s.vendor_name || '').trim();
  var words = companyKeyWords(vendor);
  var word = words.sort(function (a, b) { return b.length - a.length; })[0] || '';
  var poSql = po
    ? "SELECT t.id, t.tranid, BUILTIN.DF(t.status) AS status, t.entity AS vendor_id, BUILTIN.DF(t.entity) AS vendor, c.symbol AS currency, "
      + "t.foreigntotal, tl.linesequencenumber AS line, tl.mainline, BUILTIN.DF(tl.item) AS item, tl.memo, tl.quantity, tl.rate, "
      + "tl.foreignamount AS amount, tl.quantitybilled FROM transaction t JOIN transactionline tl ON tl.transaction = t.id "
      + "LEFT JOIN currency c ON c.id = t.currency WHERE t.type = 'PurchOrd' AND tl.taxline = 'F' AND UPPER(t.tranid) = UPPER('" + suiteqlText(po) + "') "
      + "ORDER BY t.id, tl.linesequencenumber"
    : "SELECT t.id FROM transaction t WHERE 1 = 0";
  var vendorSql = word.length >= 3
    ? "SELECT v.id, v.entityid, v.companyname, v.isinactive, c.symbol AS currency, BUILTIN.DF(v.terms) AS terms FROM vendor v "
      + "LEFT JOIN currency c ON c.id = v.currency WHERE UPPER(v.companyname) LIKE '%" + suiteqlText(word.toUpperCase()) + "%' "
      + "OR UPPER(v.entityid) LIKE '%" + suiteqlText(word.toUpperCase()) + "%'"
    : "SELECT v.id FROM vendor v WHERE 1 = 0";
  // Empty strings, never null: a Tray jsonpath to null does not resolve.
  return { po_number: po || '', vendor_name: vendor || '', po_sql: poSql, vendor_sql: vendorSql };
}

/** The words of a company name that identify it: legal suffixes and short words left out. */
function companyKeyWords(name) {
  return String(name || '').toLowerCase().replace(/&/g, ' ')
    .replace(/\b(inc|incorporated|ltd|limited|llc|plc|corp|corporation|co|gmbh|sa|bv|pty|the|and|of)\b\.?/g, ' ')
    .split(/[^a-z0-9]+/).filter(function (w) { return w.length >= 3; });
}

/** Rows as SuiteQL returns them (an array, or { items }). */
function suiteqlRows(v) {
  if (Array.isArray(v)) { return v; }
  if (v && Array.isArray(v.items)) { return v.items; }
  return [];
}

/**
 * The purchase order and vendor as NetSuite has them, from FIN-NS's rows: compact, for the
 * record (a data-table cell) and the review app's NetSuite panel.
 */
function netsuiteSnapshot(ns, vendorName) {
  var poRows = suiteqlRows(ns && ns.po_rows);
  var po = null;
  if (poRows.length) {
    var first = poRows[0];
    var lines = poRows.filter(function (r) { return String(r.id) === String(first.id) && r.mainline !== 'T'; });
    var amount = function (l) { return Math.abs(parseMoney(l.amount) || 0); };
    var billed = function (l) { return Math.round(Math.abs(parseMoney(l.quantitybilled) || 0) * Math.abs(parseMoney(l.rate) || 0) * 100) / 100; };
    var total = lines.reduce(function (a, l) { return a + amount(l); }, 0);
    var billedSum = lines.reduce(function (a, l) { return a + Math.min(billed(l), amount(l)); }, 0);
    po = {
      id: String(first.id), number: String(first.tranid || ''), status: String(first.status || '').replace(/^Purchase Order\s*:\s*/i, ''),
      vendor_id: first.vendor_id === undefined ? null : String(first.vendor_id), vendor: first.vendor || null,
      currency: first.currency || null,
      total: Math.round(total * 100) / 100, billed: Math.round(billedSum * 100) / 100,
      remaining: Math.round((total - billedSum) * 100) / 100,
      // [item, memo, quantity, rate, amount, quantity billed, PO line number]; ten at most, said when cut.
      lines: lines.slice(0, 10).map(function (l) {
        return [String(l.item || '').slice(0, 60), String(l.memo || '').slice(0, 60), parseMoney(l.quantity), parseMoney(l.rate), amount(l), parseMoney(l.quantitybilled),
          l.line === undefined || l.line === null || l.line === '' ? null : parseInt(l.line, 10)];
      }),
      lines_total: lines.length,
      also: poRows.some(function (r) { return String(r.id) !== String(first.id); })
    };
  }
  var want = companyKey(vendorName);
  var vendors = suiteqlRows(ns && ns.vendor_rows);
  var match = want ? vendors.filter(function (v) { return companyKey(v.companyname) === want || companyKey(v.entityid) === want; })[0] : null;
  // The PO's own vendor counts as a match: NetSuite may hold a vendor under a longer name.
  if (!match && po && po.vendor_id && companyKey(po.vendor) === want) { match = { id: po.vendor_id, companyname: po.vendor }; }
  var vendor = match ? {
    id: String(match.id), name: match.companyname || match.entityid || null, currency: match.currency || null,
    terms: match.terms || null, inactive: match.isinactive === 'T' || match.isinactive === true
  } : null;
  return { po_number: (ns && ns.po_number) || null, po: po, vendor: vendor };
}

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

function applyNetsuiteFindings(record, ns, fields) {
  var r = JSON.parse(JSON.stringify(record || {}));
  r.summary = r.summary || {};
  r.validation = r.validation || {};
  var errors = r.validation.errors = r.validation.errors || [];
  var checks = r.validation.checks = r.validation.checks && typeof r.validation.checks === 'object' ? r.validation.checks : {};
  if (ns && ns.disabled) { return r; }
  // The Rules page may turn the NetSuite checks off, or to warnings (WF-I keeps the mode on the record).
  var mode = r.validation.netsuite_mode === 'off' || r.validation.netsuite_mode === 'warn' ? r.validation.netsuite_mode : 'hold';
  if (mode === 'off') { delete checks.erp_vendor; delete checks.po; return r; }
  var kind = String(r.summary.document_kind || 'invoice');
  if (kind !== 'invoice') { return r; }
  var hold = function (code, field, message, value) {
    var e = { field: field, code: code, message: message };
    if (value !== undefined && value !== null) { e.value = String(value); }
    errors.push(e);
  };
  if (!ns || ns.error) {
    hold('NETSUITE_UNAVAILABLE', 'po_number', 'Could not check this invoice against NetSuite'
      + (ns && ns.error ? ' (' + String(ns.error).slice(0, 120) + ')' : '') + ' — check the PO and vendor there before paying');
    checks.erp_vendor = 'f';
  } else {
    var f = fields && typeof fields === 'object' ? fields : {};
    var fv = function (k) { var e = f[INVOICE_FIELDS[k]]; return e && typeof e === 'object' ? e.v : e; };
    var snap = netsuiteSnapshot(ns, r.summary.vendor_name);
    r.validation.netsuite = snap;
    var vendorName = r.summary.vendor_name || 'the vendor';

    if (!snap.vendor) {
      hold('VENDOR_NOT_IN_NETSUITE', 'vendor_name', vendorName + ' is not a vendor in NetSuite — set the vendor up there, or check who sent this', r.summary.vendor_name);
    } else if (snap.vendor.inactive) {
      hold('VENDOR_INACTIVE_IN_NETSUITE', 'vendor_name', snap.vendor.name + ' is inactive in NetSuite — check it should still be paid', snap.vendor.name);
    }
    checks.erp_vendor = snap.vendor && !snap.vendor.inactive ? 'p' : 'f';

    if (ns.po_number) {
      var po = snap.po, before = errors.length;
      if (!po) {
        hold('PO_NOT_FOUND', 'po_number', 'PO ' + ns.po_number + ' is not a purchase order in NetSuite', ns.po_number);
      } else {
        if (companyKey(po.vendor) !== companyKey(r.summary.vendor_name) && !(snap.vendor && snap.vendor.id === po.vendor_id)) {
          hold('PO_VENDOR_MISMATCH', 'po_number', 'PO ' + po.number + ' is with ' + (po.vendor || 'another vendor') + ', not ' + vendorName, po.number);
        }
        if (PO_UNBILLABLE.test(po.status)) {
          hold('PO_NOT_OPEN', 'po_number', 'PO ' + po.number + ' is ' + po.status + ' in NetSuite — nothing more can be billed against it', po.number);
        }
        var cur = r.summary.currency ? String(r.summary.currency).toUpperCase() : null;
        if (cur && po.currency && cur !== String(po.currency).toUpperCase()) {
          hold('PO_CURRENCY_MISMATCH', 'currency', 'Invoice is in ' + cur + ' but PO ' + po.number + ' is in ' + po.currency, cur);
        }
        // Against the PO's net amount: before tax, so the subtotal when one is printed.
        var net = parseMoney(fv('subtotal'));
        if (net === null) { net = typeof r.summary.total === 'number' ? r.summary.total : parseMoney(fv('total')); }
        if (net !== null && net > po.remaining + MONEY_TOLERANCE) {
          hold('PO_AMOUNT_EXCEEDED', 'total', 'Invoice net ' + net + (cur ? ' ' + cur : '') + ' is more than the ' + po.remaining
            + ' still to bill on PO ' + po.number + ' (' + po.total + ' ordered, ' + po.billed + ' billed)', net);
        }
      }
      checks.po = errors.length > before ? 'f' : 'p';
    }
  }
  if (mode === 'warn') {
    // Each NetSuite finding becomes a warning: shown on the invoice, holding nothing.
    var warns = r.validation.warnings = Array.isArray(r.validation.warnings) ? r.validation.warnings : [];
    r.validation.errors = errors.filter(function (e) {
      if (!NETSUITE_HOLDS[e.code]) { return true; }
      warns.push({ field: e.field, code: e.code, message: e.message + ' (a warning only, set on the Rules page)' });
      return false;
    });
    if (checks.erp_vendor === 'f') { checks.erp_vendor = 'w'; }
    if (checks.po === 'f') { checks.po = 'w'; }
    return r;
  }
  var held = errors.filter(function (e) { return NETSUITE_HOLDS[e.code]; });
  if (held.length) {
    var already = r.review_state === 'pending' && r.validation.review_reason;
    r.review_state = 'pending';
    r.summary.route = 'needs_review';
    if (!already) { r.validation.review_reason = held[0].message; }
  }
  return r;
}

/* ---------------------------------------------------------------------------------------
 * NetSuite: the vendor bill for an approved invoice (FIN-NSB).
 *
 * When an invoice is approved, FIN-NSB turns its purchase order into a vendor bill in NetSuite
 * (POST purchaseOrder/<id>/!transform/vendorBill), so the bill is linked to the PO and the PO
 * shows what is billed. The bill carries the invoice number, dates and an external id made
 * from the PDF's id, which is how a second attempt finds the first bill instead of making
 * another: FIN-NSB asks for a bill with that external id before posting, and again after.
 *
 * What is posted:
 *  - the invoice's net equals what is left to bill on the PO: every open line, as NetSuite has it;
 *  - less, and the PO has one open line: that line, its quantity cut to net / rate;
 *  - less, and the invoice has one line per open PO line: each PO line at that line's amount;
 *  - otherwise nothing, saying why, for someone to enter in NetSuite.
 * An invoice with no PO in NetSuite is not posted (a bill without a PO needs an expense
 * account, which is a decision for the customer's finance team).
 * ------------------------------------------------------------------------------------- */

/** The external id of the bill for an invoice: one PDF, one bill. */
function netsuiteBillExternalId(driveItemId) {
  return 'helix-' + String(driveItemId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
}

/**
 * The newest data-table row for an invoice, from one or more list_rows pages (elements), as
 * { row_id, drive_item_id, file_name, review_state, summary, fields, validation, validation_json }.
 */
function invoiceRowFor(driveItemId, pages) {
  var best = null, bestAt = -1, bestId = -1;
  (pages || []).forEach(function (page) {
    var list = Array.isArray(page) ? page : (page && typeof page === 'object' ? Object.keys(page).map(function (k) { return page[k]; }) : []);
    list.forEach(function (r) {
      var p = (r && r.properties) || {};
      if (String(p['9WE8YL-EPJAO3'] || '') !== String(driveItemId)) { return; }
      var at = Date.parse(p['W2WWD3-ZPLB2B'] || '') || 0, id = parseInt(r.id, 10) || 0;
      if (at > bestAt || (at === bestAt && id > bestId)) { best = r; bestAt = at; bestId = id; }
    });
  });
  if (!best) { return null; }
  var p = best.properties || {};
  var parse = function (v) { if (v && typeof v === 'object') { return v; } try { return JSON.parse(v); } catch (e) { return null; } };
  return {
    row_id: String(best.id), drive_item_id: String(driveItemId), file_name: p['WWO2NY-WRVEGO'] || '',
    review_state: p['NGVEEZ-QZYAXK'] || '', summary: parse(p['MYO6LG-5WW64X']) || {}, fields: parse(p['KA4QOA-PX5KWB']) || {},
    validation: parse(p['OZLW2E-6OGXGW']) || {}
  };
}

/**
 * What FIN-NSB should post for an invoice row (from invoiceRowFor). Always returns check_sql,
 * the query for a bill already made for it; post: false with reason when nothing is to be posted.
 */
function netsuiteBillPlan(row) {
  var none = function (reason) {
    return { post: false, reason: reason, external_id: row ? netsuiteBillExternalId(row.drive_item_id) : '',
      check_sql: row ? netsuiteBillCheckSql(row.drive_item_id) : 'SELECT t.id FROM transaction t WHERE 1 = 0',
      endpoint: '', body: {}, row_id: row ? row.row_id : '', po_number: '' };
  };
  if (!row) { return none('The invoice is not on file'); }
  var s = row.summary || {}, v = row.validation || {};
  // A person's approval (FIN-API) or the pipeline's (FIN-P, auto_approved: nothing held it and it is
  // within the limits). Until 2026-12-11 only the first made a bill, so a clean PO invoice approved
  // automatically never reached NetSuite.
  if (row.review_state !== 'approved' && row.review_state !== 'auto_approved') { return none('The invoice is not approved'); }
  if (s.payable === false || String(s.document_kind || 'invoice') !== 'invoice') { return none('This document is not a bill to pay'); }
  var ns = v.netsuite || null;
  var po = ns && ns.po;
  if (!po || !po.id) {
    return none(ns && ns.po_number ? 'PO ' + ns.po_number + ' was not found in NetSuite, so no bill was made: enter it in NetSuite'
      : 'No purchase order on this invoice, so no bill was made: enter it in NetSuite');
  }
  var f = row.fields || {};
  var fv = function (k) { var e = f[INVOICE_FIELDS[k]]; return e && typeof e === 'object' ? e.v : e; };
  // Fail closed on currency: the bill takes the PO's currency, so a USD invoice on a DKK PO would be
  // billed as DKK at the invoice's number (2026-12-11, approved past PO_CURRENCY_MISMATCH).
  var invCur = String(s.currency || fv('currency') || '').trim().toUpperCase(), poCur = String(po.currency || '').trim().toUpperCase();
  if (invCur && poCur && invCur !== poCur) {
    return none('The invoice is in ' + invCur + ' but PO ' + (po.number || ns.po_number) + ' is in ' + poCur
      + ', so no bill was made: correct the PO or enter the bill in NetSuite');
  }
  var net = parseMoney(fv('subtotal'));
  if (net === null) { net = typeof s.total === 'number' ? s.total : parseMoney(fv('total')); }
  if (net === null || net <= 0) { return none('The invoice has no amount to bill'); }
  net = Math.abs(net);
  if (net > po.remaining + MONEY_TOLERANCE) { return none('The invoice is more than is left to bill on PO ' + po.number + ': enter it in NetSuite'); }

  var open = (po.lines || []).filter(function (l) {
    return l && typeof l[2] === 'number' && (typeof l[5] !== 'number' || Math.abs(l[5]) < Math.abs(l[2]));
  });
  var items = null;
  if (Math.abs(net - po.remaining) > MONEY_TOLERANCE) {
    var lineFor = function (l, amount) {
      if (typeof l[6] !== 'number' || !l[3]) { return null; }
      return { orderLine: l[6], quantity: Math.round((amount / Math.abs(l[3])) * 100000) / 100000 };
    };
    var invLines = Array.isArray(f.line_items) ? f.line_items.filter(function (l) { return l && typeof l.amount === 'number'; }) : [];
    if (open.length === 1) {
      items = [lineFor(open[0], net)];
    } else if (open.length > 1 && invLines.length === open.length && (po.lines_total || 0) <= (po.lines || []).length) {
      items = open.map(function (l, i) { return lineFor(l, Math.abs(invLines[i].amount)); });
    } else {
      return none('The invoice bills part of PO ' + po.number + ' across ' + open.length + ' lines: enter it in NetSuite');
    }
    if (items.some(function (x) { return !x; })) { return none('The PO lines could not be matched: enter the bill in NetSuite'); }
  }
  var body = { externalId: netsuiteBillExternalId(row.drive_item_id), memo: ('Approved in the invoice review app: ' + (row.file_name || '')).slice(0, 999) };
  if (s.invoice_number) { body.tranId = String(s.invoice_number).slice(0, 45); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(s.invoice_date || ''))) { body.tranDate = s.invoice_date; }
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(s.due_date || ''))) { body.dueDate = s.due_date; }
  if (items) { body.item = { items: items }; }
  return {
    post: true, reason: '', external_id: body.externalId, check_sql: netsuiteBillCheckSql(row.drive_item_id),
    endpoint: '/services/rest/record/v1/purchaseOrder/' + encodeURIComponent(po.id) + '/!transform/vendorBill',
    body: body, row_id: row.row_id, po_number: po.number
  };
}

/** The SuiteQL that finds the bill already made for an invoice. */
function netsuiteBillCheckSql(driveItemId) {
  return "SELECT t.id, t.tranid, t.transactionnumber, BUILTIN.DF(t.status) AS status, t.foreigntotal FROM transaction t "
    + "WHERE t.type = 'VendBill' AND t.externalid = '" + suiteqlText(netsuiteBillExternalId(driveItemId)) + "'";
}

/** invoice_extractions' columns, by key, for archive files people can read. */
var EXTRACTION_COLUMNS = { '9WE8YL-EPJAO3': 'drive_item_id', 'WWO2NY-WRVEGO': 'file_name', 'NG682Y-L4NK5X': 'doc_type',
  'MYO6LG-5WW64X': 'summary_json', 'KA4QOA-PX5KWB': 'fields_json', 'OZLW2E-6OGXGW': 'validation_json',
  'NGVEEZ-QZYAXK': 'review_state', 'W2WWD3-ZPLB2B': 'processed_at' };
var RETENTION_OPEN = { pending: 1, awaiting_approval: 1, '': 1 };

/* ---- Keeping invoice_extractions small: archive after 90 days (C1/C3, 2026-12-11) ----------
 * A settled invoice's row is copied whole to SharePoint ("Invoice Archive/<year>/<drive item>-row<id>.json")
 * once its newest row is ARCHIVE_AFTER_DAYS old, and the row is then cut down to what the checks
 * against invoices on file and the learning read (listedRow): the summary, the fields a person
 * decided or corrected without their boxes and confidences, the line items, the decisions and the
 * rejection. fields_json gets _archived: <path>, which the app uses to load the rest on demand.
 * The row itself stays: deleting it would hide a paid invoice from the duplicate check. After
 * seven years an archived row is deleted, as before; its file is already written. */
var ARCHIVE_AFTER_DAYS = 90;
var ARCHIVE_KEEP_FIELD_KEYS = ['v', 'by', 'was', 'learned', 'ok'];

/** The cut-down fields_json and validation_json of a row archived to `path`. */
function slimArchivedRow(props, path) {
  var p = props || {};
  var f = null, val = null;
  try { f = p['KA4QOA-PX5KWB'] ? JSON.parse(p['KA4QOA-PX5KWB']) : null; } catch (e) { f = null; }
  try { val = p['OZLW2E-6OGXGW'] ? JSON.parse(p['OZLW2E-6OGXGW']) : null; } catch (e) { val = null; }
  var slimF = { _archived: path };
  if (f && typeof f === 'object' && !Array.isArray(f)) {
    Object.keys(f).forEach(function (k) {
      var x = f[k];
      if (k === 'line_items' || k === 'line_items_was') {
        if (Array.isArray(x)) { slimF[k] = x.slice(0, 60).map(function (l) { return { description: l && l.description, quantity: l && l.quantity, unit_price: l && l.unit_price, amount: l && l.amount }; }); }
      } else if (x && typeof x === 'object' && !Array.isArray(x)) {
        var keep = {};
        ARCHIVE_KEEP_FIELD_KEYS.forEach(function (q) { if (x[q] !== undefined) { keep[q] = x[q]; } });
        if (x.bb === 'human') { keep.bb = 'human'; }
        slimF[k] = keep;
      }
    });
  }
  var slimV = { _archived: path };
  if (val && typeof val === 'object') {
    ['decisions', 'rejection', 'approval', 'netsuite'].forEach(function (k) { if (val[k] !== undefined) { slimV[k] = val[k]; } });
    slimV.errors = (val.errors || []).map(function (e) { return { code: e && e.code, field: e && e.field }; }).slice(0, 50);
  }
  return { fields_json: JSON.stringify(slimF), validation_json: JSON.stringify(slimV) };
}

/** True when a row has been archived (its fields_json names its archive file). */
function isArchivedRow(props) {
  var raw = props && props['KA4QOA-PX5KWB'];
  return typeof raw === 'string' && raw.indexOf('"_archived"') !== -1;
}

/**
 * FIN-RETAIN, daily: what to archive and what to delete, from one page of invoice_extractions.
 * archive: settled invoices whose newest row is older than opts.days (default 90), not archived
 * yet, without an open rejection, oldest first, at most opts.limit rows (default 50).
 * expire: archived rows of invoices whose newest row is older than opts.years (default 7).
 * Returns { archive: [{ row_id, path, content, fields_json, validation_json }], expire: [row_id],
 * due, held_open, more } where more is true when the limit left due rows for the next run.
 */
function archivePlan(pages, now, opts) {
  var o = opts || {};
  var days = Number(o.days) > 0 ? Number(o.days) : ARCHIVE_AFTER_DAYS;
  var years = Number(o.years) > 0 ? Number(o.years) : 7;
  var cap = Number(o.limit) > 0 ? Number(o.limit) : 50;
  var t = now ? new Date(now) : new Date();
  var archiveBefore = new Date(t.getTime() - days * 864e5).toISOString();
  var expireBefore = new Date(Date.UTC(t.getUTCFullYear() - years, t.getUTCMonth(), t.getUTCDate())).toISOString();
  var byItem = {};
  (pages || []).forEach(function (page) {
    var list = Array.isArray(page) ? page : (page && typeof page === 'object' ? Object.keys(page).map(function (k) { return page[k]; }) : []);
    list.forEach(function (r) {
      var p = r && r.properties;
      if (!p || !p['9WE8YL-EPJAO3']) { return; }
      (byItem[String(p['9WE8YL-EPJAO3'])] = byItem[String(p['9WE8YL-EPJAO3'])] || []).push(r);
    });
  });
  var due = [], expire = [], heldOpen = 0;
  Object.keys(byItem).forEach(function (d) {
    var rows = byItem[d];
    var newest = rows.reduce(function (a, r) {
      var at = String(r.properties['W2WWD3-ZPLB2B'] || ''), aat = a ? String(a.properties['W2WWD3-ZPLB2B'] || '') : null;
      return !a || at > aat || (at === aat && Number(r.id) > Number(a.id)) ? r : a;
    }, null);
    var at = String(newest.properties['W2WWD3-ZPLB2B'] || '');
    if (!at || at >= archiveBefore) { return; }
    var openRejection = false;
    try {
      var vr = JSON.parse(newest.properties['OZLW2E-6OGXGW'] || '{}');
      openRejection = !!(vr && vr.rejection && vr.rejection.status === 'open');
    } catch (e) { openRejection = false; }
    if (RETENTION_OPEN[String(newest.properties['NGVEEZ-QZYAXK'] || '')] || openRejection) { heldOpen++; return; }
    rows.forEach(function (r) {
      if (!isArchivedRow(r.properties)) { due.push(r); }
      else if (at < expireBefore) { expire.push(String(r.id)); }
    });
  });
  due.sort(function (a, b) {
    var x = String(a.properties['W2WWD3-ZPLB2B'] || ''), z = String(b.properties['W2WWD3-ZPLB2B'] || '');
    return x < z ? -1 : x > z ? 1 : Number(a.id) - Number(b.id);
  });
  var archive = due.slice(0, cap).map(function (r) {
    var p = r.properties, named = { row_id: String(r.id), archived_at: t.toISOString() };
    Object.keys(EXTRACTION_COLUMNS).forEach(function (k) { if (p[k] !== undefined) { named[EXTRACTION_COLUMNS[k]] = p[k]; } });
    var year = String(p['W2WWD3-ZPLB2B'] || '').slice(0, 4) || 'undated';
    var safe = String(p['9WE8YL-EPJAO3']).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
    var path = 'Invoice Archive/' + year + '/' + safe + '-row' + r.id + '.json';
    var slim = slimArchivedRow(p, path);
    return { row_id: String(r.id), path: path, content: JSON.stringify(named), fields_json: slim.fields_json, validation_json: slim.validation_json };
  });
  return { archive: archive, expire: expire.slice(0, cap), due: due.length, held_open: heldOpen, more: due.length > cap || expire.length > cap };
}

/** An archive path the app may read: "Invoice Archive/<year or undated>/<id>-row<n>.json", nothing else. */
function isArchivePath(path) {
  return typeof path === 'string' && /^Invoice Archive\/(\d{4}|undated)\/[A-Za-z0-9_-]{1,80}-row\d{1,12}\.json$/.test(path);
}


/* ----- NetSuite intake (FIN-NSIN, added 2026-12-10) -----
 * Invoices that arrive on a NetSuite ticket: email capture makes a support case and files the
 * PDF in the File Cabinet (by default "Attachments Received", folder -10). FIN-NSIN asks NetSuite
 * for PDFs in the watched folders, takes each one it has not taken before into New Invoices, and
 * from there the ordinary pipeline reads it. The case it came on is carried as case_ref.
 * netsuite_intake columns: file_id, file_name, case_ref, message_id, drive_item_id, outcome, at, detail. */
var NETSUITE_INTAKE_COLUMNS = { file_id: 'ONL6LE-6EW84W', file_name: 'NDYPNR-RJPJ4L', case_ref: 'KR5KBQ-BXNKAY', message_id: 'KRWE88-A5ORAN',
  drive_item_id: 'P3OZ2K-WJJXNB', outcome: 'KAJLA2-X6ZWNV', at: 'KAGYJN-5KE5X6', detail: 'KOZ4VK-NV88B2' };
var NETSUITE_INTAKE_DEFAULTS = { folders: ['-10'], limit: 10, max_bytes: 20 * 1024 * 1024 };

/** The SuiteQL for PDFs in the watched folders, with the email (and its case) each came on when NetSuite knows it. */
function netsuiteIntakeSql(folders) {
  var ids = (Array.isArray(folders) && folders.length ? folders : NETSUITE_INTAKE_DEFAULTS.folders)
    .map(function (f) { return String(f).trim(); }).filter(function (f) { return /^-?\d{1,9}$/.test(f); });
  if (!ids.length) { ids = NETSUITE_INTAKE_DEFAULTS.folders.slice(); }
  return 'SELECT f.id AS file_id, f.name AS file_name, f.filesize AS file_size, f.folder AS folder, f.createddate AS created, '
    + 'MAX(mf.message) AS message_id, MAX(m.activity) AS activity_id, MAX(BUILTIN.DF(m.activity)) AS case_ref '
    + 'FROM file f LEFT JOIN messagefile mf ON mf.file = f.id LEFT JOIN message m ON m.id = mf.message '
    + "WHERE f.filetype = 'PDF' AND f.folder IN (" + ids.join(', ') + ') '
    + 'GROUP BY f.id, f.name, f.filesize, f.folder, f.createddate ORDER BY f.id';
}

/** The SharePoint name for a NetSuite file: "NS <id> - <name>.pdf", no reserved characters, at most 120 long. */
function netsuiteIntakeName(fileId, name) {
  var base = String(name || '').split(/[\\/]/).pop().replace(/["*:<>?|#%\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  var stem = base.replace(/\.pdf$/i, '').replace(/^\.+/, '').trim() || 'invoice';
  var head = 'NS ' + String(fileId) + ' - ';
  return head + stem.slice(0, 120 - head.length - 4).trim() + '.pdf';
}

/**
 * Which NetSuite files to take this run. rows: the SuiteQL items; taken: netsuite_intake list_rows
 * pages (elements). A file already in netsuite_intake, whatever its outcome, is never taken again,
 * so a file that failed is retried only when its row is removed. Oldest first, at most limit.
 * Returns { take: [{file_id, file_name, name, case_ref, message_id, file_size}], skipped: [{file_id, file_name, reason}], waiting }.
 */
function netsuiteIntakePlan(rows, taken, opts) {
  var o = opts || {};
  var cap = typeof o.limit === 'number' && o.limit > 0 ? o.limit : NETSUITE_INTAKE_DEFAULTS.limit;
  var max = typeof o.max_bytes === 'number' && o.max_bytes > 0 ? o.max_bytes : NETSUITE_INTAKE_DEFAULTS.max_bytes;
  var seen = {};
  (taken || []).forEach(function (page) {
    var list = Array.isArray(page) ? page : (page && typeof page === 'object' ? Object.keys(page).map(function (k) { return page[k]; }) : []);
    list.forEach(function (r) { var id = r && r.properties && r.properties[NETSUITE_INTAKE_COLUMNS.file_id]; if (id) { seen[String(id)] = true; } });
  });
  var fresh = [], skipped = [];
  (Array.isArray(rows) ? rows : []).forEach(function (r) {
    var id = r && r.file_id !== undefined && r.file_id !== null ? String(r.file_id) : '';
    if (!/^\d+$/.test(id) || seen[id]) { return; }
    seen[id] = true;
    var size = Number(r.file_size);
    if (size > max) { skipped.push({ file_id: id, file_name: String(r.file_name || ''), reason: 'Over ' + Math.round(max / 1048576) + ' MB' }); return; }
    fresh.push({ file_id: id, file_name: String(r.file_name || '').slice(0, 200), name: netsuiteIntakeName(id, r.file_name),
      case_ref: String(r.case_ref || '').slice(0, 200), message_id: r.message_id ? String(r.message_id) : '', file_size: isNaN(size) ? 0 : size });
  });
  fresh.sort(function (a, b) { return Number(a.file_id) - Number(b.file_id); });
  return { take: fresh.slice(0, cap), skipped: skipped, waiting: Math.max(0, fresh.length - cap) };
}

/**
 * The NetSuite RESTlet this build speaks to (netsuite/invoice-restlet). Its replies carry their
 * version; a different MAJOR version is refused, so a changed RESTlet cannot be half-understood.
 */
var NETSUITE_RESTLET_VERSION = '1.0.0';

/**
 * FIN-NSIN: the file's content, from whichever way it was fetched. reply: the RESTlet's get_file
 * reply (when netsuite_restlet_url is set); record: the SOAP file record (the fallback). Only a
 * PDF counts ("%PDF-" is "JVBERi0" in base64); anything else is refused with why.
 * Returns { ok, content, via, why }.
 */
function netsuiteFileContent(reply, record) {
  var r = reply && typeof reply === 'string' ? (function () { try { return JSON.parse(reply); } catch (e) { return { ok: false, error: 'The RESTlet did not reply with JSON' }; } })() : reply;
  var via = r ? 'restlet' : 'soap', c = '';
  if (r) {
    if (r.ok !== true) { return { ok: false, content: '', via: via, why: 'The RESTlet refused: ' + String(r.error || 'no reason given').slice(0, 300) }; }
    var want = NETSUITE_RESTLET_VERSION.split('.')[0], have = String(r.version || '').split('.')[0];
    if (have !== want) { return { ok: false, content: '', via: via, why: 'The RESTlet is version ' + (r.version || 'unknown') + '; this build needs ' + want + '.x. Deploy netsuite/invoice-restlet from this release.' }; }
    c = typeof r.content_base64 === 'string' ? r.content_base64 : '';
  } else if (record && typeof record === 'object') {
    c = typeof record.content === 'string' ? record.content : '';
  }
  c = c.replace(/\s+/g, '');
  if (!c) { return { ok: false, content: '', via: via, why: 'NetSuite gave no file content' }; }
  if (c.indexOf('JVBERi0') !== 0) { return { ok: false, content: '', via: via, why: 'NetSuite gave a file that is not a PDF' }; }
  return { ok: true, content: c, via: via, why: '' };
}

/** The netsuite_intake row for one file's outcome (taken / failed / skipped), as data-tables create_row properties. */
function netsuiteIntakeRow(item, outcome, driveItemId, detail, now) {
  var c = NETSUITE_INTAKE_COLUMNS, it = item || {};
  var v = { file_id: it.file_id, file_name: it.file_name, case_ref: it.case_ref, message_id: it.message_id,
    drive_item_id: driveItemId || '', outcome: outcome, at: now || new Date().toISOString(), detail: String(detail || '').slice(0, 1000) };
  return Object.keys(c).map(function (k) { return { key: c[k], value: String(v[k] === undefined || v[k] === null ? '' : v[k]) }; });
}

/* ----- Email intake (FIN-MAIL, added 2026-12-15) -----
 * Invoices that arrive by email. FIN-MAIL reads the watched mailbox folder, screens each new
 * message cheaply (a PDF attached, not an auto-reply, not our own mail), has the model say what
 * the email is, and routes it:
 *   take          the PDFs go to New Invoices, where the ordinary pipeline reads them
 *   not_invoices  a statement, remittance, reminder or other mail: filed, nothing taken
 *   check         unsure, or the model's answer was unusable: filed for a person, listed in the app
 * Nothing is dropped silently: every message gets a mail_intake row and is moved to a folder
 * that says what happened. The email itself (sender, subject, received) is kept on the row as
 * evidence for each file taken. Column ids differ per environment, so they come from the
 * Configuration value mail_intake_columns (a JSON map of the fields below to column ids). */
var MAIL_INTAKE_FIELDS = ['message_key', 'received_at', 'from_address', 'from_name', 'subject', 'route', 'kind',
  'confidence', 'files_json', 'folder', 'at', 'detail'];
var MAIL_INTAKE_DEFAULTS = { limit: 10, max_bytes: 20 * 1024 * 1024, min_confidence: 0.8, body_chars: 3000,
  folders: { take: 'AP Invoices/Processed', not_invoices: 'AP Invoices/Not invoices', check: 'AP Invoices/Check' } };
/** What the model may say an email is. Only these two put files into New Invoices. */
var MAIL_KINDS = { invoice: 'Invoice', credit_note: 'Credit note', statement: 'Statement of account',
  remittance: 'Remittance advice', reminder: 'Payment reminder or query', not_ap: 'Not for accounts payable' };
var MAIL_TAKE_KINDS = { invoice: true, credit_note: true };

/** The mail_intake column map: a JSON string or object of field -> column id. Every field must have one. */
function mailIntakeColumns(v) {
  var m = v;
  if (typeof m === 'string') { try { m = JSON.parse(m); } catch (e) { m = null; } }
  if (!m || typeof m !== 'object') { return null; }
  for (var i = 0; i < MAIL_INTAKE_FIELDS.length; i++) {
    if (typeof m[MAIL_INTAKE_FIELDS[i]] !== 'string' || !m[MAIL_INTAKE_FIELDS[i]]) { return null; }
  }
  return m;
}

/** A real PDF attachment (not an inline image), by type or name. */
function mailIsPdf(a) {
  if (!a || a.is_inline === true) { return false; }
  return /pdf/i.test(String(a.content_type || '')) || /\.pdf$/i.test(String(a.name || ''));
}

var MAIL_AUTO_REPLY = /^\s*(automatic reply|auto[- ]?reply|autoreply|out of (the )?office|undeliverable|delivery status notification|mail delivery (failed|subsystem)|returned mail)\b/i;

/**
 * The cheap screen, before any model is asked: { decision: 'classify' | 'skip', reason }.
 * own: addresses this mailbox sends from (its own mail is never an invoice to pay).
 */
function mailScreen(msg, own) {
  var m = msg || {};
  var from = String(m.from_address || '').trim().toLowerCase();
  var mine = (Array.isArray(own) ? own : []).map(function (a) { return String(a || '').trim().toLowerCase(); }).filter(Boolean);
  if (from && mine.indexOf(from) !== -1) { return { decision: 'skip', reason: 'Sent from this mailbox' }; }
  if (MAIL_AUTO_REPLY.test(String(m.subject || ''))) { return { decision: 'skip', reason: 'An automatic reply' }; }
  var pdfs = (Array.isArray(m.attachments) ? m.attachments : []).filter(mailIsPdf);
  if (!pdfs.length) { return { decision: 'skip', reason: 'No PDF attached' }; }
  return { decision: 'classify', reason: '' };
}

/* ----- The mailbox through Microsoft Graph (2026-12-15) -----
 * FIN-MAIL reads the mailbox with the standard Microsoft Outlook connector's raw requests, so the
 * kit imports into any workspace (the private "Outlook - Custom" connector exists only in ours).
 * Graph addresses mail folders by id, never by path, and expands one level of subfolders per call,
 * so the watched folder (mail_intake_folder, e.g. "AP Invoices" or "AP Invoices/Staging") is found
 * in two lookups: the top folder with its subfolders, then the watched folder's own subfolders
 * (Processed, Not invoices, Check). A watched folder deeper than two levels is refused.
 */
var GRAPH_BASE = 'https://graph.microsoft.com/v1.0';

/** "me", or users/<address> for a shared mailbox (mail_mailbox). */
function mailGraphPrefix(mailbox) {
  var m = String(mailbox || '').trim();
  return GRAPH_BASE + '/' + (m && m.toLowerCase() !== 'me' ? 'users/' + encodeURIComponent(m) : 'me');
}

function mailFolderPath(folder) {
  return String(folder || '').split('/').map(function (x) { return x.trim(); }).filter(Boolean);
}

function odataQuote(s) { return "'" + String(s).replace(/'/g, "''") + "'"; }

/** The first lookup: the top folder of the path, with its subfolders. */
function mailFolderLookup(mailbox, folder) {
  var path = mailFolderPath(folder);
  if (!path.length) { throw new Error('mail_intake_folder is not set in the Configuration data: the mailbox folder to watch, e.g. "AP Invoices"'); }
  if (path.length > 2) { throw new Error('mail_intake_folder "' + folder + '" is more than two folders deep: use a top-level folder or one folder below it'); }
  var prefix = mailGraphPrefix(mailbox);
  return { prefix: prefix, path: path,
    url: prefix + '/mailFolders?$filter=' + encodeURIComponent('displayName eq ' + odataQuote(path[0])) +
      '&$select=id,displayName&$expand=' + encodeURIComponent('childFolders($select=id,displayName)') };
}

function graphList(body) {
  var b = body && body.response ? body.response.body : body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
  return b && Array.isArray(b.value) ? b.value : (Array.isArray(b) ? b : []);
}

/** A Graph reply's body, or a stop with Graph's own message when the request failed. */
function graphBody(reply, what) {
  var r = reply && reply.response ? reply.response : reply;
  var code = r && Number(r.status_code);
  if (code >= 400) {
    var b = r.body, e = b && b.error ? b.error : null;
    throw new Error((what || 'The mailbox request') + ' failed (' + code + (e ? ': ' + String(e.message || e.code || '').slice(0, 200) : '') + ')');
  }
  return r && r.body !== undefined ? r.body : reply;
}

function sameName(a, b) { return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase(); }

/**
 * After the first lookup: the watched folder's id, and the URLs for its subfolders and its
 * messages (oldest first, attachment names but not their content). Fails closed: a folder
 * that is not there stops the run with what to create.
 */
function mailWatchedFolder(lookup, top, folder) {
  var path = lookup.path;
  var t = graphList(top).filter(function (f) { return sameName(f.displayName, path[0]); })[0];
  if (!t) { throw new Error('The mailbox has no top-level folder "' + path[0] + '": create it, or set mail_intake_folder to a folder that exists'); }
  var base = t;
  if (path.length === 2) {
    base = (Array.isArray(t.childFolders) ? t.childFolders : []).filter(function (f) { return sameName(f.displayName, path[1]); })[0];
    if (!base) { throw new Error('The folder "' + path[0] + '" has no subfolder "' + path[1] + '": create it, or change mail_intake_folder'); }
  }
  var f = lookup.prefix + '/mailFolders/' + encodeURIComponent(base.id);
  return { id: base.id,
    children_url: f + '/childFolders?$select=id,displayName&$top=50',
    messages_url: f + '/messages?$top=25&$orderby=receivedDateTime%20asc' +
      '&$select=id,internetMessageId,receivedDateTime,from,subject,body,hasAttachments' +
      '&$expand=' + encodeURIComponent('attachments($select=name,contentType,size,isInline)') };
}

/** The ids of the watched folder's Processed, Not invoices and Check subfolders, by leaf name. Fails closed. */
function mailFolderIds(children) {
  var list = graphList(children), out = {}, missing = [];
  Object.keys(MAIL_INTAKE_DEFAULTS.folders).forEach(function (k) {
    var leaf = MAIL_INTAKE_DEFAULTS.folders[k].split('/').pop();
    var hit = list.filter(function (f) { return sameName(f.displayName, leaf); })[0];
    if (hit) { out[leaf] = hit.id; } else { missing.push(leaf); }
  });
  if (missing.length) { throw new Error('The watched mail folder needs the subfolders ' + missing.map(function (m) { return '"' + m + '"'; }).join(', ') + ': create them so each email can be filed'); }
  return out;
}

/** A Graph message (or attachment) in the shape the intake rules read. Leaves the old connector's shape alone. */
function mailFromGraph(m) {
  if (!m || typeof m !== 'object' || (m.receivedDateTime === undefined && m.internetMessageId === undefined)) { return m; }
  var from = (m.from && m.from.emailAddress) || (m.sender && m.sender.emailAddress) || {};
  return { id: m.id, internet_message_id: m.internetMessageId, received_at: m.receivedDateTime,
    from_address: from.address || '', from_name: from.name || '', subject: m.subject || '',
    body: mailBodyText(m.body),
    attachments: (Array.isArray(m.attachments) ? m.attachments : []).filter(function (a) { return !(a && a.isInline); }).map(mailAttachmentFromGraph) };
}
/** A Graph body as plain text: an HTML body loses its tags, styles and scripts. */
function mailBodyText(b) {
  if (!b || typeof b !== 'object') { return String(b || ''); }
  var c = String(b.content || '');
  if (!/html/i.test(String(b.contentType || ''))) { return c; }
  return c.replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'").replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
}
function mailAttachmentFromGraph(a) {
  if (!a || typeof a !== 'object' || (a.contentType === undefined && a.contentBytes === undefined)) { return a; }
  return { name: a.name, content_type: a.contentType || '', size_bytes: a.size || 0, content_base64: a.contentBytes || '', is_inline: !!a.isInline };
}

/** The message's requests: its attachments, and the move that files it. */
function mailMessageUrls(prefix, id) {
  var m = String(prefix || GRAPH_BASE + '/me') + '/messages/' + encodeURIComponent(String(id || ''));
  return { attachments_url: m + '/attachments', move_url: m + '/move' };
}

/** The message's key in mail_intake: its internet message id, which never changes. */
function mailKey(m) { return String((m && (m.internet_message_id || m.id)) || '').trim().slice(0, 300); }

/**
 * Which messages to handle this run. messages: List messages' messages; taken: mail_intake
 * list_rows pages; cols: the column map. A message already in mail_intake is never handled again.
 * Oldest first, at most limit. Returns { take: [item], waiting }; each item carries its screen.
 */
function mailIntakePlan(messages, taken, cols, opts) {
  var o = opts || {};
  var cap = typeof o.limit === 'number' && o.limit > 0 ? o.limit : MAIL_INTAKE_DEFAULTS.limit;
  var keyCol = cols && cols.message_key, seen = {};
  (taken || []).forEach(function (page) {
    var list = Array.isArray(page) ? page : (page && typeof page === 'object' ? Object.keys(page).map(function (k) { return page[k]; }) : []);
    list.forEach(function (r) { var k = keyCol && r && r.properties && r.properties[keyCol]; if (k) { seen[String(k)] = true; } });
  });
  var fresh = [];
  var list = Array.isArray(messages) ? messages : graphList(messages);
  list.map(mailFromGraph).forEach(function (m) {
    var key = mailKey(m);
    if (!key || seen[key] || !m.id) { return; }
    seen[key] = true;
    var atts = (Array.isArray(m.attachments) ? m.attachments : []).map(function (a) {
      return { name: String(a.name || ''), content_type: String(a.content_type || ''), size_bytes: Number(a.size_bytes) || 0 };
    });
    var urls = o.prefix ? mailMessageUrls(o.prefix, m.id) : {};
    fresh.push({ id: String(m.id), key: key, attachments_url: urls.attachments_url || '', move_url: urls.move_url || '',
      received_at: String(m.received_at || ''), from_address: String(m.from_address || ''),
      from_name: String(m.from_name || ''), subject: String(m.subject || '').slice(0, 300),
      body: String(m.body || '').slice(0, MAIL_INTAKE_DEFAULTS.body_chars), attachments: atts,
      pdfs: atts.filter(mailIsPdf).map(function (a) { return a.name; }), screen: mailScreen(m, o.own) });
  });
  fresh.sort(function (a, b) { return String(a.received_at).localeCompare(String(b.received_at)); });
  return { take: fresh.slice(0, cap), waiting: Math.max(0, fresh.length - cap) };
}

/** The brief the model reads: what the email says, never anything from us. Plain text. */
function mailClassifyBrief(item) {
  var it = item || {};
  var clean = function (s, n) { return String(s || '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').slice(0, n); };
  return ['From: ' + clean(it.from_name, 120) + ' <' + clean(it.from_address, 200) + '>',
    'Subject: ' + clean(it.subject, 300),
    'Attachments: ' + ((it.attachments || []).map(function (a) { return a.name + ' (' + (a.content_type || 'unknown type') + ')'; }).join('; ') || 'none'),
    '', 'Body:', clean(it.body, MAIL_INTAKE_DEFAULTS.body_chars) || '(empty)'].join('\n');
}

/**
 * The model's verdict taken apart, and where the email goes. model: the generation step's
 * output (or its text). Fails closed: a screened-out email is filed as not_invoices; an answer
 * that cannot be read, an unknown kind or low confidence goes to check. An attachment the model
 * did not mention is taken with the rest, so an invoice is never lost to a vague answer.
 * Returns { route, kind, confidence, reason, take: [attachment names], folder }.
 */
function mailClassifyResult(model, item, opts) {
  var o = opts || {}, it = item || {};
  var min = typeof o.min_confidence === 'number' ? o.min_confidence : MAIL_INTAKE_DEFAULTS.min_confidence;
  var folders = MAIL_INTAKE_DEFAULTS.folders;
  var out = function (route, kind, conf, reason, take) {
    return { route: route, kind: kind, confidence: conf, reason: String(reason || '').slice(0, 500), take: take || [], folder: folders[route] };
  };
  if (it.screen && it.screen.decision === 'skip') { return out('not_invoices', 'not_ap', 1, it.screen.reason); }
  var text = String(model === null || model === undefined ? '' : typeof model === 'object' ? (model.response || model.text || JSON.stringify(model)) : model).trim();
  var a = text.indexOf('{'), z = text.lastIndexOf('}'), p = null;
  if (a !== -1 && z > a) { try { p = JSON.parse(text.slice(a, z + 1)); } catch (e) { p = null; } }
  if (!p || typeof p !== 'object') { return out('check', '', 0, 'The model did not give a usable answer'); }
  var kind = String(p.kind || '').trim().toLowerCase();
  var conf = Number(p.confidence);
  if (!(conf >= 0 && conf <= 1)) { conf = 0; }
  var reason = typeof p.reason === 'string' ? p.reason : '';
  if (kind === 'unknown' || kind === '') { return out('check', 'unknown', conf, reason || 'The model could not tell what the email is'); }
  if (!MAIL_KINDS[kind]) { return out('check', kind, conf, 'The model said "' + kind.slice(0, 40) + '", which is not a kind it may use'); }
  if (conf < min) { return out('check', kind, conf, reason || 'The model was not sure'); }
  if (!MAIL_TAKE_KINDS[kind]) { return out('not_invoices', kind, conf, reason); }
  var said = {};
  (Array.isArray(p.attachments) ? p.attachments : []).forEach(function (x) {
    if (x && typeof x.name === 'string') { said[x.name] = String(x.kind || '').toLowerCase(); }
  });
  var pdfs = Array.isArray(it.pdfs) ? it.pdfs : [];
  var take = pdfs.filter(function (n) { return !said[n] || MAIL_TAKE_KINDS[said[n]] || said[n] === 'unknown'; });
  if (!take.length) { return out('check', kind, conf, 'The model called it an invoice email but none of its PDFs an invoice'); }
  return out('take', kind, conf, reason, take);
}

/** The SharePoint name for an emailed PDF: "MAIL <date> <ref> - <name>.pdf", at most 120 long. */
function mailIntakeName(item, name) {
  var it = item || {};
  var day = /^\d{4}-\d{2}-\d{2}/.test(String(it.received_at || '')) ? String(it.received_at).slice(0, 10) : 'undated';
  var ref = sha256Hex(String(it.key || '') + '\n' + String(name || '')).slice(0, 6);
  var base = String(name || '').split(/[\\/]/).pop().replace(/["*:<>?|#%\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  var stem = base.replace(/\.pdf$/i, '').replace(/^\.+/, '').trim() || 'invoice';
  var head = 'MAIL ' + day + ' ' + ref + ' - ';
  return head + stem.slice(0, 120 - head.length - 4).trim() + '.pdf';
}

/**
 * The attachments to put in New Invoices: those named in result.take, each a PDF by its bytes,
 * at most max_bytes. atts: Get attachments' attachments (with content). Returns
 * { files: [{ name, sp_name, content }], refused: [{ name, why }] }.
 */
function mailFilesToTake(atts, item, result, opts) {
  var max = (opts && opts.max_bytes) || MAIL_INTAKE_DEFAULTS.max_bytes;
  var want = {};
  ((result && result.take) || []).forEach(function (n) { want[n] = true; });
  var files = [], refused = [], used = {};
  (Array.isArray(atts) ? atts : graphList(atts)).map(mailAttachmentFromGraph).forEach(function (a) {
    if (!a || !want[a.name] || used[a.name] || !mailIsPdf(a)) { return; }
    used[a.name] = true;
    var c = String(a.content_base64 || '').replace(/\s+/g, '');
    if (!c) { refused.push({ name: a.name, why: 'No content' }); return; }
    if (c.indexOf('JVBERi0') !== 0) { refused.push({ name: a.name, why: 'Not a PDF' }); return; }
    if (Number(a.size_bytes) > max) { refused.push({ name: a.name, why: 'Over ' + Math.round(max / 1048576) + ' MB' }); return; }
    files.push({ name: a.name, sp_name: mailIntakeName(item, a.name), content: c });
  });
  Object.keys(want).forEach(function (n) { if (!used[n]) { refused.push({ name: n, why: 'Not found on the email' }); } });
  return { files: files, refused: refused };
}

/**
 * The mail_intake row for one message, as data-tables create_row properties. files: what became
 * of each file taken ([{ name, sp_name, drive_item_id, ok, why }]). A message whose files all
 * failed to reach New Invoices is recorded as route "failed", and moved to check.
 */
function mailIntakeRow(cols, item, result, files, detail, now) {
  var it = item || {}, r = result || {};
  var v = { message_key: it.key, received_at: it.received_at, from_address: it.from_address, from_name: it.from_name,
    subject: it.subject, route: r.route, kind: r.kind, confidence: String(r.confidence === undefined ? '' : r.confidence),
    files_json: JSON.stringify(files || []).slice(0, 3900), folder: r.folder, at: now || new Date().toISOString(),
    detail: String(detail || r.reason || '').slice(0, 1000) };
  return MAIL_INTAKE_FIELDS.map(function (k) { return { key: cols[k], value: String(v[k] === undefined || v[k] === null ? '' : v[k]) }; });
}

/**
 * Where an email is filed, under the mailbox folder this environment reads (mail_intake_folder):
 * the routes name AP Invoices/<Processed|Not invoices|Check>, and each environment's own intake
 * folder takes AP Invoices' place, so staging can read a subfolder of the same mailbox
 * (AP Invoices/Staging) while production reads AP Invoices. No folder configured: AP Invoices.
 */
var MAIL_BASE_FOLDER = 'AP Invoices';
function mailFolderIn(base, folder) {
  var b = String(base || '').trim().replace(/^\/+|\/+$/g, '') || MAIL_BASE_FOLDER;
  var f = String(folder || '');
  return f.indexOf(MAIL_BASE_FOLDER + '/') === 0 ? b + f.slice(MAIL_BASE_FOLDER.length) : f;
}

/**
 * After the files were put: did the route hold? If any file taken failed, the message goes to
 * check (so a person sees it) with why. Returns { route, folder, detail }.
 */
function mailOutcome(result, files) {
  var r = result || {}, f = Array.isArray(files) ? files : [];
  if (r.route !== 'take') { return { route: r.route, folder: r.folder, detail: r.reason || '' }; }
  var bad = f.filter(function (x) { return !x || !x.ok; });
  if (!f.length || bad.length) {
    return { route: 'check', folder: MAIL_INTAKE_DEFAULTS.folders.check,
      detail: (f.length ? bad.length + ' of ' + f.length + ' files did not reach New Invoices: ' + bad.map(function (x) { return (x && x.name) + ' (' + (x && x.why || 'unknown') + ')'; }).join('; ') : 'No file reached New Invoices').slice(0, 1000) };
  }
  return { route: 'take', folder: r.folder, detail: r.reason || '' };
}

/**
 * The emails FIN-MAIL handled, for the review app (FIN-API action "emails"): mail_intake
 * list_rows pages read through the column map, newest first, at most limit. files is parsed.
 * The list is returned as `invoices`: FIN-API's API Management reply schema allows no other list.
 */
function mailIntakeList(pages, cols, opts) {
  var cap = (opts && opts.limit) || 200;
  if (!cols) { return { ok: false, invoices: [], message: 'Email intake is not set up (mail_intake_columns).' }; }
  var out = [];
  (pages || []).forEach(function (page) {
    var list = Array.isArray(page) ? page : (page && typeof page === 'object' ? Object.keys(page).map(function (k) { return page[k]; }) : []);
    list.forEach(function (r) {
      var p = (r && r.properties) || {}, o = {};
      MAIL_INTAKE_FIELDS.forEach(function (f) { var v = p[cols[f]]; o[f] = v === undefined || v === null ? '' : String(v); });
      if (!o.message_key) { return; }
      var files = [];
      try { files = JSON.parse(o.files_json || '[]'); } catch (e) { files = []; }
      delete o.files_json;
      o.files = (Array.isArray(files) ? files : []).map(function (f) {
        return { name: String((f && f.name) || ''), drive_item_id: String((f && f.drive_item_id) || ''), ok: !!(f && f.ok), why: String((f && f.why) || '') };
      });
      o.confidence = o.confidence === '' ? null : Number(o.confidence);
      out.push(o);
    });
  });
  out.sort(function (a, b) { return String(b.received_at).localeCompare(String(a.received_at)); });
  return { ok: true, invoices: out.slice(0, cap), message: '' };
}

/**
 * FIN-RETAIN, monthly (C4, agreed 2026-12-10: keep 7 years, then archive, never delete). Every
 * invoice_extractions row of an invoice whose NEWEST row was processed more than `years` ago and
 * is settled (not pending or awaiting approval) is written to SharePoint as
 * "Invoice Archive/<year>/<drive_item_id>-row<id>.json", and only then removed from the table
 * (the workflow deletes a row only when its file was written). An open invoice is never archived,
 * however old. At most `limit` rows a run, oldest first, so a run stays short.
 * Returns { archive: [{ row_id, path, content }], due, held_open }.
 */
function retentionPlan(pages, now, years, limit) {
  var y = typeof years === 'number' && years > 0 ? years : 7;
  var cap = typeof limit === 'number' && limit > 0 ? limit : 50;
  var t = now ? new Date(now) : new Date();
  var cutoff = new Date(Date.UTC(t.getUTCFullYear() - y, t.getUTCMonth(), t.getUTCDate())).toISOString();
  var byItem = {};
  (pages || []).forEach(function (page) {
    var list = Array.isArray(page) ? page : (page && typeof page === 'object' ? Object.keys(page).map(function (k) { return page[k]; }) : []);
    list.forEach(function (r) {
      var p = r && r.properties;
      if (!p || !p['9WE8YL-EPJAO3']) { return; }
      (byItem[String(p['9WE8YL-EPJAO3'])] = byItem[String(p['9WE8YL-EPJAO3'])] || []).push(r);
    });
  });
  var due = [], heldOpen = 0;
  Object.keys(byItem).forEach(function (d) {
    var rows = byItem[d];
    var newest = rows.reduce(function (a, r) {
      var at = String(r.properties['W2WWD3-ZPLB2B'] || ''), aat = a ? String(a.properties['W2WWD3-ZPLB2B'] || '') : null;
      return !a || at > aat || (at === aat && Number(r.id) > Number(a.id)) ? r : a;
    }, null);
    var at = String(newest.properties['W2WWD3-ZPLB2B'] || '');
    if (!at || at >= cutoff) { return; }
    if (RETENTION_OPEN[String(newest.properties['NGVEEZ-QZYAXK'] || '')]) { heldOpen++; return; }
    rows.forEach(function (r) { due.push(r); });
  });
  due.sort(function (a, b) {
    var x = String(a.properties['W2WWD3-ZPLB2B'] || ''), z = String(b.properties['W2WWD3-ZPLB2B'] || '');
    return x < z ? -1 : x > z ? 1 : Number(a.id) - Number(b.id);
  });
  var archive = due.slice(0, cap).map(function (r) {
    var p = r.properties, named = { row_id: String(r.id), archived_at: t.toISOString() };
    Object.keys(EXTRACTION_COLUMNS).forEach(function (k) { if (p[k] !== undefined) { named[EXTRACTION_COLUMNS[k]] = p[k]; } });
    var year = String(p['W2WWD3-ZPLB2B'] || '').slice(0, 4) || 'undated';
    var safe = String(p['9WE8YL-EPJAO3']).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
    return { row_id: String(r.id), path: 'Invoice Archive/' + year + '/' + safe + '-row' + r.id + '.json', content: JSON.stringify(named) };
  });
  return { archive: archive, due: due.length, held_open: heldOpen };
}

/** FIN-NSPAY: every vendor bill this app made, by its external id. */
var NETSUITE_PAYMENT_SQL = "SELECT t.id, t.externalid, t.tranid, t.transactionnumber, BUILTIN.DF(t.status) AS status, t.foreigntotal "
  + "FROM transaction t WHERE t.type = 'VendBill' AND t.externalid LIKE 'helix-%' ORDER BY t.id DESC";

/**
 * FIN-NSPAY, hourly: the NetSuite bill status of every invoice the app billed, brought back to
 * its row (validation.netsuite.bill): status, paid (Paid In Full), paid_at (when this first saw
 * it paid) and checked_at. Only rows whose bill changed are returned, as { row_id,
 * validation_json, file_name, status }. A bill NetSuite no longer has is marked missing; a bill
 * the query did not return because NetSuite failed (billRows not a list) changes nothing.
 * pages are invoice_extractions list_rows pages.
 */
function netsuitePaymentUpdates(pages, billRows, now) {
  var at = now || new Date().toISOString();
  if (!Array.isArray(billRows) && !(billRows && Array.isArray(billRows.items))) { return { ok: false, updates: [], message: 'NetSuite did not answer' }; }
  var bills = {};
  suiteqlRows(billRows).forEach(function (b) { if (b && b.id !== undefined) { bills[String(b.id)] = b; } });
  var ids = {};
  (pages || []).forEach(function (page) {
    var list = Array.isArray(page) ? page : (page && typeof page === 'object' ? Object.keys(page).map(function (k) { return page[k]; }) : []);
    list.forEach(function (r) { var d = r && r.properties && r.properties['9WE8YL-EPJAO3']; if (d) { ids[String(d)] = 1; } });
  });
  var updates = [];
  Object.keys(ids).forEach(function (d) {
    var row = invoiceRowFor(d, pages);
    var v = row && row.validation;
    var had = v && v.netsuite && v.netsuite.bill;
    if (!had || !had.id) { return; }
    var b = bills[String(had.id)];
    var next = JSON.parse(JSON.stringify(had));
    if (!b) {
      if (had.missing) { return; }
      next.missing = true; next.status = 'not found in NetSuite';
    } else {
      var status = String(b.status || '').replace(/^Bill\s*:\s*/i, '') || null;
      var paid = /paid in full/i.test(String(status || ''));
      if (status === had.status && paid === !!had.paid && !had.missing) { return; }
      next.status = status; next.paid = paid; delete next.missing;
      if (paid && !had.paid_at) { next.paid_at = at; }
      if (!paid) { delete next.paid_at; }
    }
    next.checked_at = at;
    var val = JSON.parse(JSON.stringify(v));
    val.netsuite.bill = next;
    updates.push({ row_id: row.row_id, validation_json: JSON.stringify(val), file_name: row.file_name, status: next.status });
  });
  return { ok: true, updates: updates, message: updates.length + ' bill' + (updates.length === 1 ? '' : 's') + ' changed' };
}

/** NetSuite's error text, from what a failed raw HTTP step left ($.errors.<step>). */
function netsuiteErrorText(err) {
  if (!err) { return ''; }
  var body = err.response && err.response.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { /* text */ } }
  var details = body && body['o:errorDetails'];
  var text = Array.isArray(details) && details.length ? details.map(function (d) { return d && d.detail; }).filter(Boolean).join(' ')
    : (body && (body.title || body.message)) || err.message || (typeof err === 'string' ? err : '');
  return String(text || '').slice(0, 300);
}

/**
 * What FIN-NSB records and replies, from the plan, the bill rows found before and after the
 * post, and what the post left ({ ok } or the error). bill is what goes in
 * validation.netsuite.bill: { id, number, ref, status, total, at } or { error, at }.
 */
function netsuiteBillOutcome(plan, before, after, post, now, row) {
  var found = suiteqlRows(after)[0] || suiteqlRows(before)[0] || null;
  var at = now || new Date().toISOString();
  var bill;
  if (found) {
    bill = { id: String(found.id), number: found.transactionnumber || null, ref: found.tranid || null,
      status: String(found.status || '').replace(/^Bill\s*:\s*/i, '') || null,
      total: found.foreigntotal === undefined ? null : Math.abs(parseMoney(found.foreigntotal) || 0), at: at };
  } else if (!plan || !plan.post) {
    bill = { error: (plan && plan.reason) || 'Nothing to post', skipped: true, at: at };
  } else {
    var text = netsuiteErrorText(post && post.ok === false ? post.error : null) || 'NetSuite did not make the bill';
    if (/invalid reference|can ?not initialize/i.test(text)) {
      text = 'NetSuite would not bill PO ' + plan.po_number + ': in this account a PO is billed only after its goods are received. Receive it in NetSuite, then post again. (' + text + ')';
    }
    bill = { error: text.slice(0, 400), at: at };
  }
  var validation = JSON.parse(JSON.stringify((row && row.validation) || {}));
  validation.netsuite = validation.netsuite || {};
  // A bill once made is kept; a later failure to find it (NetSuite down) does not erase it.
  var had = validation.netsuite.bill;
  var keep = bill.error && had && had.id;
  if (!keep) { validation.netsuite.bill = bill; }
  var shown = keep ? had : bill;
  return {
    bill: shown,
    write: !!(row && row.row_id) && !keep,
    row_id: row ? row.row_id : '',
    validation_json: JSON.stringify(validation),
    message: shown.id ? 'NetSuite bill ' + (shown.number || shown.id) + (shown.status ? ' (' + shown.status + ')' : '') : 'not posted to NetSuite: ' + shown.error
  };
}

/**
 * FIN-NSB: put the invoice PDF on its vendor bill. Two routes (2026-12-11):
 *   restlet - the RESTlet's attach_to_bill, when $.config.netsuite_restlet_url is set: a real
 *             attachment (the bill's Communication > Files);
 *   soap    - otherwise, with no RESTlet at all: the SOAP connector adds the PDF to the File
 *             Cabinet folder $.config.netsuite_pdf_folder_id and sets the bill's "Invoice PDF"
 *             field (custbody_fin_invoice_pdf, a Document field) to it.
 * With neither set up, nothing is attempted (ok false, via '').
 * The name is what the File Cabinet keeps: the invoice's own file name, made unique by its
 * SharePoint id. Returns { ok, via, bill_id, drive_item_id, file_name, folder_id }.
 */
function netsuiteAttachPlan(bill, driveItemId, fileName, setup) {
  var id = bill && bill.id ? String(bill.id) : '';
  var item = String(driveItemId || '').replace(/[^A-Za-z0-9_-]/g, '');
  var base = String(fileName || '').split(/[\\/]/).pop().replace(/[\\/:*?"<>|#%\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  var stem = base.replace(/\.pdf$/i, '').trim() || 'invoice';
  var tail = item ? ' (' + item.slice(-10) + ')' : '';
  var name = stem.slice(0, 170 - tail.length).trim() + tail + '.pdf';
  var cfg = setup || {};
  var folder = /^[0-9]+$/.test(String(cfg.pdf_folder_id || '').trim()) ? String(cfg.pdf_folder_id).trim() : '';
  var via = String(cfg.restlet_url || '').trim() ? 'restlet' : folder ? 'soap' : '';
  return { ok: !!(id && item && via), via: via, bill_id: id, drive_item_id: item, file_name: name, folder_id: folder };
}

/**
 * The invoice_events row for the attach: outcome attached / failed. reply is what FIN-NSB stored:
 * the RESTlet's reply (or the error its step left), or for the SOAP route
 * { via: 'soap', file: <add File reply>, update: <update VendorBill reply>, error: <a step's error> }.
 * Same shape as the bill's own event (FIN-NSB data-tables-4).
 */
function netsuiteAttachEvent(reply, billEvent, attach, now) {
  var r = reply;
  if (typeof r === 'string') { try { r = JSON.parse(r); } catch (e) { r = { ok: false, error: r.slice(0, 200) }; } }
  var a = attach || {};
  var ok, why, detail;
  if (r && r.via === 'soap') {
    var good = function (x) { return !!(x && String(x.isSuccess) === 'true'); };
    var fileId = good(r.file) && r.file.record ? String(r.file.record.internalId || '') : '';
    ok = !!(fileId && good(r.update));
    // A refused SOAP call can come back as a step success: { response: { body: { writeResponse:
    // { status: { statusDetail: [{ code, message }] } } } }, message: 'isSuccess false' }.
    var said = function (x) {
      if (!x) { return ''; }
      var body = x.response && x.response.body;
      var wr = body && (body.writeResponse || body.addResponse || body.updateResponse);
      var st = wr && (wr.status || (wr.writeResponse && wr.writeResponse.status));
      var det = st && st.statusDetail;
      det = Array.isArray(det) ? det : det ? [det] : [];
      var ns = det.map(function (d) { return d && (d.message || d.code); }).filter(Boolean).join(' ');
      return String(ns || x.message || (body && body.message) || netsuiteErrorText(x) || '');
    };
    why = ok ? '' : !fileId ? 'NetSuite did not take the PDF into the File Cabinet: ' + (said(r.error) || said(r.file) || 'no reply')
      : 'The PDF is in the File Cabinet (file ' + fileId + ') but the bill\'s Invoice PDF field was not set: ' + (said(r.error) || said(r.update) || 'no reply');
    detail = ok ? 'PDF linked on bill ' + a.bill_id + ' as ' + a.file_name + ' (file ' + fileId + ', Invoice PDF field)' : why.slice(0, 300);
  } else {
    var want = NETSUITE_RESTLET_VERSION.split('.')[0];
    ok = !!(r && r.ok === true && String(r.version || '').split('.')[0] === want);
    why = !r ? 'The RESTlet did not reply'
      : r.ok !== true ? String(r.error || netsuiteErrorText(r) || 'The RESTlet refused').slice(0, 300)
      : !ok ? 'The RESTlet is version ' + (r.version || 'unknown') + '; this build needs ' + want + '.x' : '';
    detail = ok ? 'PDF attached to bill ' + a.bill_id + ' as ' + a.file_name + ' (file ' + r.file_id + ')' : why;
  }
  var e = billEvent || {};
  return { at: now || new Date().toISOString(), drive_item_id: e.drive_item_id || a.drive_item_id || '', file_name: e.file_name || '',
    action: 'netsuite_attach', by: e.by || 'on approval', role: e.role || 'system', outcome: ok ? 'attached' : 'failed',
    detail: detail };
}

/**
 * After this document's row is written, did a copy get written first? Two copies processed
 * at the same moment each check what is on file BEFORE writing, so neither sees the other.
 * Checking again AFTER writing closes that: of the two, the one whose row came second is held,
 * and the first stands. Rows are ordered by the table's row id, which only goes up.
 *
 * @param record  this document's record, as written
 * @param rows    [{ row_id, drive_item_id, file_name, summary }] — everything on file now
 * @param selfId  this document's drive_item_id
 * @param selfRow this document's row id
 * @returns the record to keep (unchanged unless an earlier-written copy exists)
 */
function recheckAfterWrite(record, rows, selfId, selfRow) {
  var earlier = (rows || []).filter(function (r) { return r && Number(r.row_id) < Number(selfRow); });
  return applyPriorFindings(record, earlier, selfId);
}

/**
 * Re-check documents already on file, in the order they were written, as if the prior check
 * had existed from the start. Returns only the documents whose outcome changes — a document
 * that was approved but should have been held. Already-held documents are left alone.
 *
 * @param rows  [{ row_id, drive_item_id, file_name, summary, validation, review_state }],
 *              newest row per drive_item_id
 */
function backfillPriorFindings(rows) {
  var ordered = (rows || []).slice().sort(function (a, b) { return Number(a.row_id) - Number(b.row_id); });
  var changes = [];
  // What each row's state is once the rows before it have been re-checked: an invoice this
  // backfill holds must not then vouch for the bank details of the invoices after it. Keeping
  // this as it goes is also what makes a second run change nothing.
  var effective = {};
  var asPrior = function (r) {
    return { drive_item_id: r.drive_item_id, file_name: r.file_name, summary: r.summary,
      review_state: effective[r.row_id] !== undefined ? effective[r.row_id] : r.review_state };
  };
  ordered.forEach(function (row, i) {
    if (row.review_state !== 'auto_approved') { return; }
    // Duplicates are judged against EARLIER rows only — of two copies, the later one is the
    // duplicate. A receipt is proof of payment whenever it arrived, so receipts written after
    // this invoice count too (both Tailspin News invoices were processed before their receipts).
    var before = ordered.slice(0, i);
    var laterReceipts = ordered.slice(i + 1).filter(function (r) {
      return r.summary && PAYMENT_KINDS[String(r.summary.document_kind || 'invoice')];
    });
    var rec = { summary: row.summary, validation: row.validation || { errors: [] }, review_state: row.review_state };
    var out = applyPriorFindings(rec, before.concat(laterReceipts).map(asPrior), row.drive_item_id, { history: true });
    if (out.review_state !== row.review_state) {
      effective[row.row_id] = out.review_state;
      changes.push({ row_id: row.row_id, drive_item_id: row.drive_item_id, file_name: row.file_name, record: out });
    }
  });
  return changes;
}

/**
 * Re-check auto-approved bills on file against the approval limits, as if the per-currency
 * limits had existed from the start. 19 bills on file were auto-approved over $10,000 or its
 * equivalent (Northbridge $311,308; Wingtip $73,850) because they were processed before any limit
 * existed. Only the stored summary is used: currency and total. A currency with no limit of
 * its own is left alone, because the summary does not carry the two countries that rule needs.
 * Same change shape as backfillPriorFindings, so FIN-BACKFILL writes either the same way.
 *
 * @param rows     [{ row_id, drive_item_id, file_name, summary, validation, review_state }],
 *                 newest row per drive_item_id
 * @param envRows  config rows (auto_approve_limit, auto_approve_limit_<ISO>)
 */
function backfillApprovalLimits(rows, envRows) {
  var limits = readApprovalLimits(envRows);
  var changes = [];
  (rows || []).forEach(function (row) {
    var s = row && row.summary;
    if (!s || row.review_state !== 'auto_approved' || s.payable === false) { return; }
    var total = parseMoney(s.total), limit = limits[s.currency];
    if (total === null || typeof limit !== 'number' || total <= limit) { return; }
    var r = JSON.parse(JSON.stringify({ summary: s, validation: row.validation || { errors: [] } }));
    r.validation.errors = r.validation.errors || [];
    var message = 'Total ' + total + ' ' + s.currency + ' is over the auto-approval limit of ' + limit + ' ' + s.currency;
    r.validation.errors.push({ field: 'total', code: 'OVER_APPROVAL_LIMIT', value: String(total), message: message });
    r.validation.review_reason = message;
    r.summary.route = 'needs_review';
    r.review_state = 'pending';
    changes.push({ row_id: row.row_id, drive_item_id: row.drive_item_id, file_name: row.file_name, record: r });
  });
  return changes;
}

/* ---- The PDF's own text -------------------------------------------------------------
 * 93 of the 100 real AP invoices were generated by billing systems and carry an exact text
 * layer, which the recogniser never sees: it reads the rendered page. So it misreads what
 * no person would — Maze's receipt id "ch_1IEd68HiHI5En62jcVlBPYZJ" came back with an I for
 * the l — and scores correct ids low (SemRush's at 0.71), and both were held for review over
 * a value the file states exactly. FIN-P reads the layer with Tray's PDF helper, which gives
 * its text but not where on the page each word sits, so the match is by spelling alone. */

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

/**
 * The transcript the on-page check scores against, with the PDF's text layer appended. The
 * model is shown the layer, so a value it read from the layer and the OCR missed must be
 * findable too, or NOT_ON_PAGE would hold every value the layer recovered. Layer words carry
 * TEXT_LAYER_CONFIDENCE: they are the file's own characters, not a reading of them.
 */
function withTextLayer(transcript, layer) {
  var t = String(transcript || '');
  var words = String(layer || '').split(/\s+/).filter(Boolean);
  if (!words.length) { return t; }
  var mark = '<?' + Math.round(TEXT_LAYER_CONFIDENCE * 100) + '>';
  return t + '\n\n===== PDF TEXT LAYER =====\n' + words.map(function (w) { return w + mark; }).join(' ');
}

/* ---- Learning from reviewers' corrections -------------------------------- */

/**
 * The fields a person changed, from a stored fields_json (FIN-API writes a correction as
 * { v, c: 1, by: 'human', was }). A correction that only re-typed the value it replaced
 * ('3320.48' over 3320.48) taught nothing and is left out.
 */
function humanCorrections(fields) {
  var f = fields;
  if (typeof f === 'string') { try { f = JSON.parse(f); } catch (e) { f = null; } }
  if (!f || typeof f !== 'object' || Array.isArray(f)) { return []; }
  var byName = {};
  Object.keys(INVOICE_FIELDS).forEach(function (k) { byName[INVOICE_FIELDS[k]] = k; });
  var empty = function (x) { return x === null || x === undefined || String(x).trim() === ''; };
  var out = [];
  Object.keys(f).forEach(function (name) {
    var e = f[name];
    if (!e || typeof e !== 'object' || e.by !== 'human' || !byName[name]) { return; }
    var was = e.was, now = e.v;
    if (empty(was) && empty(now)) { return; }
    var a = parseMoney(was), b = parseMoney(now);
    if (!empty(was) && !empty(now) && (String(was).trim() === String(now).trim()
        || (typeof was === 'number' || typeof now === 'number') && a !== null && a === b)) { return; }
    out.push({ field: byName[name], was: empty(was) ? null : was, now: empty(now) ? null : now });
  });
  return out;
}

/**
 * The fields whose box a person redrew (FIN-API writes b, bb: 'human', bwas): where on the
 * page the value actually is. A position, not a value, so it is safe in every prompt.
 */
function humanBoxes(fields) {
  var f = fields;
  if (typeof f === 'string') { try { f = JSON.parse(f); } catch (e) { f = null; } }
  if (!f || typeof f !== 'object' || Array.isArray(f)) { return []; }
  var byName = {};
  Object.keys(INVOICE_FIELDS).forEach(function (k) { byName[INVOICE_FIELDS[k]] = k; });
  var out = [];
  Object.keys(f).forEach(function (name) {
    var e = f[name];
    if (!e || typeof e !== 'object' || e.bb !== 'human' || !byName[name] || !e.b || typeof e.b.top !== 'number') { return; }
    out.push({ field: byName[name], box: e.b });
  });
  return out;
}

/** A box as words, to the nearest 5%: 'on page 1, about 15% down and 75% across'. */
function boxPlace(b) {
  var r5 = function (n) { return Math.round(n * 20) * 5; };
  return 'on page ' + (b.page || 1) + ', about ' + r5(b.top + b.height / 2) + '% down and ' + r5(b.left) + '% across';
}

/**
 * The fields a person confirmed as read correctly although the read was doubtful (FIN-API
 * writes ok: 'human' and oc, the confidence it was read at). They say the read of that field is
 * reliable on this layout; they never lower the review floor.
 */
function humanConfirmations(fields) {
  var f = fields;
  if (typeof f === 'string') { try { f = JSON.parse(f); } catch (e) { f = null; } }
  if (!f || typeof f !== 'object' || Array.isArray(f)) { return []; }
  var byName = {};
  Object.keys(INVOICE_FIELDS).forEach(function (k) { byName[INVOICE_FIELDS[k]] = k; });
  var out = [];
  Object.keys(f).forEach(function (name) {
    var e = f[name];
    if (!e || typeof e !== 'object' || e.ok !== 'human' || e.by === 'human' || !byName[name]) { return; }
    out.push({ field: byName[name], confidence: typeof e.oc === 'number' ? e.oc : null });
  });
  return out;
}

/** Where FIN-API records that a person corrected the line items: { by, v, was }, each { count, sum }. */
var LINES_REVIEW_FIELD = 'Inv_Line_Items_Review';

/**
 * A person's correction of the line items, as counts and sums only: { was, now }, each
 * { count, sum }. Null when nobody corrected them, or the correction changed nothing.
 */
function humanLineCorrection(fields) {
  var f = fields;
  if (typeof f === 'string') { try { f = JSON.parse(f); } catch (e) { f = null; } }
  var e = f && typeof f === 'object' && !Array.isArray(f) ? f[LINES_REVIEW_FIELD] : null;
  if (!e || typeof e !== 'object' || e.by !== 'human' || !e.was || !e.v) { return null; }
  var was = { count: Number(e.was.count) || 0, sum: round2(Number(e.was.sum) || 0) };
  var now = { count: Number(e.v.count) || 0, sum: round2(Number(e.v.sum) || 0) };
  if (was.count === now.count && was.sum === now.sum && !e.edited) { return null; }
  return { was: was, now: now };
}

/** What kind of mistake a line-items correction was. No counts or amounts: next month's invoice has its own. */
function lineCorrectionShape(x) {
  if (x.now.count > x.was.count) {
    return 'line items had billed lines missed: include every billed line on every page';
  }
  if (x.now.count < x.was.count) {
    return 'line items included rows that are not billed lines: leave out subtotal, tax, total and section rows';
  }
  if (x.now.sum !== x.was.sum) { return 'line items had line amounts misread: copy each line\'s amount column as printed'; }
  return 'line items had descriptions or quantities corrected: copy each line as printed';
}

/**
 * What KIND of mistake a correction was, in words the extraction prompt can use, and never
 * the values themselves: the memory is in the prompt for every invoice, and last month's
 * total must not become this month's. Bank fields say only where to read them from, so a
 * hint can never steer a payment.
 */
function correctionShape(field, was, now) {
  var label = field.replace(/_/g, ' ');
  var empty = function (x) { return x === null || x === undefined || String(x).trim() === ''; };
  if (empty(was) && !empty(now)) { return 'was left empty, but it is printed: look for it'; }
  if (!empty(was) && empty(now)) { return 'was filled in where the invoice prints none: leave it null'; }
  if (BANK_FIELDS[field]) { return 'was corrected: copy it in full from the vendor\'s own remittance details, never the customer\'s'; }
  if (field === 'invoice_date' || field === 'due_date') {
    var orders = [true, false];
    for (var i = 0; i < orders.length; i++) {
      var w = parseInvoiceDate(was, orders[i]), nw = parseInvoiceDate(now, orders[i]);
      var other = parseInvoiceDate(was, !orders[i]);
      if (w && nw && w.iso === nw.iso) { return 'was reformatted: copy the date exactly as printed'; }
      if (other && nw && other.iso === nw.iso && w && w.iso !== nw.iso) { return 'had its day and month read the wrong way round'; }
    }
    return 'was taken from a different printed date: check which date is the ' + label;
  }
  if (AMOUNT_FIELDS.indexOf(field) !== -1) {
    var a = parseMoney(was), b = parseMoney(now);
    if (a !== null && b !== null) {
      if (a !== 0 && a === -b) { return 'had the wrong sign'; }
      var ratio = a !== 0 ? Math.abs(b / a) : 0;
      var scaled = [10, 100, 1000, 0.1, 0.01, 0.001].some(function (r) { return Math.abs(ratio - r) < r * 1e-6; });
      if (scaled) { return 'had its decimal point or thousands separator misread'; }
      var digits = function (n) { return String(Math.abs(n).toFixed(2)).replace(/\D/g, '').split('').sort().join(''); };
      if (digits(a) === digits(b)) { return 'had digits misread or swapped'; }
      return 'was a different printed figure: check which figure is the ' + label;
    }
  }
  var na = normaliseWord(was), nb = normaliseWord(now);
  if (na && na === nb) { return 'was copied with different spacing, punctuation or case: copy it exactly as printed'; }
  if (na && nb.indexOf(na) !== -1) { return 'had part of it dropped: copy the whole value as printed'; }
  if (nb && na.indexOf(nb) !== -1) { return 'had extra text included: copy only the ' + label; }
  if (na && foldLookalikes(na) === foldLookalikes(nb)) { return 'had look-alike characters misread (O/0, I/l/1, S/5, B/8)'; }
  if (field === 'vendor_name') { return 'was read as the wrong company: the vendor is the one issuing the invoice'; }
  if (field === 'currency') { return 'was the wrong currency: check the printed symbol or code'; }
  return 'was a different value: check which printed value is the ' + label;
}

var VENDOR_MEMORY_MAX_CHARS = 3000;

/** A vendor name fit to sit in a prompt: one line, no template syntax, not too long. */
function promptSafeName(name) {
  return String(name || '').replace(/[\u0000-\u001f]+/g, ' ').replace(/\{\$/g, '{ $')
    .replace(/-{2,}/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80);
}

/**
 * Per-vendor notes for the extraction prompt, built from what reviewers corrected on that
 * vendor's earlier invoices. Rows are invoice_extractions rows as FIN-P pages them:
 * { summary_json, human_fields, review_state, processed_at }, where human_fields is the
 * corrected entries of fields_json. Every vendor with a correction is included, most recently
 * corrected first, up to maxChars: the vendor is not known until the invoice has been read,
 * so the model is told which notes apply to whom and picks.
 *
 * Shapes, positions and counts only, never values (correctionShape). Confirmations of a doubtful
 * read count too. Returns { text, vendors, corrections }.
 */
function vendorMemory(rows, maxChars) {
  var cap = typeof maxChars === 'number' ? maxChars : VENDOR_MEMORY_MAX_CHARS;
  var byVendor = {};
  (rows || []).forEach(function (r) {
    var s = r && r.summary_json;
    if (typeof s === 'string') { try { s = JSON.parse(s); } catch (e) { s = null; } }
    s = s || {};
    var fixes = humanCorrections(r && r.human_fields);
    var marked = humanBoxes(r && r.human_fields);
    var confirmed = humanConfirmations(r && r.human_fields);
    var lineFix = humanLineCorrection(r && r.human_fields);
    var vendor = s.vendor_name;
    fixes.forEach(function (x) { if (x.field === 'vendor_name' && x.now) { vendor = x.now; } });
    var key = companyKey(vendor);
    if (!key) { return; }
    var v = byVendor[key] || (byVendor[key] = { name: vendor, reviewed: 0, at: 0, nameAt: -1, shapes: {} });
    var at = Date.parse(r.processed_at) || 0;
    if (at >= v.nameAt) { v.name = vendor; v.nameAt = at; }
    if (r.review_state === 'approved' || r.review_state === 'rejected') { v.reviewed++; }
    fixes.forEach(function (x) {
      var line = x.field.replace(/_/g, ' ') + ' ' + correctionShape(x.field, x.was, x.now);
      v.shapes[line] = (v.shapes[line] || 0) + 1;
      if (at > v.at) { v.at = at; }
    });
    if (lineFix) {
      var ll = lineCorrectionShape(lineFix);
      v.shapes[ll] = (v.shapes[ll] || 0) + 1;
      if (at > v.at) { v.at = at; }
    }
    // A doubtful read a reviewer confirmed: the read of that field is reliable on this layout.
    confirmed.forEach(function (x) {
      var line = x.field.replace(/_/g, ' ') + ' was read with low confidence but was correct, as a reviewer confirmed';
      v.shapes[line] = (v.shapes[line] || 0) + 1;
      if (at > v.at) { v.at = at; }
    });
    // A box a reviewer drew says where the value is printed on this vendor's layout.
    marked.forEach(function (x) {
      var line = x.field.replace(/_/g, ' ') + ' is printed ' + boxPlace(x.box) + ', as a reviewer marked it';
      v.shapes[line] = (v.shapes[line] || 0) + 1;
      if (at > v.at) { v.at = at; }
    });
  });
  var vendors = Object.keys(byVendor).map(function (k) { return byVendor[k]; })
    .filter(function (v) { return Object.keys(v.shapes).length; })
    .sort(function (a, b) { return b.at - a.at; });
  var text = '', used = 0, count = 0;
  vendors.forEach(function (v) {
    var name = promptSafeName(v.name);
    var block = 'WHAT REVIEWERS HAVE FOUND ON INVOICES FROM ' + name + '. Use only if this invoice is from '
      + name + '. These describe past reads, never values to copy.\n';
    Object.keys(v.shapes).sort(function (a, b) { return v.shapes[b] - v.shapes[a] || (a < b ? -1 : 1); }).forEach(function (line) {
      block += '- The ' + line + ' (' + v.shapes[line] + ' of ' + Math.max(v.reviewed, v.shapes[line]) + ' reviewed invoices).\n';
    });
    block += '\n';
    if (text.length + block.length > cap) { return; }
    text += block; used++;
    count += Object.keys(v.shapes).reduce(function (n, l) { return n + v.shapes[l]; }, 0);
  });
  return { text: text, vendors: used, corrections: count };
}

/* ---- Learning: the fixes reviewers keep making, applied before review ------------
 * The vendor memory above tells the model what KIND of mistake to watch for. This goes
 * further: a fix reviewers have made the same way on at least LEARN_MIN_TIMES invoices from
 * one vendor is applied by the pipeline itself, straight after extraction and before the
 * rules, so the next invoice from that vendor arrives already corrected.
 *
 * Two kinds, because they behave differently:
 *   - Fields that name or address a party, and the payment terms (LEARNED_FIELDS). They are
 *     the same on every invoice from a vendor, so the corrected value itself is applied.
 *     Never bank details, numbers, amounts, dates, currency or tax ids: a value that decides
 *     where money goes or how much is read from the page every time.
 *   - Line items, which differ on every invoice, so what is learned is the mistake, as a rule
 *     about rows: a kind of printed row reviewers keep removing ("Subtotal", "Shipping and
 *     handling"), rows with no amount that are the previous line's description running on,
 *     quantity and unit price read the wrong way round. A rule that changes the sum is kept
 *     only when the lines then add up to the invoice's own printed totals; otherwise the lines
 *     stay as read and a person looks, as before.
 *
 * Evidence is what people did on invoices they decided, from the rows FIN-LIST returns
 * (listedRow). A fix the pipeline made counts for nothing either way: a person approving it
 * is not a second person making it. A person who undoes a learned fix counts against it, so
 * a fix that turns out wrong stops being applied.
 */

var LEARN_MIN_TIMES = 3;

/** The fields a learned fix may change: party names, addresses and terms; nothing about the money. */
var LEARNED_FIELDS = ['vendor_name', 'bill_to', 'payment_terms'].concat(
  ['vendor', 'bill_to', 'remit_to', 'ship_to'].reduce(function (out, r) {
    return out.concat(ADDRESS_PARTS.map(function (p) { return r + '_address_' + p; }));
  }, []));

function learnNorm(v) {
  return v === null || v === undefined ? '' : String(v).trim().replace(/\s+/g, ' ').toLowerCase();
}

/** A vendor as read, compared loosely: case, spacing and punctuation do not make another vendor. */
function looseVendorKey(v) {
  return learnNorm(v).replace(/[^a-z0-9]/g, '');
}

/**
 * The kind of printed row a line is, so "Shipping & handling 12.50" on one invoice and on the
 * next are the same kind: lower case, digits as #, punctuation as spaces. '' for no text.
 */
function linePattern(description) {
  return learnNorm(description).replace(/[0-9]+/g, '#').replace(/[^a-z#]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
}

/** A line as FIN-LIST passes it on: [description, quantity, unit_price, amount]. */
function compactLine(l) {
  return [String((l && l.description) || '').slice(0, 80), l ? (l.quantity === undefined ? null : l.quantity) : null,
    l ? (l.unit_price === undefined ? null : l.unit_price) : null, l ? (l.amount === undefined ? null : l.amount) : null];
}

function lineFromCompact(c) {
  return Array.isArray(c) ? { description: c[0], quantity: c[1], unit_price: c[2], amount: c[3] } : (c || {});
}

/**
 * One invoice_extractions row (list_rows keyed by column id) as FIN-LIST passes it on: what the
 * check against invoices on file needs, and what the learning needs. Decided rows carry their
 * party fields (as stored, without boxes), the line items before and after a person corrected
 * them, and the kinds of row their final lines are. Undecided rows carry none of that: nobody
 * looked at them, so they teach nothing.
 */
function listedRow(e) {
  var p = (e && e.properties) || {};
  var f = null;
  try { f = p['KA4QOA-PX5KWB'] ? JSON.parse(p['KA4QOA-PX5KWB']) : null; } catch (x) { f = null; }
  if (!f || typeof f !== 'object' || Array.isArray(f)) { f = null; }
  var state = p['NGVEEZ-QZYAXK'] || null;
  var human = null, party = null, linesReview = null, patterns = null;
  if (f) {
    Object.keys(f).forEach(function (k) {
      if (f[k] && typeof f[k] === 'object' && (f[k].by === 'human' || f[k].bb === 'human' || f[k].ok === 'human')) { (human = human || {})[k] = f[k]; }
    });
    if (state === 'approved' || state === 'rejected' || human) {
      LEARNED_FIELDS.forEach(function (k) {
        var e2 = f[INVOICE_FIELDS[k]];
        if (!e2 || typeof e2 !== 'object') { return; }
        var keep = { v: e2.v === undefined ? null : e2.v };
        ['by', 'was', 'learned'].forEach(function (x) { if (e2[x] !== undefined) { keep[x] = e2[x]; } });
        (party = party || {})[INVOICE_FIELDS[k]] = keep;
      });
      var review = f[LINES_REVIEW_FIELD];
      if (review && review.by === 'human' && Array.isArray(f.line_items_was) && Array.isArray(f.line_items)) {
        linesReview = { was: f.line_items_was.slice(0, 60).map(compactLine), now: f.line_items.slice(0, 60).map(compactLine) };
      }
      if (state === 'approved' && Array.isArray(f.line_items)) {
        var seen = {};
        patterns = [];
        f.line_items.forEach(function (l) {
          var pt = linePattern(l && l.description);
          if (pt && !seen[pt] && patterns.length < 40) { seen[pt] = 1; patterns.push(pt); }
        });
      }
    }
  }
  var out = {
    id: e && e.id,
    drive_item_id: p['9WE8YL-EPJAO3'] || null,
    file_name: p['WWO2NY-WRVEGO'] || null,
    summary_json: p['MYO6LG-5WW64X'] || null,
    processed_at: p['W2WWD3-ZPLB2B'] || null,
    // Whether anyone has accepted this row: only approved rows vouch for bank details.
    review_state: state,
    // Only the fields a reviewer corrected, re-boxed or confirmed, for the vendor memory.
    human_fields: human
  };
  if (party) { out.party = party; }
  if (linesReview) { out.lines_review = linesReview; }
  if (patterns) { out.line_patterns = patterns; }
  return out;
}

/** The value the pipeline read for a stored field, before any person or learned fix changed it. */
function readOf(f) {
  if (!f || typeof f !== 'object') { return f; }
  if (f.learned && typeof f.learned === 'object') { return f.learned.was; }
  return f.by === 'human' ? f.was : f.v;
}

/** The vendor a row was read as (the key learned fixes are filed under). */
function rowReadVendor(r) {
  var f = r && r.party && r.party.Inv_Vendor_Name;
  if (f) { return readOf(f); }
  var s = r && r.summary_json;
  if (typeof s === 'string') { try { s = JSON.parse(s); } catch (e) { s = null; } }
  return s && s.vendor_name;
}

/**
 * What people did with a party field's read value on one decided row:
 * { read, outcome: 'changed' | 'kept', to } or null when the row says nothing about it.
 */
function fieldObservation(r, name) {
  var f = r && r.party && r.party[name];
  if (!f) { return null; }
  var read = readOf(f);
  if (!learnNorm(read)) { return null; }
  if (f.by === 'human' && learnNorm(f.v) !== learnNorm(read)) { return { read: read, outcome: 'changed', to: f.v }; }
  // The pipeline's own learned fix, approved unchanged: the person did not make it.
  if (f.learned && f.by !== 'human') { return null; }
  if (r.review_state === 'approved') { return { read: read, outcome: 'kept' }; }
  return null;
}

/**
 * What a person's correction of the line items did, row by row: the kinds of row removed, the
 * kinds added back, whether rows with no amount were joined to the line above, and whether
 * quantity and unit price were swapped. Lines are matched on kind and amount.
 */
function lineEdits(review) {
  var was = (review && review.was || []).map(lineFromCompact);
  var now = (review && review.now || []).map(lineFromCompact);
  var key = function (l) { var a = parseMoney(l.amount); return linePattern(l.description) + '|' + (a === null ? '' : a); };
  var pool = {};
  now.forEach(function (l, i) { var k = key(l); (pool[k] = pool[k] || []).push(i); });
  var used = {}, removed = [];
  was.forEach(function (l, i) {
    var k = key(l);
    if (pool[k] && pool[k].length) { used[pool[k].shift()] = 1; } else { removed.push(i); }
  });
  var added = now.filter(function (l, i) { return !used[i]; });
  var addedPatterns = {};
  added.forEach(function (l) { addedPatterns[linePattern(l.description)] = 1; });
  var out = { removed: {}, added: addedPatterns, merged: false, swapped: false };
  removed.forEach(function (i) {
    var l = was[i], pt = linePattern(l.description);
    // A row with no amount whose words now end the line above it ran on from that line.
    if (parseMoney(l.amount) === null && i > 0 && learnNorm(l.description)) {
      var prev = learnNorm(was[i - 1].description), mine = learnNorm(l.description);
      var joined = now.some(function (n) { var d = learnNorm(n.description); return d.indexOf(prev) !== -1 && d.indexOf(mine) !== -1; });
      if (joined) { out.merged = true; return; }
    }
    // A row whose kind came back (edited, not removed) is not a removal.
    if (pt && !addedPatterns[pt]) { out.removed[pt] = 1; }
  });
  was.forEach(function (w) {
    var q = parseMoney(w.quantity), u = parseMoney(w.unit_price), a = parseMoney(w.amount);
    if (q === null || u === null || q === u) { return; }
    if (now.some(function (n) { return parseMoney(n.amount) === a && parseMoney(n.quantity) === u && parseMoney(n.unit_price) === q; })) { out.swapped = true; }
  });
  return out;
}

/**
 * The fixes to apply, from the rows on file (listedRow): for each vendor, each party field's
 * read value people consistently changed, and each line rule people consistently applied.
 * A fix is learned when at least LEARN_MIN_TIMES invoices agree and they outnumber everything
 * that disagrees by more than three to one (the review app's suggestion rule, lib/suggest.ts).
 *
 * @returns { v: 1, fields: { vendorKey: { Inv_X: { fromNorm: { to, times, against } } } },
 *            lines: { vendorKey: [{ rule: 'drop' | 'merge' | 'swap', pattern?, times, against }] },
 *            names: { vendorKey: name } }
 */
function learnedFixes(rows) {
  var byVendor = {};
  (rows || []).forEach(function (r) {
    if (!r || r.review_state === 'withdrawn') { return; }
    var key = looseVendorKey(rowReadVendor(r));
    if (!key) { return; }
    (byVendor[key] = byVendor[key] || []).push(r);
  });
  var out = { v: 1, fields: {}, lines: {}, names: {} };
  var passes = function (times, against) { return times >= LEARN_MIN_TIMES && (against === 0 || times > 3 * against); };
  Object.keys(byVendor).forEach(function (vk) {
    var list = byVendor[vk];
    LEARNED_FIELDS.forEach(function (k) {
      var name = INVOICE_FIELDS[k], byFrom = {};
      list.forEach(function (r) {
        var o = fieldObservation(r, name);
        if (!o) { return; }
        var from = learnNorm(o.read);
        var b = byFrom[from] = byFrom[from] || { seen: 0, to: {} };
        b.seen++;
        if (o.outcome === 'changed') {
          var t = learnNorm(o.to);
          var tb = b.to[t] = b.to[t] || { n: 0, latest: null, at: '' };
          tb.n++;
          // The newest spelling people typed, as they typed it.
          var at = String(r.processed_at || '');
          if (tb.latest === null || at >= tb.at) { tb.latest = o.to; tb.at = at; }
        }
      });
      Object.keys(byFrom).forEach(function (from) {
        var b = byFrom[from], best = null;
        Object.keys(b.to).forEach(function (t) { if (!best || b.to[t].n > best.n) { best = b.to[t]; } });
        if (!best) { return; }
        var against = b.seen - best.n;
        if (!passes(best.n, against)) { return; }
        var fv = out.fields[vk] = out.fields[vk] || {};
        (fv[name] = fv[name] || {})[from] = { to: String(best.latest), times: best.n, against: against };
      });
    });
    // Line rules, from the invoices whose lines a person corrected.
    var drop = {}, dropBack = {}, merged = 0, swapped = 0, kept = {};
    list.forEach(function (r) {
      if (r.lines_review) {
        var ed = lineEdits(r.lines_review);
        Object.keys(ed.removed).forEach(function (pt) { drop[pt] = (drop[pt] || 0) + 1; });
        Object.keys(ed.added).forEach(function (pt) { dropBack[pt] = (dropBack[pt] || 0) + 1; });
        if (ed.merged) { merged++; }
        if (ed.swapped) { swapped++; }
      }
      (r.line_patterns || []).forEach(function (pt) { kept[pt] = (kept[pt] || 0) + 1; });
    });
    var rules = [];
    Object.keys(drop).forEach(function (pt) {
      // Against: approved invoices that kept a row of this kind, and corrections that put one back.
      var against = (kept[pt] || 0) + (dropBack[pt] || 0);
      if (passes(drop[pt], against)) { rules.push({ rule: 'drop', pattern: pt, times: drop[pt], against: against }); }
    });
    if (passes(merged, 0)) { rules.push({ rule: 'merge', times: merged, against: 0 }); }
    if (passes(swapped, 0)) { rules.push({ rule: 'swap', times: swapped, against: 0 }); }
    if (rules.length) { out.lines[vk] = rules; }
    if (out.fields[vk] || out.lines[vk]) {
      var newest = list.slice().sort(function (a, b) { return String(b.processed_at || '') < String(a.processed_at || '') ? -1 : 1; })[0];
      out.names[vk] = String(rowReadVendor(newest) || vk);
    }
  });
  return out;
}

/** Do the lines add up to the invoice's own printed totals? Needs lines with amounts and a printed figure. */
function linesReconcile(ex) {
  var lines = (ex && ex.line_items) || [];
  if (!lines.some(function (l) { return parseMoney(l && l.amount) !== null; })) { return false; }
  if (parseMoney(ex.subtotal) === null && parseMoney(ex.total) === null) { return false; }
  return invoiceTotalsFindings(ex).length === 0;
}

/**
 * Apply the learned fixes (learnedFixes) to one extraction, before the rules see it. Addresses
 * are flattened and the bill-to trimmed to its name first, as shapeInvoiceRecord does, because
 * that is the form the values were stored and corrected in.
 *
 * @returns { ex, applied: [{ field, was, now, times, against } | { field: 'line_items', rule, pattern?, rows, times }] }
 */
function applyLearnedFixes(ex, learned) {
  var x = flattenAddresses(JSON.parse(JSON.stringify(ex || {})));
  x.bill_to = billToName(x.bill_to, x.bill_to_address_street);
  var applied = [];
  if (!learned || typeof learned !== 'object') { return { ex: x, applied: applied }; }
  var vk = looseVendorKey(x.vendor_name);
  if (!vk) { return { ex: x, applied: applied }; }
  var fields = (learned.fields && learned.fields[vk]) || {};
  LEARNED_FIELDS.forEach(function (k) {
    var byFrom = fields[INVOICE_FIELDS[k]];
    var from = learnNorm(x[k]);
    if (!byFrom || !from || !byFrom[from]) { return; }
    var fix = byFrom[from];
    if (learnNorm(fix.to) === from) { return; }
    applied.push({ field: k, was: x[k], now: fix.to, times: fix.times, against: fix.against });
    x[k] = fix.to;
  });
  var rules = (learned.lines && learned.lines[vk]) || [];
  if (rules.length && Array.isArray(x.line_items) && x.line_items.length) {
    var lines = x.line_items.map(function (l) { var c = {}; Object.keys(l || {}).forEach(function (k) { c[k] = l[k]; }); return c; });
    // Sum-neutral rules first: joining run-on rows and swapping the two columns change no amount.
    rules.forEach(function (r) {
      if (r.rule === 'merge') {
        var joined = [], n = 0;
        lines.forEach(function (l) {
          var prev = joined[joined.length - 1];
          if (prev && parseMoney(l.amount) === null && parseMoney(l.quantity) === null && parseMoney(l.unit_price) === null
              && learnNorm(l.description)) {
            prev.description = String(prev.description || '') + ' ' + String(l.description).trim();
            n++;
          } else { joined.push(l); }
        });
        if (n) { lines = joined; applied.push({ field: 'line_items', rule: 'merge', rows: n, times: r.times }); }
      }
      if (r.rule === 'swap') {
        var s = 0;
        lines.forEach(function (l) {
          var q = parseMoney(l.quantity), u = parseMoney(l.unit_price);
          // Only where the read looks swapped: a fractional "quantity" over a whole "unit price".
          if (q !== null && u !== null && q !== Math.round(q) && u === Math.round(u)) {
            var t = l.quantity; l.quantity = l.unit_price; l.unit_price = t; s++;
          }
        });
        if (s) { applied.push({ field: 'line_items', rule: 'swap', rows: s, times: r.times }); }
      }
    });
    // Dropping rows changes the sum, so it stands only if the lines then add up to the printed totals.
    var drops = rules.filter(function (r) { return r.rule === 'drop'; });
    if (drops.length) {
      var gone = [], times = 0, patterns = [];
      var keep = lines.filter(function (l) {
        var pt = linePattern(l.description);
        var r = drops.filter(function (d) { return d.pattern === pt; })[0];
        if (!r) { return true; }
        gone.push(String(l.description || '').slice(0, 80));
        times = Math.max(times, r.times);
        if (patterns.indexOf(pt) === -1) { patterns.push(pt); }
        return false;
      });
      var trial = {};
      Object.keys(x).forEach(function (k) { trial[k] = x[k]; });
      trial.line_items = keep;
      if (gone.length && keep.length && linesReconcile(trial)) {
        lines = keep;
        applied.push({ field: 'line_items', rule: 'drop', pattern: patterns.join('; '), rows: gone.length, removed: gone.slice(0, 5), times: times });
      }
    }
    x.line_items = lines;
  }
  return { ex: x, applied: applied };
}

/** One line of the review reason for a learned fix, in words. */
function learnedFixMessage(a) {
  var n = a.times + ' earlier invoice' + (a.times === 1 ? '' : 's') + ' from this vendor';
  if (a.field !== 'line_items') {
    return 'Changed ' + a.field.replace(/_/g, ' ') + ' from "' + String(a.was) + '" to "' + String(a.now)
      + '", as reviewers did on ' + n;
  }
  if (a.rule === 'drop') {
    return 'Left out ' + a.rows + ' row' + (a.rows === 1 ? '' : 's') + ' that are not billed lines ("' + (a.removed || []).join('", "')
      + '"), as reviewers did on ' + n + '; the lines then add up to the printed totals';
  }
  if (a.rule === 'merge') { return 'Joined ' + a.rows + ' row' + (a.rows === 1 ? '' : 's') + ' with no amount to the line above, as reviewers did on ' + n; }
  return 'Swapped quantity and unit price on ' + a.rows + ' line' + (a.rows === 1 ? '' : 's') + ', as reviewers did on ' + n;
}

/* ---- A worked example for the model ------------------------------------------------- */

var WORKED_EXAMPLE_MAX_CHARS = 6000;

/** Words only, lower case, one space apart, padded: for finding a name inside a page's text. */
function wordsOnly(text) {
  return ' ' + String(text || '').replace(/<\?\d+>/g, ' ').toLowerCase().replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
}

/** A company name as words, without its legal suffix: 'Acme Widgets, Inc.' -> 'acme widgets'. */
function nameWords(name) {
  return wordsOnly(name).replace(new RegExp(' (' + 'inc|incorporated|ltd|limited|llc|plc|corp|corporation|co|gmbh|sa|bv|pty' + ') ', 'g'), ' ')
    .replace(/\s+/g, ' ').trim();
}

/**
 * Which earlier invoice to show the model as a worked example: the newest decided invoice whose
 * lines a person corrected, from the vendor whose name is printed on this page. The vendor is
 * not known before extraction, so it is found by name in the page's text; our own names (the
 * bill-to on every invoice) never count, and the longest name found wins. Null when no vendor
 * with a corrected invoice is named on the page.
 *
 * @returns { drive_item_id, vendor, file_name, lines: [[description, quantity, unit_price, amount]] } | null
 */
function workedExampleFor(rows, ocrText, ownNames) {
  var text = wordsOnly(ocrText);
  if (text.length < 3) { return null; }
  var own = (ownNames || DEFAULT_OWN_COMPANY_NAMES).map(nameWords);
  var best = null;
  (rows || []).forEach(function (r) {
    if (!r || !r.lines_review || r.review_state !== 'approved' || !r.drive_item_id) { return; }
    var names = [rowReadVendor(r)];
    var fv = r.party && r.party.Inv_Vendor_Name;
    if (fv && fv.v) { names.push(fv.v); }
    names.forEach(function (nm) {
      var w = nameWords(nm);
      if (w.length < 4 || own.indexOf(w) !== -1) { return; }
      if (text.indexOf(' ' + w + ' ') === -1) { return; }
      var at = String(r.processed_at || '');
      if (!best || w.length > best.len || (w.length === best.len && at > best.at)) {
        best = { len: w.length, at: at, row: r, vendor: String((fv && fv.v) || nm) };
      }
    });
  });
  if (!best) { return null; }
  return { drive_item_id: best.row.drive_item_id, vendor: best.vendor, file_name: best.row.file_name || null,
    lines: best.row.lines_review.now };
}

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
 * Lines that look copied from the worked example: the same description and amount as one of the
 * example's lines, with that amount printed nowhere on this page. The model is told never to
 * copy from the example; this is how a copy is caught if it does.
 */
function linesFromExample(ex, exampleLines, transcript) {
  var lines = (ex && ex.line_items) || [];
  if (!Array.isArray(exampleLines) || !exampleLines.length || !lines.length) { return []; }
  var tokens = tokenise(transcript);
  var theirs = {};
  exampleLines.forEach(function (c) {
    var l = lineFromCompact(c), a = parseMoney(l.amount);
    if (a !== null && a !== 0) { theirs[learnNorm(l.description) + '|' + a] = 1; }
  });
  return lines.filter(function (l) {
    var a = parseMoney(l && l.amount);
    if (a === null || a === 0 || !theirs[learnNorm(l && l.description) + '|' + a]) { return false; }
    return invoiceFieldConfidence(tokens, Math.abs(a)) === null;
  }).map(function (l) { return String(l.description || '').slice(0, 80); });
}

/* ---- Evidence, version 2 ------------------------------------------------------------ */

/**
 * What FIN-P files in Evidence/<drive_item_id>.json: the page words with their boxes (pageWords,
 * as before), and now also the tables the recogniser found (cell text per row), the PDF's own
 * text layer and the exact transcript the model read. The tables are what a worked example
 * shows; the transcript lets an extraction be run again on exactly what it saw. line_items is
 * added by the caller when the record could not keep every line.
 */
function evidenceRecord(evidence, tables, layerText, ocrText) {
  var out = evidence && typeof evidence === 'object' ? pageWords(evidence) : { v: 1, pages: [] };
  out.v = 2;
  out.tables = (Array.isArray(tables) ? tables : []).map(function (t) {
    return { page: (t && t.pageNumber) || 1, rows: ((t && t.rows) || []).map(function (r) {
      return ((r && r.cells) || []).map(function (c) { return c && c.text !== undefined && c.text !== null ? String(c.text) : ''; });
    }) };
  });
  out.text_layer = layerText ? String(layerText) : '';
  out.ocr_text = ocrText ? String(ocrText) : '';
  return out;
}

/**
 * One invoice a person has decided, as a regression case: the extraction with the person's
 * corrections in it, the confidences it was stored with, and the route and error codes the
 * rules give it today. Rebuilt from the stored row alone (summary_json, fields_json), because
 * that is what survives; the page text does not, so these cases check the RULES, not the read.
 * Null for a row nobody decided, or one whose lines were too many to store in full (the
 * arithmetic could not be re-checked faithfully).
 */
function invoiceRegressionCase(row) {
  if (!row || (row.review_state !== 'approved' && row.review_state !== 'rejected')) { return null; }
  var s = row.summary_json, f = row.fields_json;
  if (typeof s === 'string') { try { s = JSON.parse(s); } catch (e) { s = null; } }
  if (typeof f === 'string') { try { f = JSON.parse(f); } catch (e) { f = null; } }
  if (!s || !f || typeof f !== 'object') { return null; }
  var lines = Array.isArray(f.line_items) ? f.line_items : [];
  // A person who corrected the lines vouched for the stored list, however many the read found.
  var linesByHand = !!(f[LINES_REVIEW_FIELD] && f[LINES_REVIEW_FIELD].by === 'human');
  if (!linesByHand && (s.line_count || 0) > lines.length) { return null; }
  var ex = {
    document_kind: s.document_kind || 'invoice',
    vendor_country: s.vendor_country || null, bill_to_country: s.bill_to_country || null,
    paid_invoice_numbers: s.paid_invoice_numbers || [],
    line_items: lines.map(function (l) { return { description: l.description, quantity: l.quantity, unit_price: l.unit_price, amount: l.amount }; }),
  };
  var confidence = {};
  Object.keys(INVOICE_FIELDS).forEach(function (k) {
    var e = f[INVOICE_FIELDS[k]];
    if (!e || typeof e !== 'object') { return; }
    ex[k] = e.v;
    confidence[k] = e.by === 'human' || e.ok === 'human' ? 1 : (typeof e.c === 'number' ? e.c : null);
  });
  // The currency as WF-I resolved it: a '$' from a Canadian vendor is CAD on the stored row.
  if (s.currency && /^[A-Z]{3}$/.test(s.currency)) { ex.currency = s.currency; }
  return {
    id: row.drive_item_id || row.file_name, file_name: row.file_name || null,
    vendor: s.vendor_name || null, decision: row.review_state,
    corrected: humanCorrections(f).map(function (x) { return x.field; }).concat(linesByHand ? ['line_items'] : []),
    ex: ex, confidence: confidence,
  };
}

/**
 * The summary and the checks after a person's corrections. FIN-API wrote the corrected values
 * into fields_json but left summary_json as it was read, so the queue, the duplicate check
 * and anything downstream went on showing the old vendor, number, date or total. This
 * rebuilds the extraction from the stored fields (corrections included), runs the rules on
 * it, and returns the summary those values give, the date fields with their standard form
 * worked out again, and what the rules find now.
 *
 * Checks that need other invoices (duplicates, payments, bank history) and approval limits are
 * not run here: they need the table and the config, and FIN-P runs them on the next intake.
 */
/** Where a reviewer's correction of the document kind is kept in fields_json: { v, by: 'human', was }. */
var DOCUMENT_KIND_FIELD = 'Inv_Document_Kind';
/** Every kind the extraction may give, in the order the review app offers them. */
var DOCUMENT_KINDS = ['invoice', 'receipt', 'payment_confirmation', 'credit_note', 'statement', 'purchase_order', 'quote', 'not_a_bill'];

function reviseAfterReview(summaryJson, fieldsJson, rules) {
  var s = summaryJson, f = fieldsJson;
  if (typeof s === 'string') { try { s = JSON.parse(s); } catch (e) { s = null; } }
  if (typeof f === 'string') { try { f = JSON.parse(f); } catch (e) { f = null; } }
  if (!f || typeof f !== 'object' || Array.isArray(f)) { return null; }
  s = s && typeof s === 'object' ? s : {};
  // A person's kind wins over the read's; anything not a known kind is ignored.
  var kindFix = f[DOCUMENT_KIND_FIELD];
  var kind = kindFix && typeof kindFix === 'object' && DOCUMENT_KINDS.indexOf(String(kindFix.v)) !== -1
    ? String(kindFix.v) : (s.document_kind || 'invoice');
  var ex = {
    document_kind: kind,
    vendor_country: s.vendor_country || null, bill_to_country: s.bill_to_country || null,
    paid_invoice_numbers: s.paid_invoice_numbers || [],
    line_items: (Array.isArray(f.line_items) ? f.line_items : []).map(function (l) {
      return { description: l.description, quantity: l.quantity, unit_price: l.unit_price, amount: l.amount };
    }),
  };
  var confidence = {};
  Object.keys(INVOICE_FIELDS).forEach(function (k) {
    var e = f[INVOICE_FIELDS[k]];
    if (!e || typeof e !== 'object') { return; }
    ex[k] = e.v;
    confidence[k] = e.by === 'human' || e.ok === 'human' ? 1 : (typeof e.c === 'number' ? e.c : null);
  });
  var v = validateInvoice(ex, confidence, DEFAULT_FLOOR, {});
  // The Rules page's warn-only findings stay warnings after a correction too.
  applyWarnOnly(v, rules && typeof rules === 'object' ? rules : null);
  var summary = {};
  Object.keys(s).forEach(function (k) { summary[k] = s[k]; });
  summary.document_kind = kind;
  summary.vendor_name = ex.vendor_name || null;
  summary.invoice_number = ex.invoice_number || null;
  summary.invoice_date = v.invoice_date_iso;
  summary.due_date = v.due_date_iso;
  summary.currency = v.currency;
  summary.total = parseMoney(ex.total);
  summary.balance_due = parseMoney(ex.balance_due);
  summary.payable = v.payable;
  summary.invoice_key = v.invoice_key;
  summary.bank_ref = invoiceBankRef(ex);
  summary.paid_invoice_keys = (ex.paid_invoice_numbers || []).map(function (n) { return invoiceKey(ex.vendor_name, n); }).filter(Boolean);
  summary.date_order = v.date_order;
  if (ex.line_items.length > (s.line_count || 0)) { summary.line_count = ex.line_items.length; }
  var fields = {};
  Object.keys(f).forEach(function (k) { fields[k] = f[k]; });
  [['invoice_date', v.invoice_date_iso], ['due_date', v.due_date_iso]].forEach(function (d) {
    var e = fields[INVOICE_FIELDS[d[0]]];
    if (!e || typeof e !== 'object') { return; }
    var copy = {};
    Object.keys(e).forEach(function (x) { copy[x] = e[x]; });
    delete copy.iso; delete copy.assumed;
    if (d[1]) { copy.iso = d[1]; }
    if (d[1] && v.date_order && v.date_order.indexOf('assumed') === 0) { copy.assumed = true; }
    fields[INVOICE_FIELDS[d[0]]] = copy;
  });
  var changed = ['vendor_name', 'invoice_number', 'invoice_date', 'due_date', 'currency', 'total', 'balance_due', 'invoice_key', 'bank_ref', 'payable']
    .filter(function (k) { return JSON.stringify(s[k] === undefined ? null : s[k]) !== JSON.stringify(summary[k] === undefined ? null : summary[k]); });
  return {
    summary: summary, fields: fields, changed: changed,
    recheck: { errors: v.errors, warnings: v.warnings, checks: v.checks },
  };
}

/** What the rules make of a case today: its route and the distinct error codes, sorted. */
function runInvoiceRegression(c, envRows) {
  var v = validateInvoice(c.ex, c.confidence, readFloor(envRows).floor, {
    autoApproveLimits: readApprovalLimits(envRows),
    ownCompanyNames: readListSetting(envRows, 'own_company_names', DEFAULT_OWN_COMPANY_NAMES),
  });
  var codes = {};
  v.errors.forEach(function (e) { if (e.code) { codes[e.code] = true; } });
  return { route: v.route, codes: Object.keys(codes).sort() };
}

/**
 * The regression set: every decided invoice (the newest row per file), with what the rules
 * give it now recorded as expected. Built from an export of invoice_extractions; it holds
 * real vendor data, so it lives outside the repository.
 */
function invoiceRegressionSet(rows, envRows) {
  var newest = {};
  (rows || []).forEach(function (r) {
    var c = invoiceRegressionCase(r);
    if (!c) { return; }
    var at = Date.parse(r.processed_at) || 0;
    if (!newest[c.id] || at >= newest[c.id].at) { newest[c.id] = { at: at, c: c }; }
  });
  return Object.keys(newest).sort().map(function (k) {
    var c = newest[k].c;
    c.expected = runInvoiceRegression(c, envRows);
    return c;
  });
}

/** Cases whose route or error codes the current rules change. Empty means nothing moved. */
function checkInvoiceRegressions(cases, envRows) {
  var out = [];
  (cases || []).forEach(function (c) {
    var got = runInvoiceRegression(c, envRows);
    var want = c.expected || {};
    if (got.route !== want.route || got.codes.join() !== (want.codes || []).join()) {
      out.push({ id: c.id, file_name: c.file_name, decision: c.decision, corrected: c.corrected, expected: want, actual: got });
    }
  });
  return out;
}

/* ---- Where each field is on the page ------------------------------------- */

/** The evidence's words in reading order, each with its page and box; words with no box are left out. */
function evidenceWords(evidence) {
  var out = [];
  ((evidence && evidence.pages) || []).forEach(function (p) {
    (p.blocks || []).forEach(function (b) {
      (b.lines || []).forEach(function (l) {
        (l.words || []).forEach(function (w) {
          if (!w || !w.text || !w.box || typeof w.box.left !== 'number') { return; }
          out.push({ t: String(w.text), n: normaliseWord(w.text), page: p.number || 1, box: w.box });
        });
      });
    });
  });
  return out;
}

function round4(n) { return Math.round(n * 10000) / 10000; }

/** One box around a run of words on one page. */
function unionBox(run) {
  var l = 1, t = 1, r = 0, b = 0;
  run.forEach(function (w) {
    l = Math.min(l, w.box.left); t = Math.min(t, w.box.top);
    r = Math.max(r, w.box.left + w.box.width); b = Math.max(b, w.box.top + w.box.height);
  });
  return { page: run[0].page, left: round4(l), top: round4(t), width: round4(r - l), height: round4(b - t) };
}

/**
 * Where a value was printed: the first run of words on one page that spells it, spacing and
 * punctuation ignored ('GB82 HBUK 4003...' or 'SWIFT:HBUKGB4141B' for an IBAN or SWIFT), a
 * money figure in any way an invoice prints it, a date in either day/month order. Null when
 * it cannot be found, and then nothing is drawn: a box in the wrong place is worse than none.
 */
function locateField(words, value, field, accept) {
  if (value === null || value === undefined || value === '') { return null; }
  // accept, when given, turns down a place that is the wrong one (an address part printed in
  // another address); the search goes on to the next place the value is printed.
  var ok = function (bx) { return !accept || accept(bx); };
  // A tax rate is printed as a percentage ('13%', 'HST 13 %'). As a bare figure it is too short
  // to place, which marked Lakeside Promotions's 13% "not on the page" though it was read right.
  if (field === 'tax_rate') {
    var rate = parseFloat(String(value).replace(/%/g, ''));
    if (isFinite(rate)) {
      for (var q = 0; q < words.length; q++) {
        var m = /^[(\[]?(\d+(?:\.\d+)?)(%?)[)\],;:]*$/.exec(words[q].t || '');
        if (!m || parseFloat(m[1]) !== rate) { continue; }
        if (m[2]) { return unionBox([words[q]]); }
        var nx = words[q + 1];
        if (nx && nx.page === words[q].page && /^%/.test(nx.t || '')) { return unionBox([words[q], nx]); }
      }
    }
    return null;
  }
  var targets;
  if (typeof value === 'number' && isFinite(value)) {
    var fixed = Math.abs(value).toFixed(2), grouped = fixed.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    targets = [grouped, fixed, String(Math.abs(value)), grouped.replace(/\.00$/, '')]
      // A bare '0' or '20' could be any number on the page (a page number, a percentage): a
      // short figure is placed only in its full money form.
      .filter(function (t) { return normaliseWord(t).length >= 3; });
  } else {
    targets = [String(value)];
  }
  for (var k = 0; k < targets.length; k++) {
    var target = normaliseWord(targets[k]);
    if (!target) { continue; }
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      if (!w.n) { continue; }
      // A label printed against its value: the value ends the word.
      if (w.n.length > target.length && w.n.slice(-target.length) === target && /[:#]/.test(w.t) && ok(unionBox([w]))) { return unionBox([w]); }
      if (target.indexOf(w.n) !== 0) { continue; }
      var acc = '', run = [];
      for (var j = i; j < words.length && words[j].page === w.page; j++) {
        if (!words[j].n) { run.push(words[j]); continue; }
        acc += words[j].n; run.push(words[j]);
        if (acc === target) { if (ok(unionBox(run))) { return unionBox(run); } break; }
        if (target.indexOf(acc) !== 0) { break; }
      }
    }
  }
  if (field === 'invoice_date' || field === 'due_date') {
    var want = {};
    [true, false].forEach(function (df) { var p = parseInvoiceDate(value, df); if (p) { want[p.iso] = true; } });
    // A date's words are numbers (with their separators or an ordinal), months or weekdays:
    // 'SWIFT:HBUKGB4141B' holds a digit and is not part of one. The tail is one character
    // class, not nested repeats, so a long run of digits cannot make the test backtrack.
    var datey = function (t) { return /^[(\[]?\d{1,4}(st|nd|rd|th)?[\-\/.,:;)\]]*[\d\-\/.,]*$/i.test(t) || /^[\-\/.,]+$/.test(t)
      || MONTHS.indexOf(t.toLowerCase().replace(/[^a-z]/g, '').slice(0, 3)) !== -1 || /^(mon|tue|wed|thu|fri|sat|sun)/i.test(t); };
    var best = null;
    for (var a = 0; a < words.length; a++) {
      for (var n = 1; n <= 7 && a + n <= words.length; n++) {
        var seg = words.slice(a, a + n);
        if (seg[seg.length - 1].page !== seg[0].page || !datey(seg[seg.length - 1].t)) { break; }
        var str = seg.map(function (x) { return x.t; }).join(' ').replace(/^[(\[]+|[,;:.)\]\-\/\s]+$/g, '');
        var hit = [true, false].some(function (df) { var p = parseInvoiceDate(str, df); return p && want[p.iso] && !p.monthOnly; });
        // The shortest run that reads as the day; the first of those on the page.
        if (hit) { if (!best || n < best.length) { best = seg; } break; }
      }
    }
    if (best) { return unionBox(best); }
  }
  return null;
}

/**
 * Every word the recogniser read, with its box, compact enough to keep beside the invoice:
 * { v: 1, pages: [{ n, w: [[text, left, top, width, height, confidence], ...] }] }, fractions
 * of the page to 4 places. The review app reads it to fill a field from a box drawn on the page.
 */
function pageWords(evidence) {
  var pages = [];
  ((evidence && evidence.pages) || []).forEach(function (p) {
    var w = [];
    (p.blocks || []).forEach(function (b) {
      (b.lines || []).forEach(function (l) {
        (l.words || []).forEach(function (x) {
          if (!x || !x.text || !x.box || typeof x.box.left !== 'number') { return; }
          w.push([String(x.text), round4(x.box.left), round4(x.box.top), round4(x.box.width), round4(x.box.height),
            typeof x.confidence === 'number' ? Math.round(x.confidence * 100) / 100 : null]);
        });
      });
    });
    pages.push({ n: p.number || pages.length + 1, w: w });
  });
  return { v: 1, pages: pages };
}

/**
 * Each stored field with where it was printed, as b: { page, left, top, width, height } in
 * fractions of the page, for the review app to draw on the document. Fields that cannot be
 * found get no b. A person's correction keeps the box of the value it replaced, which is where
 * on the page they were looking. Returns a new fields object.
 */
/**
 * Where an address part belongs: on the rows just below its own address's street (or, for the
 * bill-to, its name), in that column. Without it the first place a value was printed won, and a
 * customer in the vendor's city had its city, state and country boxed in the vendor's letterhead
 * (98 of 398 bill-to address boxes on file sat exactly on the vendor's). Null when the part is
 * not an address part, or its address has no anchor on the page.
 */
function addressPartAccept(k, out) {
  var m = /^Inv_(.+)_Address_(City|Region|Postal_Code|Country)$/.exec(k);
  if (!m) { return null; }
  var street = out['Inv_' + m[1] + '_Address_Street'];
  var name = m[1] === 'Bill_To' ? out.Inv_Bill_To : null;
  var a = (street && street.b) || (name && name.b) || null;
  if (!a) { return null; }
  return function (bx) {
    return bx.page === a.page && bx.top >= a.top - 0.005 && bx.top <= a.top + 0.12
      && bx.left >= a.left - 0.05 && bx.left <= a.left + 0.45;
  };
}

function invoiceFieldBoxes(fields, evidence) {
  var words = evidenceWords(evidence);
  var out = {};
  // Streets and the bill-to name first: the other parts of each address are placed near them.
  var first = function (k) { return /_Address_Street$/.test(k) || k === 'Inv_Bill_To' ? 0 : 1; };
  Object.keys(fields || {}).sort(function (a, b) { return first(a) - first(b); }).forEach(function (k) {
    var f = fields[k];
    // A box a reviewer drew is theirs, and is never replaced by one worked out here.
    if (!f || typeof f !== 'object' || Array.isArray(f) || !('v' in f) || !words.length || f.bb === 'human') { out[k] = f; return; }
    var byName = null;
    Object.keys(INVOICE_FIELDS).forEach(function (n) { if (INVOICE_FIELDS[n] === k) { byName = n; } });
    var accept = addressPartAccept(k, out);
    var box = locateField(words, f.by === 'human' && f.was !== undefined && f.was !== null ? f.was : f.v, byName, accept);
    var copy = {};
    Object.keys(f).forEach(function (x) { copy[x] = f[x]; });
    if (box) { copy.b = box; } else if (accept) { delete copy.b; }
    out[k] = copy;
  });
  // Back in the order the fields came in.
  var ordered = {};
  Object.keys(fields || {}).forEach(function (k) { ordered[k] = out[k]; });
  return ordered;
}

/**
 * Boxes for an invoice read before FIN-P kept them (FIN-BOXES): its stored fields_json with a
 * box added to each field found in a fresh OCR of the file, and the page words for Evidence.
 * Values, confidences and reviewers' marks are left exactly as they are; only b is added.
 * Returns { fields_json, words_json, boxed }; boxed is 0 when nothing could be placed, and
 * then nothing should be written.
 */
function backfillFieldBoxes(fieldsJson, evidence) {
  var fields = null;
  try { fields = typeof fieldsJson === 'string' ? JSON.parse(fieldsJson) : fieldsJson; } catch (e) { fields = null; }
  if (!fields || typeof fields !== 'object' || Array.isArray(fields) || !evidence || typeof evidence !== 'object') {
    return { fields_json: typeof fieldsJson === 'string' ? fieldsJson : JSON.stringify(fieldsJson || {}), words_json: '', boxed: 0 };
  }
  var withBoxes = invoiceFieldBoxes(fields, evidence), boxed = 0;
  Object.keys(withBoxes).forEach(function (k) { var f = withBoxes[k]; if (f && f.b && !(fields[k] && fields[k].b)) { boxed++; } });
  return { fields_json: JSON.stringify(withBoxes), words_json: JSON.stringify(pageWords(evidence)), boxed: boxed };
}

/**
 * The invoices FIN-BOXES should give boxes to: the newest row per file whose fields_json has
 * fields and no box on any of them. Rows are list_rows elements keyed by column id.
 */
function rowsNeedingBoxes(rows) {
  var newest = {};
  (rows || []).forEach(function (r) {
    var p = (r && r.properties) || {};
    var d = p['9WE8YL-EPJAO3'];
    if (!d) { return; }
    var at = String(p['W2WWD3-ZPLB2B'] || '');
    if (!newest[d] || at > newest[d].at || (at === newest[d].at && Number(r.id) > Number(newest[d].r.id))) { newest[d] = { at: at, r: r }; }
  });
  var out = [];
  Object.keys(newest).forEach(function (d) {
    var r = newest[d].r, p = r.properties, f = null;
    try { f = JSON.parse(p['KA4QOA-PX5KWB']); } catch (e) { f = null; }
    if (!f || typeof f !== 'object') { return; }
    var keys = Object.keys(f).filter(function (k) { return f[k] && typeof f[k] === 'object' && !Array.isArray(f[k]) && 'v' in f[k]; });
    if (!keys.length || keys.some(function (k) { return f[k].b; })) { return; }
    out.push({ row_id: String(r.id), drive_item_id: d, file_name: p['WWO2NY-WRVEGO'] || null, fields_json: p['KA4QOA-PX5KWB'] });
  });
  out.sort(function (a, b) { return Number(a.row_id) - Number(b.row_id); });
  return out;
}

/* ---- Fitting a row into its cell ---------------------------------------- */

/**
 * A fields_json cell holds about 4,000 characters of its text as written: 3,956 were stored,
 * and a Lucerne Creative record of 4,198 was refused with "value exceed the maximum number of
 * characters allowed in a cell". fields_json with a box on every field, four addresses and a
 * few lines reaches that, and a refused write loses the whole row.
 */
var CELL_MAX_CHARS = 3900;

/**
 * fields_json brought under the cell limit by giving up the least useful things first, never
 * a value that decides a payment: the copy of lines replaced by a reviewer, the old bill-to
 * block, the boxes on address parts, the ship-to address, long line descriptions, then the
 * boxes on fields that do not decide the payment, then the last lines (the count is kept).
 * What was given up is recorded under _fit. Returns { fields, dropped }.
 */
function fitFieldsToCell(fields, max) {
  var cap = typeof max === 'number' ? max : CELL_MAX_CHARS;
  var f = fields;
  if (typeof f === 'string') { try { f = JSON.parse(f); } catch (e) { return { fields: fields, dropped: [] }; } }
  if (!f || typeof f !== 'object' || Array.isArray(f)) { return { fields: fields, dropped: [] }; }
  var out = JSON.parse(JSON.stringify(f));
  var dropped = [];
  var size = function () { return JSON.stringify(out).length; };
  if (size() <= cap) { return { fields: out, dropped: dropped }; }
  var keys = function (re) { return Object.keys(out).filter(function (k) { return re.test(k); }); };
  var unbox = function (k) { if (out[k] && out[k].b && out[k].bb !== 'human') { delete out[k].b; return true; } return false; };
  var steps = [
    ['reviewer-replaced lines', function () { if (out.line_items_was !== undefined) { delete out.line_items_was; return true; } return false; }],
    ['old bill-to block', function () { var e = out.Inv_Bill_To; if (e && e.was_block !== undefined) { delete e.was_block; return true; } return false; }],
    ['ship-to address boxes', function () { return keys(/^Inv_Ship_To_Address_/).map(unbox).some(Boolean); }],
    ['bill-to address boxes', function () { return keys(/^Inv_Bill_To_Address_/).map(unbox).some(Boolean); }],
    ['remit-to address boxes', function () { return keys(/^Inv_Remit_To_Address_/).map(unbox).some(Boolean); }],
    ['vendor address boxes', function () { return keys(/^Inv_Vendor_Address_/).map(unbox).some(Boolean); }],
    ['ship-to address', function () { var k = keys(/^Inv_Ship_To_Address_/); k.forEach(function (x) { delete out[x]; }); return k.length > 0; }],
    ['long line descriptions', function () {
      var cut = false;
      (out.line_items || []).forEach(function (l) { if (l && l.description && l.description.length > 60) { l.description = l.description.slice(0, 57) + '...'; cut = true; } });
      return cut;
    }],
    ['boxes on fields that do not decide the payment', function () {
      var keep = { Inv_Vendor_Name: 1, Inv_Invoice_Number: 1, Inv_Invoice_Date: 1, Inv_Due_Date: 1, Inv_Total: 1, Inv_Currency: 1,
        Inv_Bank_Account_Number: 1, Inv_Bank_IBAN: 1, Inv_Bank_Sort_Code: 1, Inv_Bank_Routing_Number: 1, Inv_Bank_SWIFT: 1 };
      return Object.keys(out).filter(function (k) { return !keep[k]; }).map(unbox).some(Boolean);
    }],
  ];
  // The note of what was given up is part of the row, so it is in place while the row is measured.
  out._fit = { dropped: dropped };
  for (var i = 0; i < steps.length && size() > cap; i++) {
    if (steps[i][1]()) { dropped.push(steps[i][0]); }
  }
  // Last: lines from the end, so the cell is never refused. The arithmetic was checked on all
  // of them when the invoice was read; only what is shown is shortened, and that is said.
  var lines = Array.isArray(out.line_items) ? out.line_items : [];
  var total = lines.length;
  if (size() > cap && lines.length) { dropped.push('lines after the first ' + lines.length + ' of ' + total); }
  while (size() > cap && lines.length > 0) {
    lines.pop();
    dropped[dropped.length - 1] = 'lines after the first ' + lines.length + ' of ' + total;
  }
  if (!dropped.length) { delete out._fit; }
  // Still too large means a value that cannot be shortened safely; said, so the write's refusal is explained.
  if (size() > cap) { out._fit = { dropped: dropped, over: true }; }
  return { fields: out, dropped: dropped };
}

/* ---- Reading again what is already on file ------------------------------ */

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

/**
 * A stored invoice brought up to what the extraction reads today, without changing what was
 * decided on it. Only what the row does not have is added: fields it never had (the address
 * parts), the standard form of a date whose printed value is the same, and the bill-to as a
 * name where the old field held the whole address block. Every value already stored stays as
 * it is, and anything a reviewer touched (corrected, confirmed, redrawn) is never changed, so
 * the findings and decisions on the row still describe what is shown.
 */
function refreshFromReread(oldFields, newFields) {
  var o = oldFields, n = newFields;
  if (typeof o === 'string') { try { o = JSON.parse(o); } catch (e) { o = null; } }
  if (typeof n === 'string') { try { n = JSON.parse(n); } catch (e) { n = null; } }
  if (!o || typeof o !== 'object' || Array.isArray(o) || !n || typeof n !== 'object') { return null; }
  var out = {}, added = [];
  Object.keys(o).forEach(function (k) { out[k] = o[k]; });
  var touched = function (e) { return e && (e.by === 'human' || e.ok === 'human' || e.bb === 'human'); };
  Object.keys(INVOICE_FIELDS).forEach(function (name) {
    var k = INVOICE_FIELDS[name], was = o[k], now = n[k];
    if (!now || typeof now !== 'object' || !('v' in now)) { return; }
    if (was === undefined) { out[k] = now; added.push(k); return; }
    if (!was || typeof was !== 'object' || touched(was)) { return; }
    if ((name === 'invoice_date' || name === 'due_date') && !was.iso && now.iso
        && normaliseWord(was.v) === normaliseWord(now.v)) {
      var d = {};
      Object.keys(was).forEach(function (x) { d[x] = was[x]; });
      d.iso = now.iso;
      if (now.assumed) { d.assumed = true; }
      out[k] = d; added.push(k + '.iso');
    }
    if (name === 'bill_to') {
      var trimmed = billToName(was.v, n.Inv_Bill_To_Address_Street && n.Inv_Bill_To_Address_Street.v);
      if (trimmed !== was.v) {
        var b = {};
        Object.keys(was).forEach(function (x) { b[x] = was[x]; });
        b.v = trimmed; b.was_block = was.v;
        if (now.b && normaliseWord(now.v) === normaliseWord(trimmed)) { b.b = now.b; }
        out[k] = b; added.push(k);
      }
    }
  });
  out._reread = { at: new Date().toISOString(), added: added.length };
  return { fields: out, added: added };
}

/* ---- "Read it again" from the review app (added 2026-12-10) --------------------------------
 *
 * A person asks for an open invoice to be read again. FIN-REREAD-ONE (mode 'replace') reads the
 * page words kept in Evidence (no second OCR) with WF-I, then replaceFromReread puts the new read
 * in place of what the machine read before. Anything a person did stays: a corrected,
 * confirmed or redrawn field, edited line items, a corrected document kind, the decisions. The
 * findings of the first read (duplicates, PO, vendor, limits) stay too; the rules are run again
 * on the new values and kept as validation_json.after_review, the same way as after a
 * correction, so what holds the invoice describes what is shown.
 */
var REREAD_OPEN_STATES = { pending: 1, awaiting_approval: 1 };

/**
 * The findings WF-I works out from the page alone, so a fresh read of the same page settles them.
 * Every other finding of the first read (duplicates, payments, bank history, new vendor, the
 * purchase order and NetSuite checks, which FIN-P adds) stays after a re-read until a person
 * deals with it. Fail closed: a code missing here is kept, never dropped.
 */
var REREAD_SETTLES = ['MISSING_REQUIRED', 'UNKNOWN_CURRENCY', 'TAX_RATE_MISMATCH', 'BAD_DATE', 'VENDOR_IS_CUSTOMER',
  'BILLED_TO_OTHER_COMPANY', 'VAT_CHECKSUM', 'IBAN_CHECKSUM', 'BAD_SORT_CODE', 'ROUTING_CHECKSUM', 'NOT_ON_PAGE', 'NOT_A_BILL',
  'DUE_BEFORE_INVOICE', 'DUE_DATE_IMPLAUSIBLE', 'DUE_DATE_TERMS_MISMATCH', 'DOES_NOT_ADD_UP', 'SUSPECTED_MISREAD',
  'NO_PAGE_TEXT', 'LINE_FROM_EXAMPLE', 'CUSTOM_FIELD_MISSING', 'CUSTOM_FIELD_UNSURE', 'FIELD_SETTINGS_BROKEN'];

function rereadTouched(e) { return !!(e && typeof e === 'object' && (e.by === 'human' || e.ok === 'human' || e.bb === 'human')); }

/** The stored fields with the new read in place of the machine's, keeping what people did. */
function replaceFromReread(oldFields, newFields) {
  var o = oldFields, n = newFields;
  if (typeof o === 'string') { try { o = JSON.parse(o); } catch (e) { o = null; } }
  if (typeof n === 'string') { try { n = JSON.parse(n); } catch (e) { n = null; } }
  if (!o || typeof o !== 'object' || Array.isArray(o) || !n || typeof n !== 'object' || Array.isArray(n)) { return null; }
  var out = {}, changed = [];
  Object.keys(o).forEach(function (k) { out[k] = o[k]; });
  var isField = function (k) { return /^Inv_/.test(k) || k.indexOf(CUSTOM_PREFIX) === 0; };
  var keep = {}; keep[LINES_REVIEW_FIELD] = 1; keep[DOCUMENT_KIND_FIELD] = 1;
  var keys = {};
  Object.keys(o).concat(Object.keys(n)).forEach(function (k) { if (isField(k) && !keep[k]) { keys[k] = 1; } });
  Object.keys(keys).forEach(function (k) {
    var was = o[k], now = n[k];
    if (rereadTouched(was)) { return; }
    var nowOk = now && typeof now === 'object' && 'v' in now;
    if (!nowOk) {
      // The new read did not find it: the old machine value goes, so nothing unread is shown as read.
      if (was !== undefined) { delete out[k]; changed.push(k); }
      return;
    }
    if (JSON.stringify(was === undefined ? null : was.v) !== JSON.stringify(now.v)) { changed.push(k); }
    out[k] = now;
  });
  // Line items: a person's edit stands; otherwise the new read's lines.
  var linesEdited = o.line_items_was !== undefined || (o[LINES_REVIEW_FIELD] && o[LINES_REVIEW_FIELD].by === 'human');
  if (!linesEdited && Array.isArray(n.line_items)) {
    if (JSON.stringify(o.line_items || []) !== JSON.stringify(n.line_items)) { changed.push('line_items'); }
    out.line_items = n.line_items;
  }
  delete out._fit;
  return { fields: out, changed: changed };
}

/**
 * FIN-REREAD-ONE mode 'replace': what to write for one invoice. rows are invoice_extractions
 * read after WF-I answered, so a decision made meanwhile is seen. Writes nothing (write: false,
 * skipped says why) for an invoice not on file, settled, or a read that cannot be used.
 */
function rereadReplacePlan(rows, driveItemId, read, evidence, rules, by, now) {
  var C = { drive: '9WE8YL-EPJAO3', fields: 'KA4QOA-PX5KWB', valid: 'OZLW2E-6OGXGW', summary: 'MYO6LG-5WW64X', state: 'NGVEEZ-QZYAXK', at: 'W2WWD3-ZPLB2B' };
  var no = function (why) { return { write: false, skipped: why, row_id: '', fields_json: '', summary_json: '', validation_json: '' }; };
  var d = String(driveItemId || '');
  var row = null;
  (rows || []).forEach(function (r) {
    var p = (r && r.properties) || {};
    if (!d || String(p[C.drive] || '') !== d) { return; }
    var at = String(p[C.at] || '');
    var best = row ? String(row.properties[C.at] || '') : null;
    if (!row || at > best || (at === best && Number(r.id) > Number(row.id))) { row = r; }
  });
  if (!row) { return no('not on file'); }
  var p = row.properties;
  var state = String(p[C.state] || '');
  if (!REREAD_OPEN_STATES[state]) { return no('the invoice is ' + (state ? state.replace(/_/g, ' ') : 'settled') + ', so it is not read again'); }
  var fresh = read && read.fields_json !== undefined ? read.fields_json : null;
  if (typeof fresh === 'string') { try { fresh = JSON.parse(fresh); } catch (e) { fresh = null; } }
  if (!fresh || typeof fresh !== 'object' || Array.isArray(fresh)) { return no('the new read could not be used'); }
  if (evidence && typeof evidence === 'object') { fresh = invoiceFieldBoxes(fresh, evidence); }
  var merged = replaceFromReread(p[C.fields], fresh);
  if (!merged) { return no('the stored fields could not be read'); }
  var revised = reviseAfterReview(p[C.summary], merged.fields, rules);
  if (!revised) { return no('the stored fields could not be read'); }
  var valid;
  try { valid = JSON.parse(p[C.valid] || '{}'); } catch (e) { valid = null; }
  if (!valid || typeof valid !== 'object' || Array.isArray(valid)) { return no('the stored findings could not be read'); }
  var at = now || new Date().toISOString();
  // What holds the invoice after the re-read: the re-check on what is now shown, the fresh read's
  // own findings (WF-I runs checks the re-check cannot, such as who it is billed to), and every
  // finding of the first read that reading the page again cannot settle.
  var freshValid = read && read.validation && typeof read.validation === 'object' ? read.validation : null;
  if (!freshValid && read && typeof read.validation_json === 'string') { try { freshValid = JSON.parse(read.validation_json); } catch (e) { freshValid = null; } }
  if (!freshValid || !Array.isArray(freshValid.errors)) { return no('the new read came back without its findings'); }
  var held = [], seenCode = {};
  var hold = function (e) {
    if (!e || typeof e !== 'object') { return; }
    var key = String(e.code || '') + '|' + String(e.field || '');
    if (seenCode[key]) { return; }
    seenCode[key] = 1; held.push(e);
  };
  revised.recheck.errors.forEach(hold);
  freshValid.errors.forEach(hold);
  (Array.isArray(valid.errors) ? valid.errors : []).forEach(function (e) {
    if (e && REREAD_SETTLES.indexOf(String(e.code || '')) === -1) { hold(e); }
  });
  var softened = { errors: held, warnings: [], checks: {} };
  applyWarnOnly(softened, rules && typeof rules === 'object' ? rules : null);
  valid.after_review = { at: at, changed: revised.changed, errors: softened.errors,
    warnings: revised.recheck.warnings.concat(softened.warnings), checks: revised.recheck.checks, reread: true };
  valid.rereads = (Array.isArray(valid.rereads) ? valid.rereads : []).concat([{ at: at, by: String(by || 'unknown'), changed: merged.changed.length }]).slice(-10);
  var f = revised.fields;
  f._reread = { at: at, by: String(by || 'unknown'), mode: 'replace', changed: merged.changed.length };
  var fit = fitFieldsToCell(f);
  return {
    write: true, skipped: '', row_id: String(row.id), changed: merged.changed,
    fields_json: JSON.stringify(fit.fields), summary_json: JSON.stringify(revised.summary), validation_json: JSON.stringify(valid)
  };
}

/**
 * FIN-REREAD-ONE script-11, after a re-read from the app: the NetSuite checks run again on what the
 * invoice now says, so a corrected vendor or PO number is looked up afresh. Every earlier NetSuite
 * finding is dropped (top level and after_review) and the new ones are added where they hold the
 * invoice: after_review when there is one, else the top level. ns is FIN-NS's answer, or { error }
 * when NetSuite could not be asked (held, fail closed). rules is the Rules page (its netsuite
 * switch and warn_only list). Returns the validation_json to write, or '' when the stored one
 * cannot be read (the re-read's own write is then used unchanged).
 */
function rereadNetsuite(validationJson, summaryJson, fieldsJson, ns, rules) {
  var parse = function (v) {
    if (v && typeof v === 'object') { return v; }
    try { var o = JSON.parse(v); return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch (e) { return null; }
  };
  var valid = parse(validationJson), summary = parse(summaryJson), fields = parse(fieldsJson);
  if (!valid || !summary) { return { validation_json: '', held: [] }; }
  var notNs = function (list) { return (Array.isArray(list) ? list : []).filter(function (e) { return !(e && NETSUITE_HOLDS[e.code]); }); };
  var mode = rules && typeof rules === 'object' && NETSUITE_MODES.indexOf(rules.netsuite) !== -1 ? rules.netsuite : 'hold';
  var probe = { summary: summary, validation: { errors: [], warnings: [], checks: {} } };
  if (mode !== 'hold') { probe.validation.netsuite_mode = mode; }
  var found = applyNetsuiteFindings(probe, ns, fields).validation;
  var soft = { errors: found.errors || [], warnings: [], checks: found.checks || {} };
  applyWarnOnly(soft, rules && typeof rules === 'object' ? rules : null);
  var warns = (found.warnings || []).concat(soft.warnings);
  valid.errors = notNs(valid.errors);
  valid.warnings = notNs(valid.warnings);
  if (mode === 'hold') { delete valid.netsuite_mode; } else { valid.netsuite_mode = mode; }
  if (found.netsuite) { valid.netsuite = found.netsuite; } else { delete valid.netsuite; }
  var target = valid.after_review && typeof valid.after_review === 'object' ? valid.after_review : valid;
  if (target !== valid) { target.errors = notNs(target.errors); target.warnings = notNs(target.warnings); }
  target.errors = (Array.isArray(target.errors) ? target.errors : []).concat(soft.errors);
  target.warnings = (Array.isArray(target.warnings) ? target.warnings : []).concat(warns);
  [valid, target].forEach(function (v) {
    v.checks = v.checks && typeof v.checks === 'object' ? v.checks : {};
    delete v.checks.erp_vendor; delete v.checks.po;
    if (soft.checks.erp_vendor) { v.checks.erp_vendor = soft.checks.erp_vendor; }
    if (soft.checks.po) { v.checks.po = soft.checks.po; }
  });
  return { validation_json: JSON.stringify(valid), held: soft.errors.map(function (e) { return e.code; }) };
}

/**
 * FIN-API action "reread": may this person ask for an invoice to be read again? Anyone with an
 * invoice role (AP user, manager, admin) under a policy that passed its check; never someone
 * unidentified. Whether the invoice is still open is checked again by FIN-REREAD-ONE when it
 * writes. Every request, allowed or refused, comes with an event for invoice_events.
 */
function rereadRequest(state, user, driveItemId, fileName, rules, now) {
  var u = String(user || '').trim();
  var d = String(driveItemId || '').trim();
  var p = state && state.ok ? state.policy : null;
  var role = !p || !u || u === 'unknown' ? '' : p.admins.indexOf(u) !== -1 ? 'admin' : p.approvers.indexOf(u) !== -1 ? 'approver'
    : (p.reviewers === '*' || (Array.isArray(p.reviewers) && p.reviewers.indexOf(u) !== -1)) ? 'reviewer' : '';
  var message = !d ? 'Which invoice? drive_item_id is required.'
    : !p ? 'The approval policy failed its check, so nothing can be read again until an admin saves it.'
    : !role ? 'Only an AP user, a manager or an admin can have an invoice read again.' : '';
  var ok = !message;
  var at = now || new Date().toISOString();
  return {
    ok: ok,
    message: ok ? 'Reading it again from the page words saved when it was first read (no new OCR). This takes about a minute; refresh to see it. Your corrections, confirmations and decisions are kept.' : message,
    call: ok ? { drive_item_id: d, file_name: String(fileName || ''), mode: 'replace', by: u, rules: rules || null } : null,
    event: { at: at, drive_item_id: d || 'unknown', file_name: String(fileName || '').slice(0, 200), action: 'reread', by: u || 'unknown',
      role: role, outcome: ok ? 'recorded' : 'refused', detail: JSON.stringify(ok ? { mode: 'replace' } : { message: message }).slice(0, 3800) }
  };
}

/**
 * FIN-API "reread", after it has read the invoice rows and the invoice log: what to do.
 * An open invoice (pending, awaiting approval) is read again from its saved page words (mode
 * replace, FIN-REREAD-ONE). A file that failed before it was ever written (no invoice row, its
 * newest log entry failed) is started again: its PDF goes back to New Invoices and a pickup
 * runs, so it is read and checked from the start like any new file, OCR included (mode
 * restart). Anything else is refused: a settled invoice, a file in progress, one not on file.
 * req is rereadRequest's answer; a refused request stays refused.
 */
function rereadDecide(req, extRows, ledgerRows, now, places) {
  var X = { drive: '9WE8YL-EPJAO3', state: 'NGVEEZ-QZYAXK', at: 'W2WWD3-ZPLB2B' };
  var L = { drive: 'WWW3Y4-NLPWYN', status: 'YKBB5Y-NY5WDG', at: 'KXYQDV-V65XZB' };
  var r = req && typeof req === 'object' ? req : { ok: false, message: 'No request.', event: null };
  var ev = r.event ? JSON.parse(JSON.stringify(r.event)) : { at: now || new Date().toISOString(), drive_item_id: 'unknown', file_name: '', action: 'reread', by: 'unknown', role: '', outcome: 'refused', detail: '' };
  var refuse = function (msg) {
    ev.outcome = 'refused'; ev.detail = JSON.stringify({ message: msg }).slice(0, 3800);
    return { ok: false, mode: '', message: msg, call: null, restart: null, event: ev };
  };
  if (!r.ok || !r.call) { return { ok: false, mode: '', message: r.message || 'Refused.', call: null, restart: null, event: ev }; }
  var d = String(r.call.drive_item_id);
  var newest = function (rows, C) {
    var best = null;
    (rows || []).forEach(function (row) {
      var p = (row && row.properties) || {};
      if (String(p[C.drive] || '') !== d) { return; }
      var at = String(p[C.at] || ''), bat = best ? String(best.properties[C.at] || '') : '';
      if (!best || at > bat || (at === bat && Number(row.id) > Number(best.id))) { best = row; }
    });
    return best;
  };
  var ext = newest(extRows, X), led = newest(ledgerRows, L);
  if (ext) {
    var st = String(ext.properties[X.state] || '');
    if (!REREAD_OPEN_STATES[st]) { return refuse('This invoice is ' + (st ? st.replace(/_/g, ' ') : 'settled') + ', so it is not read again.'); }
    ev.detail = JSON.stringify({ mode: 'replace' });
    return { ok: true, mode: 'replace', message: r.message, call: r.call, restart: null, event: ev };
  }
  var ls = led ? String(led.properties[L.status] || '').toLowerCase() : '';
  if (ls === 'failed') {
    ev.detail = JSON.stringify({ mode: 'restart' });
    return { ok: true, mode: 'restart',
      message: 'Starting it again: the PDF goes back to New Invoices and is read from the start, OCR included. It appears in the queue in a few minutes.',
      call: null, restart: { drive_item_id: d, graph_endpoint: '/drives/' + places.sharepoint_drive_id + '/items/' + encodeURIComponent(d) + '?$select=id,name,parentReference',
        target_folder_id: places.inbox_folder_id }, event: ev };
  }
  return refuse(led ? 'This file is ' + (ls || 'being processed') + ', not failed, so it is left alone.' : 'This invoice is not on file.');
}

/** The newest row of each invoice that has not been brought up to today's fields. */
function rowsNeedingReread(rows) {
  var newest = {};
  (rows || []).forEach(function (r) {
    var p = (r && r.properties) || {};
    var d = p['9WE8YL-EPJAO3'];
    if (!d) { return; }
    var at = String(p['W2WWD3-ZPLB2B'] || '');
    if (!newest[d] || at > newest[d].at || (at === newest[d].at && Number(r.id) > Number(newest[d].r.id))) { newest[d] = { at: at, r: r }; }
  });
  var out = [];
  Object.keys(newest).forEach(function (d) {
    var r = newest[d].r, p = r.properties, f = null;
    try { f = JSON.parse(p['KA4QOA-PX5KWB']); } catch (e) { f = null; }
    if (!f || typeof f !== 'object' || f._reread) { return; }
    if (Object.keys(f).some(function (k) { return /_Address_/.test(k); })) { return; }
    out.push({ row_id: String(r.id), drive_item_id: d, file_name: p['WWO2NY-WRVEGO'] || null });
  });
  out.sort(function (a, b) { return Number(a.row_id) - Number(b.row_id); });
  return out;
}

/* ---- Payment controls: who may decide what ------------------------------------------------
 *
 * FIN-API runs these on every request that changes an invoice, so the server refuses what the
 * app would hide. Roles and the two-approver threshold come from approval_policy in the
 * project's Configuration data (never from code or a data table); the amount limits are the
 * per-currency approval limits the pipeline already holds invoices to.
 *
 *   reviewer  "AP user": corrects fields, boxes and lines, records a bank call-back, and approves an
 *             invoice once nothing holds it (no finding left, within the limit, one approval needed)
 *   approver  "Manager": also rejects, and approves past a finding (with a reason) up to the limit
 *   admin     also approves above the limit, and changes the approval policy
 *
 * Apart from these, rules_editors (and every admin) may change the field mapping and the rules
 * (Fields and Rules pages: the field settings document). Being a rules editor gives no say over
 * an invoice: separation of duties, unless the same person is also listed in a decision role.
 *
 * Above two_approvers_above times the limit (10 unless set), or in a currency with no limit,
 * two different people must approve, one of them an admin. Nobody may approve an invoice on
 * which they changed a field that decides who is paid or how much; a change to one of those
 * after an approval cancels that approval. New or changed bank details need a call-back record
 * by someone who is not an approver of the invoice. Approving past any finding other than the
 * amount itself needs a reason.
 */

var ROLE_RANK = { reviewer: 1, approver: 2, admin: 3 };

/** Fields that decide who is paid or how much: whoever changed one may not approve. */
var PAYMENT_FIELDS = ['Inv_Vendor_Name', 'Inv_Invoice_Number', 'Inv_Currency', 'Inv_Subtotal', 'Inv_Tax_Amount',
  'Inv_Total', 'Inv_Balance_Due', 'Inv_Amount_Paid', 'Inv_Discount', 'Inv_Shipping', 'Inv_Bank_Name',
  'Inv_Bank_Account_Number', 'Inv_Bank_IBAN', 'Inv_Bank_Sort_Code', 'Inv_Bank_Routing_Number', 'Inv_Bank_SWIFT',
  'Inv_Remit_To_Address_Street', 'Inv_Remit_To_Address_City', 'Inv_Remit_To_Address_Region',
  'Inv_Remit_To_Address_Postal_Code', 'Inv_Remit_To_Address_Country'];

/** Findings that mean "the account to pay is not known to be the vendor's". */
var BANK_HOLDS = ['BANK_DETAILS_CHANGED', 'NEW_BANK_DETAILS'];

/** Holds about the amount alone; approving past them is what the limits are for, not an override. */
var AMOUNT_HOLDS = ['OVER_APPROVAL_LIMIT', 'NO_APPROVAL_LIMIT'];

var OVERRIDE_REASON_MIN = 10;

/**
 * approval_policy as Configuration data holds it (a JSON string) or already parsed:
 * { admins: [user id], approvers: [user id], reviewers: [user id] or "*", two_approvers_above: 10 }.
 * A person listed twice has the higher role. "*" lets any signed-in person correct. With no
 * admin listed the policy is not configured, and every decision is refused.
 */
function readApprovalPolicy(raw) {
  var p = raw;
  if (typeof raw === 'string') { try { p = JSON.parse(raw); } catch (e) { p = null; } }
  var out = { configured: false, roles: {}, anyReviewer: false, twoAbove: 10, rulesEditors: {} };
  if (!p || typeof p !== 'object' || Array.isArray(p)) { return out; }
  function add(list, role) {
    (Array.isArray(list) ? list : []).forEach(function (id) {
      var k = String(id === null || id === undefined ? '' : id).trim();
      if (k && (!out.roles[k] || ROLE_RANK[role] > ROLE_RANK[out.roles[k]])) { out.roles[k] = role; }
    });
  }
  add(p.reviewers, 'reviewer');
  add(p.approvers, 'approver');
  add(p.admins, 'admin');
  (Array.isArray(p.rules_editors) ? p.rules_editors : []).forEach(function (id) {
    var k = String(id === null || id === undefined ? '' : id).trim();
    if (k) { out.rulesEditors[k] = true; }
  });
  out.anyReviewer = p.reviewers === '*';
  out.names = p.names && typeof p.names === 'object' && !Array.isArray(p.names) ? p.names : {};
  out.rejectOwners = p.reject_owners && typeof p.reject_owners === 'object' && !Array.isArray(p.reject_owners) ? p.reject_owners : {};
  var m = Number(p.two_approvers_above);
  if (p.two_approvers_above !== undefined && p.two_approvers_above !== null && isFinite(m) && m >= 1) { out.twoAbove = m; }
  out.configured = Object.keys(out.roles).some(function (k) { return out.roles[k] === 'admin'; });
  return out;
}

/** Findings that need the table or the config, so a re-check after corrections does not repeat them. */
/** What reviseAfterReview's re-check works out again from the corrected fields alone. */
var RECHECK_SETTLES = ['MISSING_REQUIRED', 'UNKNOWN_CURRENCY', 'TAX_RATE_MISMATCH', 'BAD_DATE', 'VAT_CHECKSUM',
  'IBAN_CHECKSUM', 'BAD_SORT_CODE', 'ROUTING_CHECKSUM', 'DUE_BEFORE_INVOICE', 'DUE_DATE_IMPLAUSIBLE', 'DUE_DATE_TERMS_MISMATCH',
  'DOES_NOT_ADD_UP', 'SUSPECTED_MISREAD', 'NOT_A_BILL'];

var ON_FILE_HOLDS = ['DUPLICATE_INVOICE', 'POSSIBLE_DUPLICATE', 'ALREADY_PAID', 'PARTLY_PAID', 'CREDIT_NOTE_ON_FILE',
  'BANK_DETAILS_CHANGED', 'NEW_BANK_DETAILS', 'OVER_APPROVAL_LIMIT', 'NO_APPROVAL_LIMIT'];

/**
 * The findings a decision is weighed against. With a re-check after corrections, its findings
 * replace the read's own (a corrected total no longer fails), but the on-file holds of the read
 * stay, since the re-check cannot run them. A bank field a person changed is a changed account
 * whatever was found before: nobody's typing makes an account trusted.
 */
function gateFindings(validation, fields) {
  var v = validation && typeof validation === 'object' ? validation : {};
  function codes(list) { return (Array.isArray(list) ? list : []).map(function (e) { return e && e.code ? String(e.code) : ''; }).filter(Boolean); }
  var read = codes(v.errors);
  var ar = v.after_review && Array.isArray(v.after_review.errors) ? v.after_review : null;
  // A re-check after corrections settles only what it can work out from the fields alone
  // (RECHECK_SETTLES); every other finding of the read stays (fail closed: it cannot check who
  // the invoice is billed to, the page, the vendor, the PO or NetSuite). A re-read from the app
  // (reread: true) already carries forward what it could not settle (rereadReplacePlan).
  var out = !ar ? read
    : ar.reread ? codes(ar.errors)
    : codes(ar.errors).concat(read.filter(function (c) { return RECHECK_SETTLES.indexOf(c) === -1; }));
  var f = fields && typeof fields === 'object' ? fields : {};
  var bankByHand = Object.keys(f).some(function (k) { return /^Inv_Bank_/.test(k) && f[k] && f[k].by === 'human'; });
  if (bankByHand && out.indexOf('NEW_BANK_DETAILS') === -1) { out.push('BANK_DETAILS_CHANGED'); }
  var seen = {};
  return out.filter(function (c) { if (seen[c]) { return false; } seen[c] = true; return true; });
}

/** The role of a signed-in person, or null. An unidentified caller never has one. */
function roleOf(policy, user) {
  var u = String(user === null || user === undefined ? '' : user).trim();
  if (!u || u === 'unknown' || u === 'unidentified session' || !policy) { return null; }
  return policy.roles[u] || (policy.anyReviewer ? 'reviewer' : null);
}

/** Whether a decision entry changed a field that decides who is paid or how much. */
function touchedPayment(entry) {
  if (!entry || typeof entry !== 'object') { return false; }
  if (entry.lines_corrected === true) { return true; }
  return (Array.isArray(entry.corrected) ? entry.corrected : []).some(function (k) { return PAYMENT_FIELDS.indexOf(String(k)) !== -1; });
}

/**
 * The approvals that still stand on an invoice: each approve entry not followed by a change to
 * a payment field. An approval recorded as complete (state approved) also counts, for history.
 */
function standingApprovals(history) {
  var list = [];
  (Array.isArray(history) ? history : []).forEach(function (e) {
    if (!e || typeof e !== 'object') { return; }
    if (touchedPayment(e)) { list = []; }
    if (e.decision === 'approve') { list.push({ by: String(e.by || ''), role: e.role || null, at: e.at || null }); }
  });
  return list;
}

/** How many approvals an invoice needs, and whether one must be an admin's. */
function approvalsNeeded(summary, limits, policy) {
  var s = summary || {};
  var cur = String(s.currency || '').toUpperCase();
  var limit = limits && typeof limits[cur] === 'number' && isFinite(limits[cur]) ? limits[cur] : null;
  var amount = typeof s.total === 'number' && isFinite(s.total) ? Math.abs(s.total) : null;
  if (limit === null || amount === null) {
    return { count: 2, admin: true, limit: limit, currency: cur || null, amount: amount,
      why: amount === null ? 'the total is not known' : 'there is no approval limit for ' + (cur || 'this currency') };
  }
  var twoAbove = policy && policy.twoAbove ? policy.twoAbove : 10;
  if (amount > limit * twoAbove) {
    return { count: 2, admin: true, limit: limit, currency: cur, amount: amount, why: 'it is more than ' + twoAbove + ' times the ' + cur + ' limit' };
  }
  if (amount > limit) { return { count: 1, admin: true, limit: limit, currency: cur, amount: amount, why: 'it is over the ' + cur + ' limit' }; }
  return { count: 1, admin: false, limit: limit, currency: cur, amount: amount, why: '' };
}

/** A call-back record that covers the bank details now on the invoice, by someone other than these people. */
function bankVerifiedBy(history, bankRef, notBy) {
  if (!bankRef) { return null; }
  var found = null;
  (Array.isArray(history) ? history : []).forEach(function (e) {
    if (e && e.decision === 'verify_bank' && String(e.bank_ref || '') === String(bankRef) && notBy.indexOf(String(e.by || '')) === -1) { found = e; }
  });
  return found;
}

/**
 * Whether this person may take this action on this invoice now, and what it leads to.
 *
 * a: { action: 'approve'|'reject'|'save'|'verify_bank', user, policy (from readApprovalPolicy),
 *      limits (per currency), summary (as it will stand after this request's corrections),
 *      findings (codes as they will stand), history (the decisions already recorded),
 *      corrected (field names this request changes), lines_corrected, note, verification }
 *
 * Refused: { ok: false, code, message }. Allowed: { ok: true, state, approvals, needed } where
 * state is the review_state to write: unchanged for save and verify_bank, 'awaiting_approval'
 * while a second approval is outstanding, 'approved' or 'rejected' when settled.
 */
function decisionGate(a) {
  var policy = a.policy || readApprovalPolicy(null);
  var action = a.action;
  var user = String(a.user === null || a.user === undefined ? '' : a.user);
  var history = Array.isArray(a.history) ? a.history : [];
  var findings = (Array.isArray(a.findings) ? a.findings : []).map(String);
  function no(code, message) { return { ok: false, code: code, message: message }; }

  if (!policy.configured) { return no('NO_POLICY', 'Approvals are not set up: approval_policy in the project settings names no admin.'); }
  var role = roleOf(policy, user);
  if (!role) { return no('NO_ROLE', 'You have no role on this invoice queue. Ask an admin to add you.'); }

  if (action === 'save') {
    return { ok: true, state: null, role: role };
  }

  if (action === 'verify_bank') {
    var hasHold = findings.some(function (c) { return BANK_HOLDS.indexOf(c) !== -1; });
    var ref = a.summary && a.summary.bank_ref ? String(a.summary.bank_ref) : '';
    var v = a.verification || {};
    if (!hasHold || !ref) { return no('NO_BANK_HOLD', 'There are no new or changed bank details on this invoice to verify.'); }
    if (standingApprovals(history).some(function (x) { return x.by === user; })) {
      return no('VERIFIER_APPROVED', 'You approved this invoice, so someone else must make the call-back.');
    }
    if (String(v.method || '') !== 'call-back') { return no('BAD_VERIFICATION', 'Bank details are verified by calling the vendor back.'); }
    if (!/\d{6,}/.test(String(v.phone || '').replace(/\D/g, ''))) {
      return no('BAD_VERIFICATION', 'Record the number you called: one you already held for the vendor, never one printed on the invoice.');
    }
    if (!String(v.contact || '').trim()) { return no('BAD_VERIFICATION', 'Record who at the vendor confirmed the details.'); }
    if (v.confirmed !== true) { return no('BAD_VERIFICATION', 'Only record a call-back in which the vendor confirmed these details.'); }
    return { ok: true, state: null, role: role, bank_ref: ref };
  }

  if (action === 'reject') {
    if (ROLE_RANK[role] < ROLE_RANK.approver) { return no('ROLE_TOO_LOW', 'AP users correct and approve invoices; a manager or admin rejects them.'); }
    return { ok: true, state: 'rejected', role: role };
  }

  if (action !== 'approve') { return no('BAD_ACTION', 'Unknown action.'); }

  var corrected = (Array.isArray(a.corrected) ? a.corrected : []).map(String);
  if (touchedPayment({ corrected: corrected, lines_corrected: a.lines_corrected === true })) {
    return no('OWN_CORRECTION', 'You are changing who is paid or how much, so someone else must approve. Save your corrections instead.');
  }
  if (history.some(function (e) { return e && e.by === user && touchedPayment(e); })) {
    return no('OWN_CORRECTION', 'You changed who is paid or how much on this invoice, so someone else must approve it.');
  }

  var standing = standingApprovals(history);
  if (standing.some(function (x) { return x.by === user; })) {
    return no('ALREADY_APPROVED', 'You have already approved this invoice; it needs a second, different approver.');
  }

  // An AP user approves only an invoice nothing holds: no finding at all (the amount ones
  // included), and one that needs a single approval below the limit. Anything else is a manager's.
  if (ROLE_RANK[role] < ROLE_RANK.approver) {
    if (findings.length) {
      return no('ROLE_TOO_LOW', 'This invoice is held (' + findings.join(', ') + '). A manager or admin approves past a finding; save your corrections and leave it for them.');
    }
    var needAp = approvalsNeeded(a.summary, a.limits, policy);
    if (needAp.count > 1 || needAp.admin) {
      return no('ROLE_TOO_LOW', 'A manager or admin must approve this invoice: ' + (needAp.why || 'it needs more than one approval') + '.');
    }
  }

  var others = findings.filter(function (c) { return AMOUNT_HOLDS.indexOf(c) === -1; });
  if (others.length && String(a.note || '').trim().length < OVERRIDE_REASON_MIN) {
    return no('REASON_NEEDED', 'Say why you are approving past ' + others.join(', ') + ' (a note of at least ' + OVERRIDE_REASON_MIN + ' characters).');
  }

  if (findings.some(function (c) { return BANK_HOLDS.indexOf(c) !== -1; })) {
    var approvers = standing.map(function (x) { return x.by; }).concat([user]);
    if (!bankVerifiedBy(history, a.summary && a.summary.bank_ref, approvers)) {
      return no('BANK_NOT_VERIFIED', 'The bank details are new or changed. Someone who is not approving this invoice must call the vendor back on a number already held and record it first.');
    }
  }

  var need = approvalsNeeded(a.summary, a.limits, policy);
  var after = standing.concat([{ by: user, role: role }]);
  var adminIn = after.some(function (x) { return x.role === 'admin'; });
  if (after.length >= need.count) {
    if (need.admin && !adminIn) {
      return no('ADMIN_NEEDED', 'An admin must approve this invoice: ' + need.why + '.');
    }
    return { ok: true, state: 'approved', role: role, approvals: after.length, needed: need.count };
  }
  // A first of two: an approver may give it only if an admin can still give the second.
  return { ok: true, state: 'awaiting_approval', role: role, approvals: after.length, needed: need.count,
    message: 'Approval ' + after.length + ' of ' + need.count + ' recorded: ' + need.why + (need.admin && !adminIn ? '; the next must be an admin' : '') + '.' };
}

/* ---- The approval policy, kept as numbered versions in a data table ----------------------
 *
 * Admins change the policy in the review app. Each save adds a row (version n+1) and never
 * edits one, so the table is its own history and a change cannot land without its record.
 * Each row carries a fingerprint of itself and of the row before it, and workflow storage
 * keeps the number and fingerprint of the last version saved. Anything that does not add up
 * (two rows with one number, a row edited or deleted outside the app, a gap) stops every
 * approval until an admin named in the project settings saves the policy again.
 */

var SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];

/** SHA-256 of a string (as UTF-8), in hex. Plain JS: a Tray script step has no crypto module. */
function sha256Hex(text) {
  var s = unescape(encodeURIComponent(String(text)));
  var bytes = [];
  for (var i = 0; i < s.length; i++) { bytes.push(s.charCodeAt(i) & 0xff); }
  var bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) { bytes.push(0); }
  var hi = Math.floor(bitLen / 0x100000000), lo = bitLen >>> 0;
  bytes.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255,
    (lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);
  var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  var W = new Array(64);
  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }
  for (var off = 0; off < bytes.length; off += 64) {
    var t;
    for (t = 0; t < 16; t++) {
      W[t] = (bytes[off + 4 * t] << 24) | (bytes[off + 4 * t + 1] << 16) | (bytes[off + 4 * t + 2] << 8) | bytes[off + 4 * t + 3];
    }
    for (t = 16; t < 64; t++) {
      var s0 = rotr(W[t - 15], 7) ^ rotr(W[t - 15], 18) ^ (W[t - 15] >>> 3);
      var s1 = rotr(W[t - 2], 17) ^ rotr(W[t - 2], 19) ^ (W[t - 2] >>> 10);
      W[t] = (W[t - 16] + s0 + W[t - 7] + s1) | 0;
    }
    var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for (t = 0; t < 64; t++) {
      var t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + SHA256_K[t] + W[t]) | 0;
      var t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  }
  return H.map(function (x) { return ('00000000' + (x >>> 0).toString(16)).slice(-8); }).join('');
}

/**
 * Rejecting an invoice (added 2026-12-10, after the contract app): a hard stop that someone acts
 * on, never a dead end. Each rejection names a reason below and a note of at least
 * REJECT_MIN_NOTE characters; it is kept on the invoice row as validation.rejection (written in the
 * same step as the rejection itself, so it cannot be lost), goes to the person the Approval policy
 * names for that reason (reject_owners) or else to any person of owner_role, and stays open until
 * they resolve it with what was done. FIN-REJECT drafts the follow-up named by `agent`; a person
 * sends it. extraction: true marks the reason whose notes are feedback on the read itself.
 */
var REJECT_MIN_NOTE = 10;
var REJECT_REASONS = [
  { code: 'po_missing', label: 'No PO number, or the PO is not found', about: 'The invoice gives no purchase order, or NetSuite has no PO with that number.',
    next: 'Get the PO number from the vendor (or the requester), then upload the corrected invoice.', owner_role: 'approver', agent: 'request_po', extraction: false },
  { code: 'po_mismatch', label: 'Lines do not match the PO or receipt', about: 'Quantities, prices or items differ from the purchase order or what was received.',
    next: 'Ask the vendor for a corrected invoice that matches the PO, listing the differences.', owner_role: 'approver', agent: 'request_corrected_lines', extraction: false },
  { code: 'math', label: 'Does not add up', about: 'The lines, tax or total do not add up as printed.',
    next: 'Ask the vendor for a corrected invoice.', owner_role: 'approver', agent: 'request_corrected_totals', extraction: false },
  { code: 'wrong_entity', label: 'Not addressed to us', about: 'Billed to another company or the wrong entity of ours.',
    next: 'Ask the vendor to reissue it to the right entity.', owner_role: 'approver', agent: 'request_reissue', extraction: false },
  { code: 'duplicate', label: 'Duplicate of an invoice paid or on file', about: 'The same invoice has been received, approved or paid before.',
    next: 'Tell the vendor it is a duplicate of the earlier invoice; nothing is paid.', owner_role: 'approver', agent: 'notify_duplicate', extraction: false },
  { code: 'bank_details', label: 'Bank details changed or unverified', about: 'The bank details are new or differ from those on file and have not been confirmed.',
    next: 'Call the vendor on a number already on file (never one on this invoice) to confirm the details. Never use the new details to contact them.', owner_role: 'approver', agent: 'internal_callback', extraction: false },
  { code: 'vendor_setup', label: 'Vendor not set up or not approved', about: 'The vendor is not in NetSuite, is inactive, or has not been approved.',
    next: 'Send to vendor management to set up or approve the vendor, then reopen with the PDF.', owner_role: 'approver', agent: 'vendor_management', extraction: false },
  { code: 'tax_details', label: 'Missing tax ID or tax details', about: 'A required tax ID, VAT number or tax breakdown is missing.',
    next: 'Ask the vendor for an invoice with the tax details.', owner_role: 'approver', agent: 'request_tax_details', extraction: false },
  { code: 'not_received', label: 'Services not received or disputed', about: 'What is billed was not received, or the requester disputes it.',
    next: 'Ask the requester or budget owner to confirm what was received.', owner_role: 'approver', agent: 'confirm_receipt', extraction: false },
  { code: 'not_invoice', label: 'Not an invoice', about: 'A statement, quote, receipt or other document with nothing to pay.',
    next: 'File it where it belongs; nothing to pay.', owner_role: 'approver', agent: null, extraction: false },
  { code: 'read_wrong', label: 'The read is too wrong to correct', about: 'So many values are wrong that correcting it by hand is not worth it.',
    next: 'Logged for improving the read. Read it again once it is improved, or key it by hand.', owner_role: 'admin', agent: null, extraction: true },
  // Recorded by the app's split, never chosen in the reject form: the PDF held several invoices
  // and each part was sent back to New Invoices to be read on its own. Settled the moment it is made.
  { code: 'split', label: 'Split into separate invoices', about: 'The PDF held more than one invoice; each part is read on its own.',
    next: 'Nothing: each part is in the queue as its own invoice.', owner_role: 'approver', agent: null, extraction: false, closes: true },
  { code: 'other', label: 'Something else', about: 'Say what in the note.', next: 'Read the note and decide.', owner_role: 'approver', agent: null, extraction: false }
];
function rejectReason(code) {
  for (var i = 0; i < REJECT_REASONS.length; i++) { if (REJECT_REASONS[i].code === code) { return REJECT_REASONS[i]; } }
  return null;
}

/**
 * The rejection kept on the invoice (validation.rejection), or { error } for the reviewer.
 * owners: the policy's reject_owners (reason code -> user id). facts: what the follow-up may say
 * (vendor, invoice number, PO, amounts); never bank details.
 */
function rejectionRecord(code, note, by, at, owners, facts) {
  var reason = rejectReason(String(code || ''));
  if (!reason) { return { error: 'Choose why the invoice is rejected.' }; }
  var n = String(note || '').trim();
  if (n.length < REJECT_MIN_NOTE) { return { error: 'Say what is wrong in the note (at least ' + REJECT_MIN_NOTE + ' characters): the person who handles it acts on it.' }; }
  var owner = owners && typeof owners === 'object' && owners[reason.code] ? String(owners[reason.code]) : '';
  // Kept small: it lives in the invoice's validation cell (about 4,000 characters in all). The
  // full note is also on the decision entry; drafts go to invoice_events.
  var rej = { id: 'rej-' + Date.parse(at).toString(36), code: reason.code, label: reason.label, note: n.slice(0, 600), by: String(by || 'unknown'), at: at,
    owner: owner, owner_role: reason.owner_role, status: 'open', extraction: reason.extraction, agent: reason.agent || null };
  if (reason.closes) { rej.status = 'resolved'; rej.resolved_by = rej.by; rej.resolved_at = at; rej.resolution = reason.next; }
  if (facts && typeof facts === 'object' && Object.keys(facts).length) { rej.facts = facts; }
  return { rejection: rej };
}

/** May this person resolve this rejection? Its owner, any admin, or (with no owner named) anyone of its role. */
function mayResolveRejection(rej, user, role) {
  if (!rej || !user || user === 'unknown') { return false; }
  if (role === 'admin') { return true; }
  if (rej.owner) { return rej.owner === user; }
  return rej.owner_role === 'approver' && role === 'approver';
}

/** The parts of an invoice a follow-up may name. Never bank details: a changed account is never used to contact anyone. */
function rejectionFacts(summary, fields) {
  var s = summary && typeof summary === 'object' ? summary : {};
  var f = fields && typeof fields === 'object' ? fields : {};
  var fv = function (k) { var e = f[INVOICE_FIELDS[k]]; e = e && typeof e === 'object' ? e.v : e; return e === null || e === undefined ? '' : String(e).slice(0, 120); };
  var out = { vendor: String(s.vendor_name || '').slice(0, 120), invoice_number: String(s.invoice_number || '').slice(0, 60),
    invoice_date: String(s.invoice_date || ''), currency: String(s.currency || ''), total: typeof s.total === 'number' ? String(s.total) : '',
    po_number: fv('po_number'), bill_to: fv('bill_to') };
  var prior = s.prior_findings || {};
  if (prior.duplicates && prior.duplicates.length) { out.duplicate_of = String(prior.duplicates[0]).slice(0, 120); }
  Object.keys(out).forEach(function (k) { if (!out[k]) { delete out[k]; } });
  return out;
}

/** What FIN-REJECT's model is asked to draft, per reason's agent task. */
var REJECT_TASKS = {
  request_po: 'Ask the vendor for the purchase order number this invoice should be billed against, and ask them to reissue the invoice quoting it.',
  request_corrected_lines: 'Ask the vendor for a corrected invoice that matches the purchase order or what was received. List the differences the reviewer found.',
  request_corrected_totals: 'Ask the vendor for a corrected invoice: the lines, tax or total do not add up. Say what does not add up if the note says.',
  request_reissue: 'Ask the vendor to reissue the invoice to the correct company (bill-to). Say who it was addressed to if known.',
  notify_duplicate: 'Tell the vendor this invoice duplicates one already received, giving the earlier invoice if known, and that it will not be paid twice.',
  internal_callback: 'INTERNAL ONLY. Write a short call-back task for the AP manager: the bank details on this invoice are new or changed and must be confirmed by calling the vendor on a phone number already on file, never one printed on this invoice. Do not write to the vendor. Do not include any bank details.',
  vendor_management: 'INTERNAL ONLY. Write a short request to the vendor management team to set up or approve this vendor before the invoice can be paid.',
  request_tax_details: 'Ask the vendor for an invoice that includes the missing tax details (tax ID, VAT number or tax breakdown).',
  confirm_receipt: 'INTERNAL ONLY. Write a short note to the requester or budget owner asking them to confirm whether the goods or services on this invoice were received, and anything disputed.'
};
var REJECT_FACT_LABELS = { vendor: 'Vendor', invoice_number: 'Invoice number', invoice_date: 'Invoice date', currency: 'Currency', total: 'Total',
  po_number: 'PO number', bill_to: 'Billed to', duplicate_of: 'Earlier invoice on file' };

/**
 * FIN-REJECT script-1: the brief for drafting a rejection's follow-up, from the invoice's newest
 * row (invoiceRowFor). draft: false with message when there is nothing to draft (no open
 * rejection, or a reason with no agent task). Bank details never go into a brief.
 */
function rejectionBrief(row) {
  var none = function (m) { return { draft: false, message: m, brief: '', to_hint: '', internal: false, rejection_id: '', code: '', file_name: row ? row.file_name : '' }; };
  if (!row) { return none('Invoice not found.'); }
  var rj = row.validation && row.validation.rejection;
  if (row.review_state !== 'rejected' || !rj || typeof rj !== 'object') { return none('This invoice has no rejection.'); }
  if (rj.status !== 'open') { return none('This rejection is already ' + rj.status + '.'); }
  var reason = rejectReason(rj.code);
  var task = reason && reason.agent ? REJECT_TASKS[reason.agent] : null;
  if (!task) { return none('Nothing to draft for this reason.'); }
  var facts = rejectionFacts(row.summary, row.fields);
  var lines = Object.keys(REJECT_FACT_LABELS).filter(function (k) { return facts[k]; }).map(function (k) { return '- ' + REJECT_FACT_LABELS[k] + ': ' + facts[k]; });
  var internal = /^INTERNAL ONLY/.test(task);
  var hint = reason.agent === 'internal_callback' ? 'AP manager (internal; call the vendor on a number already on file)'
    : reason.agent === 'vendor_management' ? 'Vendor management team' : reason.agent === 'confirm_receipt' ? 'Requester or budget owner'
    : facts.vendor ? facts.vendor + ' (accounts receivable)' : 'The vendor';
  return { draft: true, message: '', internal: internal, to_hint: hint, rejection_id: String(rj.id || ''), code: rj.code, file_name: row.file_name,
    brief: ['Task: ' + task, 'Why the invoice was rejected: ' + reason.label, 'What the reviewer found: ' + String(rj.note || ''),
      'What has to happen next: ' + reason.next, 'Document: ' + (row.file_name || ''),
      lines.length ? 'The invoice as read:\n' + lines.join('\n') : 'Nothing else was read from the invoice.'].join('\n') };
}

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

var POLICY_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** A policy's JSON must fit one data-table cell (about 4,000 characters) with room to spare. */
var POLICY_MAX_CHARS = 3500;

/** The fingerprint of a policy version, over the one before it and everything saved in it. */
function policyFingerprint(prevFp, row) {
  return sha256Hex([String(prevFp || ''), String(row.version), String(row.policy_json || ''),
    String(row.saved_by || ''), String(row.saved_at || ''), String(row.note || '')].join('\n'));
}

/**
 * A policy as saved: { admins, approvers, reviewers: "*" or [ids], two_approvers_above, names },
 * each person in one list only (the highest), names kept only for people listed. Returns
 * { policy } or { error } (a sentence for the admin).
 */
function cleanPolicy(p) {
  if (typeof p === 'string') { try { p = JSON.parse(p); } catch (e) { return { error: 'The policy is not valid JSON.' }; } }
  if (!p || typeof p !== 'object' || Array.isArray(p)) { return { error: 'The policy must be an object.' }; }
  var bad = '';
  function ids(list, what) {
    if (list === undefined || list === null) { return []; }
    if (!Array.isArray(list)) { bad = bad || what + ' must be a list of user ids.'; return []; }
    var out = [];
    list.forEach(function (x) {
      var id = String(x === null || x === undefined ? '' : x).trim();
      if (!POLICY_ID_RE.test(id)) { bad = bad || 'Not a user id in ' + what + ': "' + id.slice(0, 40) + '".'; return; }
      if (out.indexOf(id) === -1) { out.push(id); }
    });
    return out;
  }
  var admins = ids(p.admins, 'admins');
  var approvers = ids(p.approvers, 'approvers').filter(function (id) { return admins.indexOf(id) === -1; });
  var reviewers = p.reviewers === '*' ? '*' : ids(p.reviewers, 'reviewers').filter(function (id) {
    return admins.indexOf(id) === -1 && approvers.indexOf(id) === -1;
  });
  // Rules editors may also hold a decision role; admins change rules anyway, so are not listed twice.
  var rulesEditors = ids(p.rules_editors, 'rules editors').filter(function (id) { return admins.indexOf(id) === -1; });
  var two = p.two_approvers_above === undefined || p.two_approvers_above === null || p.two_approvers_above === '' ? 10 : Number(p.two_approvers_above);
  if (!isFinite(two) || two < 1 || two > 1000) { bad = bad || 'The two-approver threshold must be a number from 1 to 1000 (times the approval limit).'; }
  var names = {};
  var listed = admins.concat(approvers, reviewers === '*' ? [] : reviewers, rulesEditors);
  if (p.names && typeof p.names === 'object' && !Array.isArray(p.names)) {
    Object.keys(p.names).sort().forEach(function (id) {
      var n = String(p.names[id] === null || p.names[id] === undefined ? '' : p.names[id]).replace(/\s+/g, ' ').trim().slice(0, 80);
      if (n && listed.indexOf(id) !== -1) { names[id] = n; }
    });
  }
  // Who handles each kind of rejection: a manager or admin named in this policy.
  var owners = {};
  if (p.reject_owners !== undefined && p.reject_owners !== null) {
    if (typeof p.reject_owners !== 'object' || Array.isArray(p.reject_owners)) { bad = bad || 'Who handles rejections must be reason -> user id.'; }
    else {
      Object.keys(p.reject_owners).sort().forEach(function (code) {
        var id = String(p.reject_owners[code] === null || p.reject_owners[code] === undefined ? '' : p.reject_owners[code]).trim();
        if (!id) { return; }
        var reason = rejectReason(code);
        if (!reason) { bad = bad || 'Not a rejection reason: "' + code.slice(0, 40) + '".'; return; }
        var ok = reason.owner_role === 'admin' ? admins.indexOf(id) !== -1 : admins.indexOf(id) !== -1 || approvers.indexOf(id) !== -1;
        if (!ok) { bad = bad || reason.label + ' must go to ' + (reason.owner_role === 'admin' ? 'an admin' : 'a manager or admin') + ' in this policy.'; return; }
        owners[code] = id;
      });
    }
  }
  if (bad) { return { error: bad }; }
  var policy = { admins: admins, approvers: approvers, reviewers: reviewers, two_approvers_above: two, names: names };
  if (rulesEditors.length) { policy.rules_editors = rulesEditors; }
  if (Object.keys(owners).length) { policy.reject_owners = owners; }
  return { policy: policy };
}

/** What changed between two policies, in words, for the history and the audit log. */
function policyChanges(before, after) {
  var out = [];
  function roleIn(p, id) {
    if (!p) { return ''; }
    if ((p.admins || []).indexOf(id) !== -1) { return 'admin'; }
    if ((p.approvers || []).indexOf(id) !== -1) { return 'manager'; }
    if (Array.isArray(p.reviewers) && p.reviewers.indexOf(id) !== -1) { return 'AP user'; }
    return '';
  }
  function who(id) { var n = (after && after.names && after.names[id]) || (before && before.names && before.names[id]); return n ? n + ' (' + id + ')' : id; }
  var ids = [];
  [before, after].forEach(function (p) {
    if (!p) { return; }
    (p.admins || []).concat(p.approvers || [], Array.isArray(p.reviewers) ? p.reviewers : [], p.rules_editors || []).forEach(function (id) {
      if (ids.indexOf(id) === -1) { ids.push(id); }
    });
  });
  function editor(p, id) { return !!(p && (p.rules_editors || []).indexOf(id) !== -1); }
  ids.forEach(function (id) {
    var was = roleIn(before, id), now = roleIn(after, id);
    if (was !== now) {
      out.push(!was ? 'added ' + who(id) + ' as ' + (now || 'rules editor') : !now ? 'removed ' + who(id) + ' (was ' + was + ')' : who(id) + ': ' + was + ' to ' + now);
    }
    if (editor(before, id) !== editor(after, id) && (was || now)) {
      out.push(who(id) + (editor(after, id) ? ' may now change fields and rules' : ' may no longer change fields and rules'));
    } else if (editor(before, id) !== editor(after, id)) {
      out.push(editor(after, id) ? 'added ' + who(id) + ' as rules editor' : 'removed ' + who(id) + ' (was rules editor)');
    }
  });
  var anyB = before && before.reviewers === '*', anyA = after && after.reviewers === '*';
  if (anyB !== anyA) { out.push(anyA ? 'anyone signed in is now an AP user' : 'only listed people are AP users'); }
  var tb = before ? before.two_approvers_above : null, ta = after ? after.two_approvers_above : null;
  if (tb !== ta && ta !== null) { out.push('two approvals above ' + ta + ' times the limit' + (tb !== null && tb !== undefined ? ' (was ' + tb + ')' : '')); }
  var ob = (before && before.reject_owners) || {}, oa = (after && after.reject_owners) || {};
  REJECT_REASONS.forEach(function (r) {
    if ((ob[r.code] || '') === (oa[r.code] || '')) { return; }
    out.push('"' + r.label + '" rejections go to ' + (oa[r.code] ? who(oa[r.code]) : 'any ' + (r.owner_role === 'admin' ? 'admin' : 'manager')));
  });
  return out;
}

/**
 * The policy in force, from its rows in the data table.
 *   rows      [{ version, policy_json, saved_by, saved_at, prev_fp, fp, note }], any order
 *   head      { version, fp } as the last save left it in workflow storage, or null
 *   settings  approval_policy from the project settings: its admins may always repair the
 *             policy, and it is the policy until the first version is saved
 * Returns { ok, source: 'table' | 'settings', version, policy, fp, saved_by, saved_at,
 * problem, history: newest first, at most 20 }. ok false means approvals stop: policy is null.
 */
function readPolicyVersions(rows, head, settings) {
  var glass = cleanPolicy(settings || {});
  var glassAdmins = glass.policy ? glass.policy.admins : [];
  var list = (Array.isArray(rows) ? rows : []).map(function (r) {
    return { version: Number(r && r.version), policy_json: String((r && r.policy_json) || ''), saved_by: String((r && r.saved_by) || ''),
      saved_at: String((r && r.saved_at) || ''), prev_fp: String((r && r.prev_fp) || ''), fp: String((r && r.fp) || ''), note: String((r && r.note) || '') };
  }).filter(function (r) { return r.version >= 1 && r.version === Math.floor(r.version); });
  list.sort(function (a, b) { return b.version - a.version; });
  var parsed = {};
  list.forEach(function (r) { var c = cleanPolicy(r.policy_json); parsed[r.version + ':' + r.fp] = c.policy || null; });
  var history = list.slice(0, 20).map(function (r, i) {
    var prev = list[i + 1];
    return { version: r.version, saved_by: r.saved_by, saved_at: r.saved_at, note: r.note, reset: r.prev_fp === 'reset',
      changes: policyChanges(prev ? parsed[prev.version + ':' + prev.fp] : null, parsed[r.version + ':' + r.fp]) };
  });
  var headV = head && Number(head.version) >= 1 ? Number(head.version) : 0;
  function broken(problem) {
    return { ok: false, source: 'table', version: list.length ? list[0].version : headV, policy: null, fp: list.length ? list[0].fp : '',
      saved_by: '', saved_at: '', problem: problem, history: history, settings_admins: glassAdmins };
  }

  if (!list.length) {
    if (headV) { return broken('Version ' + headV + ' of the approval policy was saved, but the table holds no versions: rows were deleted outside the app.'); }
    return { ok: true, source: 'settings', version: 0, policy: glass.policy && glass.policy.admins.length ? glass.policy : null, fp: '',
      saved_by: '', saved_at: '', problem: '', history: [], settings_admins: glassAdmins };
  }
  var top = list[0];
  if (list.length > 1 && list[1].version === top.version) {
    return broken('Two versions numbered ' + top.version + ' were saved at the same moment.');
  }
  if (!headV || headV !== top.version || String(head.fp || '') !== top.fp) {
    return broken('The newest version in the table (' + top.version + ') is not the last one saved (' + (headV || 'none') + '): the table was changed outside the app.');
  }
  var byVersion = {};
  list.forEach(function (r) { (byVersion[r.version] = byVersion[r.version] || []).push(r); });
  var cur = top;
  for (;;) {
    if (policyFingerprint(cur.prev_fp, cur) !== cur.fp) { return broken('Version ' + cur.version + ' was changed outside the app.'); }
    if (cur.prev_fp === 'reset') {
      if (glassAdmins.indexOf(cur.saved_by) === -1) { return broken('Version ' + cur.version + ' restarted the policy but was not saved by an admin named in the project settings.'); }
      break;
    }
    if (cur.version === 1) {
      if (cur.prev_fp !== '') { return broken('Version 1 names a version before it.'); }
      break;
    }
    var before = byVersion[cur.version - 1] || [];
    if (before.length !== 1) { return broken('Version ' + (cur.version - 1) + ' is ' + (before.length ? 'duplicated' : 'missing') + '.'); }
    if (before[0].fp !== cur.prev_fp) { return broken('Version ' + (cur.version - 1) + ' was changed outside the app.'); }
    cur = before[0];
  }
  var policy = parsed[top.version + ':' + top.fp];
  if (!policy || !policy.admins.length) { return broken('Version ' + top.version + ' is not a usable policy.'); }
  return { ok: true, source: 'table', version: top.version, policy: policy, fp: top.fp, saved_by: top.saved_by, saved_at: top.saved_at,
    problem: '', history: history, settings_admins: glassAdmins };
}

/**
 * The review roles, as declared in helix.config.ts (roles) and assigned on the Helix project's
 * Access Control tab (2026-12-11). Helix role id -> the policy's own name for it.
 *   ap_user      AP user: corrects, saves, uploads; approves only when nothing holds the invoice
 *   manager      Manager: also rejects, and approves past a finding with a reason, up to the limit
 *   rules_editor Rules editor: changes the Fields and Rules pages (no invoice decisions alone)
 *   admin        Admin: everything, including the approval policy
 */
var HELIX_ROLES = { admin: 'admin', manager: 'approver', ap_user: 'reviewer', rules_editor: 'rules_editor' };

/**
 * The policy in force, with who holds which role taken from the signed request (the roles Helix
 * gave the signed-in user, ctx.identity.user.roles) instead of the policy's own lists. Only the
 * asker is known this way, so the lists hold just them: every check that asks "is this person an
 * admin / manager / AP user / rules editor" reads the Helix roles. A request without a roles list
 * (a scheduled run, or an older app) keeps the policy's lists. An empty list means no role: every
 * decision is refused (fail closed). The policy's saved lists stay in stored_policy, untouched.
 */
function withHelixRoles(state, user, roles) {
  if (!Array.isArray(roles) || !state || !state.policy) { return state; }
  var u = String(user === null || user === undefined ? '' : user).trim();
  var held = roles.map(function (r) { return String(r); }).filter(function (r) { return HELIX_ROLES.hasOwnProperty(r); });
  var one = function (id) { return u && held.indexOf(id) !== -1 ? [u] : []; };
  var p = JSON.parse(JSON.stringify(state.policy));
  p.admins = one('admin');
  p.approvers = one('manager');
  p.reviewers = one('ap_user');
  p.rules_editors = one('rules_editor');
  var out = {};
  Object.keys(state).forEach(function (k) { out[k] = state[k]; });
  out.policy = p;
  out.stored_policy = state.policy;
  out.roles_from = 'helix';
  out.helix_roles = held;
  return out;
}

/**
 * Whether this person may save this policy, and what to write if so.
 *   a: { state (the policy in force, as read), user, proposed, expect_version, note, now }
 * Returns { ok: false, code, message } or { ok: true, row, head, changes }. Only an admin may
 * save; an admin named in the project settings may also save when the policy is broken (the
 * new version restarts the chain). Nobody may leave the policy with no admin, and an admin
 * may not take away their own admin role.
 */
function planPolicySave(a) {
  var state = a.state || {};
  var user = String(a.user || '').trim();
  function no(code, message) { return { ok: false, code: code, message: message }; }
  if (!POLICY_ID_RE.test(user)) { return no('NO_USER', 'The app did not say who is saving.'); }
  var glass = (state.settings_admins || []).indexOf(user) !== -1;
  var current = state.policy || null;
  if (state.ok) {
    if (!glass && !(current && current.admins.indexOf(user) !== -1)) { return no('NOT_ADMIN', 'Only an admin can change the approval policy.'); }
    if (Number(a.expect_version) !== Number(state.version)) {
      return no('STALE', 'The policy was changed (it is now version ' + state.version + ') since you opened it. Reload and try again.');
    }
  } else if (!glass) {
    return no('BROKEN', 'The approval policy failed its check (' + state.problem + ') Only an admin named in the project settings can save it again.');
  }
  // With roles from Helix (withHelixRoles), who holds a role is set on the Helix project's Access
  // Control tab, not on this page. The saved lists become a snapshot of Helix at the time of the
  // save (a.roster, user id -> Helix role ids, which the app reads from Helix and signs), so names
  // and rejection owners are checked against who really holds a role; without a roster the lists
  // stay as they were. Only the rest of the policy (two approvers above, names, owners) is edited.
  var stored = state.roles_from === 'helix' ? (state.stored_policy || {}) : null;
  var proposed = a.proposed;
  if (stored) {
    var src = typeof proposed === 'string' ? (function () { try { return JSON.parse(proposed); } catch (e) { return null; } })() : proposed;
    if (src && typeof src === 'object' && !Array.isArray(src)) {
      proposed = JSON.parse(JSON.stringify(src));
      var roster = a.roster && typeof a.roster === 'object' && !Array.isArray(a.roster) ? a.roster : null;
      var lists = { admins: 'admin', approvers: 'manager', reviewers: 'ap_user', rules_editors: 'rules_editor' };
      Object.keys(lists).forEach(function (k) {
        if (roster) {
          proposed[k] = Object.keys(roster).sort().filter(function (id) {
            return Array.isArray(roster[id]) && roster[id].indexOf(lists[k]) !== -1;
          });
        } else if (stored[k] !== undefined) { proposed[k] = stored[k]; } else { delete proposed[k]; }
      });
    }
  }
  var c = cleanPolicy(proposed);
  if (c.error) { return no('BAD_POLICY', c.error); }
  var p = c.policy;
  if (!stored) {
    if (!p.admins.length) { return no('NO_ADMIN', 'Keep at least one admin.'); }
    if (!glass && p.admins.indexOf(user) === -1) { return no('OWN_ADMIN', 'You cannot take away your own admin role. Ask another admin.'); }
  }
  current = stored && stored.admins ? stored : current;
  var json = JSON.stringify(p);
  if (json.length > POLICY_MAX_CHARS) { return no('TOO_LONG', 'The policy is too long to keep in one row. Remove some names or people.'); }
  if (state.ok && state.source === 'table' && current && JSON.stringify(current) === json) { return no('UNCHANGED', 'Nothing changed.'); }
  var version = Number(state.version || 0) + 1;
  var row = { version: version, policy_json: json, saved_by: user, saved_at: String(a.now || ''),
    prev_fp: state.ok ? (state.source === 'table' ? state.fp : '') : 'reset', note: String(a.note || '').replace(/\s+/g, ' ').trim().slice(0, 200) };
  row.fp = policyFingerprint(row.prev_fp, row);
  return { ok: true, row: row, head: { version: version, fp: row.fp }, changes: policyChanges(current, p) };
}

/** What the admin page shows: the policy, who this person is to it, and the limits in force. */
function policyView(state, user, limits) {
  var u = String(user || '').trim();
  var p = state.policy;
  var role = !p ? '' : p.admins.indexOf(u) !== -1 ? 'admin' : p.approvers.indexOf(u) !== -1 ? 'approver'
    : (p.reviewers === '*' || (Array.isArray(p.reviewers) && p.reviewers.indexOf(u) !== -1)) ? 'reviewer' : '';
  var glass = (state.settings_admins || []).indexOf(u) !== -1;
  var rulesEditor = role === 'admin' || glass || !!(p && (p.rules_editors || []).indexOf(u) !== -1);
  return {
    ok: state.ok, source: state.source, version: state.version, problem: state.problem || '',
    policy: state.roles_from === 'helix' ? (state.stored_policy || p) : p,
    roles_from: state.roles_from === 'helix' ? 'helix' : 'policy', helix_roles: state.helix_roles || [],
    saved_by: state.saved_by || '', saved_at: state.saved_at || '', history: state.history || [],
    settings_admins: state.settings_admins || [], limits: limits || {},
    you: { id: u, role: role, settings_admin: glass, can_edit: glass || (state.ok && role === 'admin'),
      rules_editor: rulesEditor && (glass || state.ok) }
  };
}

/* ---- Field settings: what admins change about the fields, without code ---------------------
 *
 * Admins can relabel a built-in field, tell the model where to find it, or hide one the rules do
 * not read, and can add fields of their own (custom fields), each text, a number or a date, and
 * each either required or not. A required custom field that is missing, or read below the review
 * floor, or not found on the page, holds the invoice for review. Kept like the approval policy:
 * a new row per save in field_settings_versions, chained by fingerprints, with the last version's
 * number and fingerprint in account storage (field_settings_head) so WF-I can check it too.
 * Settings that fail the check hold every invoice for review and are not applied.
 */

/** A settings document must fit one data-table cell, like a policy. */
var FIELD_SETTINGS_MAX_CHARS = 3500;
var CUSTOM_FIELD_TYPES = ['text', 'number', 'date'];
var CUSTOM_FIELDS_MAX = 12;
var FIELD_LABEL_MAX = 40;
var FIELD_GUIDE_MAX = 200;
var CUSTOM_KEY_RE = /^[a-z][a-z0-9_]{1,39}$/;
/** The stored name of a custom field: Custom_<key>. */
var CUSTOM_PREFIX = 'Custom_';

/**
 * Built-in fields an admin may hide: nothing in the rules reads them. Every other built-in is
 * read by a check (the totals, the due date, the bank details, the bill-to and remit-to tests,
 * duplicates), so hiding it would quietly switch that check off, and it is refused.
 */
var FIELD_HIDEABLE = (function () {
  var out = { po_number: 1, vendor_tax_id: 1 };
  ADDRESS_PARTS.forEach(function (p) { out['vendor_address_' + p] = 1; out['ship_to_address_' + p] = 1; });
  return out;
})();

/** Text an admin typed that goes into a prompt or a label: one line, no prompt markers, capped. */
function settingText(s, max) {
  return String(s === undefined || s === null ? '' : s)
    .replace(/-{2,}\s*(BEGIN|END)\b[^\n]*/gi, '')
    .replace(/\u007b\$/g, '\u007b $')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, max);
}

/** The key a new custom field gets from its label: "Cost centre" -> cost_centre. */
function customFieldKey(label) {
  var k = String(label || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  if (k && !/^[a-z]/.test(k)) { k = ('f_' + k).slice(0, 40); }
  return k;
}

/** The plain-words name of a built-in field: invoice_number -> Invoice number. */
function builtinFieldLabel(name) {
  var stored = INVOICE_FIELDS[name] || name;
  var t = String(stored).replace(/^Inv_/, '').replace(/_/g, ' ');
  return t;
}

/* ---- Rules: what rules editors change about the checks, without code ----------------------
 *
 * Kept in the field settings document as rules (one version chain, one cell, already read by
 * WF-I and FIN-API), so a change to the mapping and a change to the rules are saved, checked
 * and audited the same way, and both need a rules editor or an admin:
 *   limits             { <ISO currency>: amount }: the auto-approve limit per currency, over the
 *                      project settings and the built-in defaults
 *   own_company_names  [name]: who we are, in place of own_company_names in the project settings
 *   warn_only          [finding code]: findings that only warn instead of holding the invoice.
 *                      Only RULE_SOFTENABLE: every check that protects a payment (duplicates,
 *                      paid, bank, who is paid or billed, amounts, the limit) always holds.
 *   netsuite           'hold' (the default, omitted) | 'warn' | 'off': whether the NetSuite
 *                      checks (vendor set up and active, PO found, open, same vendor, currency,
 *                      amount left) hold the invoice, only warn, or are not run.
 */
var RULE_SOFTENABLE = {
  TAX_RATE_MISMATCH: 'The tax rate printed does not match the tax amount',
  BAD_DATE: 'The invoice date cannot be read as a date',
  DUE_BEFORE_INVOICE: 'The due date is before the invoice date',
  DUE_DATE_TERMS_MISMATCH: 'The due date does not match the payment terms',
  DUE_DATE_IMPLAUSIBLE: 'The due date is unusually far from the invoice date',
  VAT_CHECKSUM: "The vendor's UK VAT number fails its check digits"
};
/** The check each softenable finding belongs to, shown as a warning (w) when only that finding failed it. */
var RULE_CHECK_OF = { TAX_RATE_MISMATCH: 'tax_rate', BAD_DATE: 'dates', DUE_BEFORE_INVOICE: 'due_date',
  DUE_DATE_TERMS_MISMATCH: 'due_date', DUE_DATE_IMPLAUSIBLE: 'due_date', VAT_CHECKSUM: 'vat' };
var RULES_MAX_CURRENCIES = 20;
var OWN_NAMES_MAX = 10;

/** Rules as saved, or null when there are none. Returns { rules } or { error }. */
function cleanRules(r) {
  if (r === undefined || r === null) { return { rules: null }; }
  if (typeof r !== 'object' || Array.isArray(r)) { return { error: 'The rules must be an object.' }; }
  var out = {};
  if (r.limits !== undefined && r.limits !== null) {
    if (typeof r.limits !== 'object' || Array.isArray(r.limits)) { return { error: 'Approval limits must be currency to amount.' }; }
    var ks = Object.keys(r.limits);
    if (ks.length > RULES_MAX_CURRENCIES) { return { error: 'At most ' + RULES_MAX_CURRENCIES + ' currencies.' }; }
    var lim = {};
    for (var i = 0; i < ks.length; i++) {
      var cur = String(ks[i]).trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(cur)) { return { error: '"' + settingText(ks[i], 10) + '" is not a currency code.' }; }
      var raw = r.limits[ks[i]];
      var n = typeof raw === 'number' ? raw : parseMoney(raw);
      if (n === null || !isFinite(n) || n < 0 || n > 1e12) { return { error: 'The ' + cur + ' limit must be an amount of 0 or more.' }; }
      lim[cur] = Math.round(n * 100) / 100;
    }
    var sorted = {};
    Object.keys(lim).sort().forEach(function (k) { sorted[k] = lim[k]; });
    if (Object.keys(sorted).length) { out.limits = sorted; }
  }
  if (r.own_company_names !== undefined && r.own_company_names !== null) {
    if (!Array.isArray(r.own_company_names)) { return { error: 'Your company names must be a list.' }; }
    var names = [], seen = {};
    r.own_company_names.forEach(function (x) {
      var t = settingText(x, 80);
      if (t && !seen[t.toLowerCase()]) { seen[t.toLowerCase()] = 1; names.push(t); }
    });
    if (names.length > OWN_NAMES_MAX) { return { error: 'At most ' + OWN_NAMES_MAX + ' company names.' }; }
    if (names.length) { out.own_company_names = names; }
  }
  if (r.warn_only !== undefined && r.warn_only !== null) {
    if (!Array.isArray(r.warn_only)) { return { error: 'Warn-only findings must be a list.' }; }
    var codes = [];
    for (var j = 0; j < r.warn_only.length; j++) {
      var c = String(r.warn_only[j] || '').trim().toUpperCase();
      if (!RULE_SOFTENABLE[c]) { return { error: settingText(c, 40) + ' cannot be set to warn only: it protects payments.' }; }
      if (codes.indexOf(c) === -1) { codes.push(c); }
    }
    codes.sort();
    if (codes.length) { out.warn_only = codes; }
  }
  if (r.netsuite !== undefined && r.netsuite !== null && r.netsuite !== '') {
    var nm = String(r.netsuite).trim().toLowerCase();
    if (NETSUITE_MODES.indexOf(nm) === -1) { return { error: 'NetSuite checks must be hold, warn or off.' }; }
    if (nm !== 'hold') { out.netsuite = nm; }
  }
  return { rules: Object.keys(out).length ? out : null };
}

/** The rules in force from a field settings state, or null. */
function settingsRules(state) {
  var st = state && state.ok ? state.settings : null;
  return st && st.rules ? st.rules : null;
}

/** The per-currency limits with the rules' limits over them. */
function limitsWithRules(limits, rules) {
  var out = {};
  Object.keys(limits || {}).forEach(function (k) { out[k] = limits[k]; });
  if (rules && rules.limits) { Object.keys(rules.limits).forEach(function (k) { out[k] = rules.limits[k]; }); }
  return out;
}

/**
 * The rules' warn-only findings, applied to a validation (from validateInvoice): each becomes a
 * warning, its check a w, and the route is worked out again. Changes v in place and returns it.
 */
function applyWarnOnly(v, rules) {
  var soft = rules && Array.isArray(rules.warn_only) ? rules.warn_only : [];
  if (!soft.length || !v || !Array.isArray(v.errors)) { return v; }
  var keep = [], moved = [];
  v.errors.forEach(function (e) { (e && RULE_SOFTENABLE[e.code] && soft.indexOf(e.code) !== -1 ? moved : keep).push(e); });
  if (!moved.length) { return v; }
  v.errors = keep;
  v.warnings = Array.isArray(v.warnings) ? v.warnings : [];
  moved.forEach(function (e) {
    v.warnings.push({ field: e.field, code: e.code, message: e.message + ' (a warning only, set on the Rules page)' });
    var check = RULE_CHECK_OF[e.code];
    var still = keep.some(function (k) { return RULE_CHECK_OF[k.code] === check; });
    if (check && v.checks && v.checks[check] === 'f' && !still) { v.checks[check] = 'w'; }
  });
  var lowReq = (v.low_confidence_fields || []).filter(function (l) { return l.required; });
  var blocking = keep.length > 0 || lowReq.length > 0;
  v.review_reason = keep.length ? keep[0].message
    : lowReq.length ? 'Low read confidence on ' + lowReq.map(function (l) { return String(l.field).replace(/_/g, ' '); }).join(', ') : null;
  if (!blocking && v.route === 'needs_review') { v.route = v.payable === false ? 'filed' : 'auto_approved'; }
  return v;
}


/** What changed in the rules, in words. */
function rulesChanges(b, a) {
  var out = [];
  b = b || {}; a = a || {};
  var bl = b.limits || {}, al = a.limits || {};
  Object.keys(bl).concat(Object.keys(al)).filter(function (k, i, all) { return all.indexOf(k) === i; }).sort().forEach(function (k) {
    if (bl[k] === al[k]) { return; }
    out.push(al[k] === undefined ? k + ' limit back to the default' : k + ' limit ' + al[k] + (bl[k] !== undefined ? ' (was ' + bl[k] + ')' : ''));
  });
  var bn = (b.own_company_names || []).join(', '), an = (a.own_company_names || []).join(', ');
  if (bn !== an) { out.push(an ? 'our company names: ' + an : 'our company names back to the project settings'); }
  var bw = b.warn_only || [], aw = a.warn_only || [];
  aw.forEach(function (c) { if (bw.indexOf(c) === -1) { out.push(c + ' now only warns'); } });
  bw.forEach(function (c) { if (aw.indexOf(c) === -1) { out.push(c + ' holds again'); } });
  var bm = b.netsuite || 'hold', am = a.netsuite || 'hold';
  if (bm !== am) { out.push('NetSuite checks ' + (am === 'hold' ? 'hold again' : am === 'warn' ? 'only warn' : 'are off') + ' (were ' + bm + ')'); }
  return out;
}

/**
 * Field settings as saved: { fields: { <built-in name>: { label?, hidden?, guide? } },
 * custom: [{ key, label, type, required, guide }] }. Returns { settings } or { error }.
 */
function cleanFieldSettings(p) {
  if (typeof p === 'string') { try { p = JSON.parse(p); } catch (e) { return { error: 'The field settings are not valid JSON.' }; } }
  if (!p || typeof p !== 'object' || Array.isArray(p)) { return { error: 'The field settings must be an object.' }; }
  var fields = {}, custom = [], seen = {};
  var inF = p.fields && typeof p.fields === 'object' && !Array.isArray(p.fields) ? p.fields : {};
  var keys = Object.keys(inF);
  for (var i = 0; i < keys.length; i++) {
    var name = keys[i], o = inF[name];
    if (!INVOICE_FIELDS[name]) { return { error: '"' + settingText(name, 40) + '" is not a built-in field.' }; }
    if (!o || typeof o !== 'object' || Array.isArray(o)) { continue; }
    var e = {};
    var label = settingText(o.label, FIELD_LABEL_MAX);
    if (label && label !== builtinFieldLabel(name)) { e.label = label; }
    var guide = settingText(o.guide, FIELD_GUIDE_MAX);
    if (guide) { e.guide = guide; }
    if (o.hidden === true) {
      if (!FIELD_HIDEABLE[name]) { return { error: builtinFieldLabel(name) + ' cannot be hidden: the checks read it.' }; }
      e.hidden = true;
    }
    if (Object.keys(e).length) { fields[name] = e; }
  }
  var inC = Array.isArray(p.custom) ? p.custom : [];
  if (inC.length > CUSTOM_FIELDS_MAX) { return { error: 'At most ' + CUSTOM_FIELDS_MAX + ' custom fields.' }; }
  for (var j = 0; j < inC.length; j++) {
    var c = inC[j] || {};
    var cl = settingText(c.label, FIELD_LABEL_MAX);
    if (!cl) { return { error: 'Custom field ' + (j + 1) + ' needs a name.' }; }
    var key = String(c.key || '').trim() || customFieldKey(cl);
    if (!CUSTOM_KEY_RE.test(key)) { return { error: '"' + cl + '" needs a name that starts with a letter.' }; }
    if (INVOICE_FIELDS[key] || key === 'line_items' || key === 'custom_fields') { return { error: '"' + cl + '" has the same name as a built-in field.' }; }
    if (seen[key]) { return { error: 'Two custom fields are both called "' + cl + '".' }; }
    seen[key] = 1;
    var type = CUSTOM_FIELD_TYPES.indexOf(c.type) !== -1 ? c.type : 'text';
    custom.push({ key: key, label: cl, type: type, required: c.required === true, guide: settingText(c.guide, FIELD_GUIDE_MAX) });
  }
  var cr = cleanRules(p.rules);
  if (cr.error) { return { error: cr.error }; }
  var out = { fields: fields, custom: custom };
  if (cr.rules) { out.rules = cr.rules; }
  return { settings: out };
}

/** What changed between two settings, in words, for the history and the audit log. */
function fieldSettingsChanges(before, after) {
  var out = rulesChanges(before && before.rules, after && after.rules);
  var b = before || { fields: {}, custom: [] }, a = after || { fields: {}, custom: [] };
  var names = Object.keys(b.fields || {}).concat(Object.keys(a.fields || {})).filter(function (n, i, all) { return all.indexOf(n) === i; });
  names.forEach(function (n) {
    var x = (b.fields || {})[n] || {}, y = (a.fields || {})[n] || {}, nm = builtinFieldLabel(n);
    if ((x.label || '') !== (y.label || '')) { out.push(y.label ? nm + ' shown as "' + y.label + '"' : nm + ' label reset'); }
    if (!!x.hidden !== !!y.hidden) { out.push(nm + (y.hidden ? ' hidden' : ' shown again')); }
    if ((x.guide || '') !== (y.guide || '')) { out.push(nm + (y.guide ? ' guidance changed' : ' guidance removed')); }
  });
  var bk = {}, ak = {};
  (b.custom || []).forEach(function (c) { bk[c.key] = c; });
  (a.custom || []).forEach(function (c) { ak[c.key] = c; });
  (a.custom || []).forEach(function (c) {
    var was = bk[c.key];
    if (!was) { out.push('added ' + c.label + ' (' + c.type + (c.required ? ', required' : '') + ')'); return; }
    if (was.label !== c.label) { out.push(was.label + ' renamed ' + c.label); }
    if (was.type !== c.type) { out.push(c.label + ' is now a ' + c.type); }
    if (was.required !== c.required) { out.push(c.label + (c.required ? ' now required' : ' no longer required')); }
    if ((was.guide || '') !== (c.guide || '')) { out.push(c.label + ' guidance changed'); }
  });
  (b.custom || []).forEach(function (c) { if (!ak[c.key]) { out.push('removed ' + c.label); } });
  return out;
}

/**
 * The field settings in force, from their rows.
 *   rows  [{ version, settings_json, saved_by, saved_at, prev_fp, fp, note }], any order
 *   head  { version, fp } as the last save left it in account storage, or null
 * Returns { ok, source: 'none' | 'table', version, settings, fp, saved_by, saved_at, problem,
 * history (newest first, at most 20) }. ok false: the settings are not applied and every invoice
 * is held for review until an admin saves them again.
 */
function readFieldSettings(rows, head) {
  var list = (Array.isArray(rows) ? rows : []).map(function (r) {
    return { version: Number(r && r.version), policy_json: String((r && (r.settings_json !== undefined ? r.settings_json : r.policy_json)) || ''),
      saved_by: String((r && r.saved_by) || ''), saved_at: String((r && r.saved_at) || ''), prev_fp: String((r && r.prev_fp) || ''),
      fp: String((r && r.fp) || ''), note: String((r && r.note) || '') };
  }).filter(function (r) { return r.version >= 1 && r.version === Math.floor(r.version); });
  list.sort(function (a, b) { return b.version - a.version; });
  var parsed = {};
  list.forEach(function (r) { var c = cleanFieldSettings(r.policy_json); parsed[r.version + ':' + r.fp] = c.settings || null; });
  var history = list.slice(0, 20).map(function (r, i) {
    var prev = list[i + 1];
    return { version: r.version, saved_by: r.saved_by, saved_at: r.saved_at, note: r.note, reset: r.prev_fp === 'reset',
      changes: fieldSettingsChanges(prev ? parsed[prev.version + ':' + prev.fp] : null, parsed[r.version + ':' + r.fp]) };
  });
  var headV = head && Number(head.version) >= 1 ? Number(head.version) : 0;
  function broken(problem) {
    return { ok: false, source: 'table', version: list.length ? list[0].version : headV, settings: null, fp: list.length ? list[0].fp : '',
      saved_by: '', saved_at: '', problem: problem, history: history };
  }
  if (!list.length) {
    if (headV) { return broken('Version ' + headV + ' of the field settings was saved, but the table holds no versions: rows were deleted outside the app.'); }
    return { ok: true, source: 'none', version: 0, settings: { fields: {}, custom: [] }, fp: '', saved_by: '', saved_at: '', problem: '', history: [] };
  }
  var top = list[0];
  if (list.length > 1 && list[1].version === top.version) { return broken('Two versions numbered ' + top.version + ' were saved at the same moment.'); }
  if (!headV || headV !== top.version || String(head.fp || '') !== top.fp) {
    return broken('The newest version in the table (' + top.version + ') is not the last one saved (' + (headV || 'none') + '): the table was changed outside the app.');
  }
  var byVersion = {};
  list.forEach(function (r) { (byVersion[r.version] = byVersion[r.version] || []).push(r); });
  var cur = top;
  for (;;) {
    if (policyFingerprint(cur.prev_fp, cur) !== cur.fp) { return broken('Version ' + cur.version + ' was changed outside the app.'); }
    if (cur.prev_fp === 'reset') { break; }
    if (cur.version === 1) {
      if (cur.prev_fp !== '') { return broken('Version 1 names a version before it.'); }
      break;
    }
    var before = byVersion[cur.version - 1] || [];
    if (before.length !== 1) { return broken('Version ' + (cur.version - 1) + ' is ' + (before.length ? 'duplicated' : 'missing') + '.'); }
    if (before[0].fp !== cur.prev_fp) { return broken('Version ' + (cur.version - 1) + ' was changed outside the app.'); }
    cur = before[0];
  }
  var settings = parsed[top.version + ':' + top.fp];
  if (!settings) { return broken('Version ' + top.version + ' is not usable field settings.'); }
  return { ok: true, source: 'table', version: top.version, settings: settings, fp: top.fp, saved_by: top.saved_by, saved_at: top.saved_at,
    problem: '', history: history };
}

/**
 * May this person change the field settings (the mapping and the rules)? The approval policy's
 * admins and rules editors, and the settings admins.
 */
function fieldSettingsAdmin(policyState, user) {
  var u = String(user || '').trim();
  if (!u) { return false; }
  if ((policyState && policyState.settings_admins || []).indexOf(u) !== -1) { return true; }
  var p = policyState && policyState.ok && policyState.policy;
  return !!(p && (p.admins.indexOf(u) !== -1 || (p.rules_editors || []).indexOf(u) !== -1));
}

/**
 * Whether this person may save these field settings, and what to write if so.
 *   a: { state (readFieldSettings), policy (readPolicyVersions), user, proposed, expect_version, note, now }
 * Returns { ok: false, code, message } or { ok: true, row, head, changes }. Settings that failed
 * their check may be saved again by an admin; the new version restarts the chain.
 */
function planFieldSettingsSave(a) {
  var state = a.state || {};
  var user = String(a.user || '').trim();
  function no(code, message) { return { ok: false, code: code, message: message }; }
  if (!POLICY_ID_RE.test(user)) { return no('NO_USER', 'The app did not say who is saving.'); }
  if (!fieldSettingsAdmin(a.policy, user)) { return no('NOT_ADMIN', 'Only a rules editor or an admin can change the fields and rules.'); }
  if (state.ok && Number(a.expect_version) !== Number(state.version)) {
    return no('STALE', 'The fields were changed (now version ' + state.version + ') since you opened them. Reload and try again.');
  }
  var c = cleanFieldSettings(a.proposed);
  if (c.error) { return no('BAD_SETTINGS', c.error); }
  var s = c.settings;
  // A custom field keeps its key for good: invoices already read store their values under it.
  var json = JSON.stringify(s);
  if (json.length > FIELD_SETTINGS_MAX_CHARS) { return no('TOO_LONG', 'The field settings are too long to keep in one row. Shorten some guidance or remove a field.'); }
  if (state.ok && state.settings && JSON.stringify(state.settings) === json) { return no('UNCHANGED', 'Nothing changed.'); }
  var version = Number(state.version || 0) + 1;
  var row = { version: version, settings_json: json, saved_by: user, saved_at: String(a.now || ''),
    prev_fp: state.ok ? (state.source === 'table' ? state.fp : '') : 'reset', note: settingText(a.note, 200) };
  row.fp = policyFingerprint(row.prev_fp, { version: row.version, policy_json: row.settings_json, saved_by: row.saved_by, saved_at: row.saved_at, note: row.note });
  return { ok: true, row: row, head: { version: version, fp: row.fp }, changes: fieldSettingsChanges(state.ok ? state.settings : null, s) };
}

/** The built-in fields, in the order the review app shows them, with what may be done to each. */
function builtinFieldList() {
  return Object.keys(INVOICE_FIELDS).map(function (n) {
    return { name: n, stored: INVOICE_FIELDS[n], label: builtinFieldLabel(n), hideable: !!FIELD_HIDEABLE[n],
      required: INVOICE_REQUIRED.indexOf(n) !== -1 };
  });
}

/** What the fields page shows. */
function fieldSettingsView(state, policyState, user, configLimits) {
  return {
    // For the Rules page: which findings may only warn, and the limits in force with the rules applied.
    softenable: Object.keys(RULE_SOFTENABLE).map(function (c) { return { code: c, description: RULE_SOFTENABLE[c] }; }),
    limits_in_force: limitsWithRules(configLimits || DEFAULT_AUTO_APPROVE_LIMITS, settingsRules(state)),
    config_limits: configLimits || DEFAULT_AUTO_APPROVE_LIMITS,
    ok: state.ok, source: state.source, version: state.version, problem: state.problem || '',
    settings: state.settings, saved_by: state.saved_by || '', saved_at: state.saved_at || '', history: state.history || [],
    builtins: builtinFieldList(), types: CUSTOM_FIELD_TYPES, max_custom: CUSTOM_FIELDS_MAX,
    you: { id: String(user || '').trim(), can_edit: fieldSettingsAdmin(policyState, user) }
  };
}

/**
 * What the extraction prompt is told about the fields: each custom field to read, as a
 * custom_fields object, and each admin's note on where a field is printed. '' when there is nothing.
 */
function fieldsPromptBlock(state) {
  var s = state && state.ok ? state.settings : null;
  if (!s) { return ''; }
  var out = [];
  var guides = Object.keys(s.fields || {}).filter(function (n) { return s.fields[n].guide && !s.fields[n].hidden; });
  if ((s.custom || []).length) {
    out.push('Also return "custom_fields": an object with exactly these keys, each copied exactly as printed, or null when the page does not print it:');
    s.custom.forEach(function (c) {
      out.push('- "' + c.key + '": ' + (c.type === 'number' ? 'number | null, a plain number' : 'string | null' + (c.type === 'date' ? ', the date exactly as printed' : ''))
        + ' // ' + c.label + (c.guide ? '. ' + c.guide : ''));
    });
  }
  if (guides.length) {
    out.push('Where to find fields on these documents:');
    guides.forEach(function (n) { out.push('- ' + n + ': ' + s.fields[n].guide); });
  }
  return out.length ? 'FIELDS SET BY THE ACCOUNTS TEAM\n' + out.join('\n') + '\n\n' : '';
}

/**
 * The field settings, applied to one read. Called by shapeInvoiceRecord with what it has
 * already worked out; changes fields and v (the validation) in place.
 */
function applyFieldSettingsToRecord(state, ex, fields, v, tokens, raw, floor, noText) {
  if (!state) { return; }
  if (!state.ok) {
    v.errors.push({ field: 'fields', code: 'FIELD_SETTINGS_BROKEN',
      message: 'The field settings failed their check (' + (state.problem || 'unknown problem') + ') An admin must save them again.' });
    v.route = 'needs_review';
    return;
  }
  var s = state.settings || {};
  var custom = s.custom || [];
  if (!custom.length) { return; }
  var got = ex.custom_fields && typeof ex.custom_fields === 'object' && !Array.isArray(ex.custom_fields) ? ex.custom_fields : {};
  var failed = false, noted = false;
  custom.forEach(function (c) {
    var name = CUSTOM_PREFIX + c.key, val = got[c.key];
    if (c.type === 'number') { var n = parseMoney(val); val = n === null ? null : n; }
    var blank = val === undefined || val === null || String(val).trim() === '';
    if (blank) {
      if (c.required) {
        v.errors.push({ field: name, code: 'CUSTOM_FIELD_MISSING', message: c.label + ' was not found' });
        failed = true;
      }
      return;
    }
    if (typeof val === 'string') { val = val.replace(/\s+/g, ' ').trim().slice(0, 300); }
    var conf = null;
    if (!noText) {
      if (c.type === 'date') { conf = dateConfidence(raw, val); }
      if (conf === null) {
        conf = invoiceFieldConfidence(tokens, val, name, raw);
        // An identifier found whole on the page ('CC-410') is not partly found.
        var whole = typeof val === 'string' ? exactRunConfidence(tokens, val, raw) : null;
        if (whole !== null && (conf === null || whole > conf)) { conf = whole; }
      }
    }
    fields[name] = { v: val, c: noText ? null : conf };
    if (c.type === 'date') { var d = parseInvoiceDate(val, true); if (d && d.iso) { fields[name].iso = d.iso; } }
    if (noText) { return; }
    if (conf === null || conf < floor) {
      if (c.required) {
        v.errors.push({ field: name, code: 'CUSTOM_FIELD_UNSURE', value: String(val),
          message: conf === null ? c.label + ' "' + val + '" could not be found on the page' : c.label + ' was read at ' + Math.round(conf * 100) + '%' });
        failed = true;
      } else {
        v.low_confidence_fields.push({ field: name, confidence: conf === null ? 0 : conf, required: false });
        noted = true;
      }
    }
  });
  v.checks.custom = failed ? 'f' : noted ? 'w' : 'p';
  if (failed) { v.route = 'needs_review'; }
}

/** The built-in fields an admin hid, taken out of a read before anything sees them. */
function hideFields(state, ex) {
  var s = state && state.ok ? state.settings : null;
  if (!s) { return []; }
  var hidden = Object.keys(s.fields || {}).filter(function (n) { return s.fields[n].hidden && FIELD_HIDEABLE[n]; });
  hidden.forEach(function (n) { delete ex[n]; });
  return hidden;
}

/* ---- Where this project keeps its files (2026-12-11) ------------------------------------ */

/** The Configuration data keys naming the SharePoint drive and folders the pipeline uses. */
var SHAREPOINT_PLACE_KEYS = ['sharepoint_drive_id', 'inbox_folder_id', 'wip_folder_id', 'processed_folder_id',
  'exceptions_folder_id', 'evidence_folder_id'];

/**
 * The SharePoint drive and folders a step needs, from the step's input (each is a script
 * variable set to $.config.<key>). Until 2026-12-11 they were literals in every script, so a
 * copy of the project (staging, a customer's) worked on production's folders. Fails closed:
 * a step that is missing one throws rather than guess, because a wrong folder moves real
 * invoices.
 */
function sharepointPlaces(input, keys) {
  var out = {};
  var missing = [];
  (keys || SHAREPOINT_PLACE_KEYS).forEach(function (k) {
    var v = input && typeof input[k] === 'string' ? input[k].trim() : '';
    if (!v || v.indexOf('{') !== -1) missing.push(k); else out[k] = v;
  });
  if (missing.length) throw new Error('This step needs ' + missing.join(', ') + ' in the project Configuration data.');
  return out;
}

/* ---- Signed requests from the review app (security finding F-01, 2026-12-11) ----------- */

/**
 * Ed25519 signature check, synchronous and in plain JavaScript, for FIN-API.
 *
 * WHY HERE AND WHY BY HAND. FIN-API used to trust the user id the app sent, so anyone holding
 * the API Management client token could act as anyone. Now the app signs every request with a
 * private key only the Helix app holds, and FIN-API checks the signature against the public
 * keys in the project's Configuration data (app_signing_keys). A Tray script step has no
 * `require` and fails if the step is async, so Node's crypto and WebCrypto are both out: the
 * check has to be synchronous pure JS. This is the verify half of TweetNaCl 1.0.3
 * (https://tweetnacl.js.org, public domain), copied verbatim inside this closure: the field
 * arithmetic, SHA-512 and crypto_sign_open. tests/signing.test.ts checks it against signatures
 * made by Node's own Ed25519, including tampered ones.
 */
var ED25519 = (function () {
  var u64 = function(h, l) { this.hi = h|0 >>> 0; this.lo = l|0 >>> 0; };
  var gf = function(init) {
    var i, r = new Float64Array(16);
    if (init) for (i = 0; i < init.length; i++) r[i] = init[i];
    return r;
  };
  var gf0 = gf(),
      gf1 = gf([1]),
      _121665 = gf([0xdb41, 1]),
      D = gf([0x78a3, 0x1359, 0x4dca, 0x75eb, 0xd8ab, 0x4141, 0x0a4d, 0x0070, 0xe898, 0x7779, 0x4079, 0x8cc7, 0xfe73, 0x2b6f, 0x6cee, 0x5203]),
      D2 = gf([0xf159, 0x26b2, 0x9b94, 0xebd6, 0xb156, 0x8283, 0x149a, 0x00e0, 0xd130, 0xeef3, 0x80f2, 0x198e, 0xfce7, 0x56df, 0xd9dc, 0x2406]),
      X = gf([0xd51a, 0x8f25, 0x2d60, 0xc956, 0xa7b2, 0x9525, 0xc760, 0x692c, 0xdc5c, 0xfdd6, 0xe231, 0xc0a4, 0x53fe, 0xcd6e, 0x36d3, 0x2169]),
      Y = gf([0x6658, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666]),
      I = gf([0xa0b0, 0x4a0e, 0x1b27, 0xc4ee, 0xe478, 0xad2f, 0x1806, 0x2f43, 0xd7a7, 0x3dfb, 0x0099, 0x2b4d, 0xdf0b, 0x4fc1, 0x2480, 0x2b83]);
  var K = [
    new u64(0x428a2f98, 0xd728ae22), new u64(0x71374491, 0x23ef65cd),
    new u64(0xb5c0fbcf, 0xec4d3b2f), new u64(0xe9b5dba5, 0x8189dbbc),
    new u64(0x3956c25b, 0xf348b538), new u64(0x59f111f1, 0xb605d019),
    new u64(0x923f82a4, 0xaf194f9b), new u64(0xab1c5ed5, 0xda6d8118),
    new u64(0xd807aa98, 0xa3030242), new u64(0x12835b01, 0x45706fbe),
    new u64(0x243185be, 0x4ee4b28c), new u64(0x550c7dc3, 0xd5ffb4e2),
    new u64(0x72be5d74, 0xf27b896f), new u64(0x80deb1fe, 0x3b1696b1),
    new u64(0x9bdc06a7, 0x25c71235), new u64(0xc19bf174, 0xcf692694),
    new u64(0xe49b69c1, 0x9ef14ad2), new u64(0xefbe4786, 0x384f25e3),
    new u64(0x0fc19dc6, 0x8b8cd5b5), new u64(0x240ca1cc, 0x77ac9c65),
    new u64(0x2de92c6f, 0x592b0275), new u64(0x4a7484aa, 0x6ea6e483),
    new u64(0x5cb0a9dc, 0xbd41fbd4), new u64(0x76f988da, 0x831153b5),
    new u64(0x983e5152, 0xee66dfab), new u64(0xa831c66d, 0x2db43210),
    new u64(0xb00327c8, 0x98fb213f), new u64(0xbf597fc7, 0xbeef0ee4),
    new u64(0xc6e00bf3, 0x3da88fc2), new u64(0xd5a79147, 0x930aa725),
    new u64(0x06ca6351, 0xe003826f), new u64(0x14292967, 0x0a0e6e70),
    new u64(0x27b70a85, 0x46d22ffc), new u64(0x2e1b2138, 0x5c26c926),
    new u64(0x4d2c6dfc, 0x5ac42aed), new u64(0x53380d13, 0x9d95b3df),
    new u64(0x650a7354, 0x8baf63de), new u64(0x766a0abb, 0x3c77b2a8),
    new u64(0x81c2c92e, 0x47edaee6), new u64(0x92722c85, 0x1482353b),
    new u64(0xa2bfe8a1, 0x4cf10364), new u64(0xa81a664b, 0xbc423001),
    new u64(0xc24b8b70, 0xd0f89791), new u64(0xc76c51a3, 0x0654be30),
    new u64(0xd192e819, 0xd6ef5218), new u64(0xd6990624, 0x5565a910),
    new u64(0xf40e3585, 0x5771202a), new u64(0x106aa070, 0x32bbd1b8),
    new u64(0x19a4c116, 0xb8d2d0c8), new u64(0x1e376c08, 0x5141ab53),
    new u64(0x2748774c, 0xdf8eeb99), new u64(0x34b0bcb5, 0xe19b48a8),
    new u64(0x391c0cb3, 0xc5c95a63), new u64(0x4ed8aa4a, 0xe3418acb),
    new u64(0x5b9cca4f, 0x7763e373), new u64(0x682e6ff3, 0xd6b2b8a3),
    new u64(0x748f82ee, 0x5defb2fc), new u64(0x78a5636f, 0x43172f60),
    new u64(0x84c87814, 0xa1f0ab72), new u64(0x8cc70208, 0x1a6439ec),
    new u64(0x90befffa, 0x23631e28), new u64(0xa4506ceb, 0xde82bde9),
    new u64(0xbef9a3f7, 0xb2c67915), new u64(0xc67178f2, 0xe372532b),
    new u64(0xca273ece, 0xea26619c), new u64(0xd186b8c7, 0x21c0c207),
    new u64(0xeada7dd6, 0xcde0eb1e), new u64(0xf57d4f7f, 0xee6ed178),
    new u64(0x06f067aa, 0x72176fba), new u64(0x0a637dc5, 0xa2c898a6),
    new u64(0x113f9804, 0xbef90dae), new u64(0x1b710b35, 0x131c471b),
    new u64(0x28db77f5, 0x23047d84), new u64(0x32caab7b, 0x40c72493),
    new u64(0x3c9ebe0a, 0x15c9bebc), new u64(0x431d67c4, 0x9c100d4c),
    new u64(0x4cc5d4be, 0xcb3e42b6), new u64(0x597f299c, 0xfc657e2a),
    new u64(0x5fcb6fab, 0x3ad6faec), new u64(0x6c44198c, 0x4a475817)
  ];
  var iv = new Uint8Array([
    0x6a,0x09,0xe6,0x67,0xf3,0xbc,0xc9,0x08,
    0xbb,0x67,0xae,0x85,0x84,0xca,0xa7,0x3b,
    0x3c,0x6e,0xf3,0x72,0xfe,0x94,0xf8,0x2b,
    0xa5,0x4f,0xf5,0x3a,0x5f,0x1d,0x36,0xf1,
    0x51,0x0e,0x52,0x7f,0xad,0xe6,0x82,0xd1,
    0x9b,0x05,0x68,0x8c,0x2b,0x3e,0x6c,0x1f,
    0x1f,0x83,0xd9,0xab,0xfb,0x41,0xbd,0x6b,
    0x5b,0xe0,0xcd,0x19,0x13,0x7e,0x21,0x79
  ]);
  var L = new Float64Array([0xed, 0xd3, 0xf5, 0x5c, 0x1a, 0x63, 0x12, 0x58, 0xd6, 0x9c, 0xf7, 0xa2, 0xde, 0xf9, 0xde, 0x14, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x10]);

  function modL(r, x) {
    var carry, i, j, k;
    for (i = 63; i >= 32; --i) {
      carry = 0;
      for (j = i - 32, k = i - 12; j < k; ++j) {
        x[j] += carry - 16 * x[i] * L[j - (i - 32)];
        carry = Math.floor((x[j] + 128) / 256);
        x[j] -= carry * 256;
      }
      x[j] += carry;
      x[i] = 0;
    }
    carry = 0;
    for (j = 0; j < 32; j++) {
      x[j] += carry - (x[31] >> 4) * L[j];
      carry = x[j] >> 8;
      x[j] &= 255;
    }
    for (j = 0; j < 32; j++) x[j] -= carry * L[j];
    for (i = 0; i < 32; i++) {
      x[i+1] += x[i] >> 8;
      r[i] = x[i] & 255;
    }
  }
  function ld32(x, i) {
    var u = x[i+3] & 0xff;
    u = (u<<8)|(x[i+2] & 0xff);
    u = (u<<8)|(x[i+1] & 0xff);
    return (u<<8)|(x[i+0] & 0xff);
  }
  function dl64(x, i) {
    var h = (x[i] << 24) | (x[i+1] << 16) | (x[i+2] << 8) | x[i+3];
    var l = (x[i+4] << 24) | (x[i+5] << 16) | (x[i+6] << 8) | x[i+7];
    return new u64(h, l);
  }
  function st32(x, j, u) {
    var i;
    for (i = 0; i < 4; i++) { x[j+i] = u & 255; u >>>= 8; }
  }
  function ts64(x, i, u) {
    x[i]   = (u.hi >> 24) & 0xff;
    x[i+1] = (u.hi >> 16) & 0xff;
    x[i+2] = (u.hi >>  8) & 0xff;
    x[i+3] = u.hi & 0xff;
    x[i+4] = (u.lo >> 24)  & 0xff;
    x[i+5] = (u.lo >> 16)  & 0xff;
    x[i+6] = (u.lo >>  8)  & 0xff;
    x[i+7] = u.lo & 0xff;
  }
  function vn(x, xi, y, yi, n) {
    var i,d = 0;
    for (i = 0; i < n; i++) d |= x[xi+i]^y[yi+i];
    return (1 & ((d - 1) >>> 8)) - 1;
  }
  function crypto_verify_32(x, xi, y, yi) {
    return vn(x,xi,y,yi,32);
  }
  function set25519(r, a) {
    var i;
    for (i = 0; i < 16; i++) r[i] = a[i]|0;
  }
  function car25519(o) {
    var c;
    var i;
    for (i = 0; i < 16; i++) {
        o[i] += 65536;
        c = Math.floor(o[i] / 65536);
        o[(i+1)*(i<15?1:0)] += c - 1 + 37 * (c-1) * (i===15?1:0);
        o[i] -= (c * 65536);
    }
  }
  function sel25519(p, q, b) {
    var t, c = ~(b-1);
    for (var i = 0; i < 16; i++) {
      t = c & (p[i] ^ q[i]);
      p[i] ^= t;
      q[i] ^= t;
    }
  }
  function pack25519(o, n) {
    var i, j, b;
    var m = gf(), t = gf();
    for (i = 0; i < 16; i++) t[i] = n[i];
    car25519(t);
    car25519(t);
    car25519(t);
    for (j = 0; j < 2; j++) {
      m[0] = t[0] - 0xffed;
      for (i = 1; i < 15; i++) {
        m[i] = t[i] - 0xffff - ((m[i-1]>>16) & 1);
        m[i-1] &= 0xffff;
      }
      m[15] = t[15] - 0x7fff - ((m[14]>>16) & 1);
      b = (m[15]>>16) & 1;
      m[14] &= 0xffff;
      sel25519(t, m, 1-b);
    }
    for (i = 0; i < 16; i++) {
      o[2*i] = t[i] & 0xff;
      o[2*i+1] = t[i]>>8;
    }
  }
  function neq25519(a, b) {
    var c = new Uint8Array(32), d = new Uint8Array(32);
    pack25519(c, a);
    pack25519(d, b);
    return crypto_verify_32(c, 0, d, 0);
  }
  function par25519(a) {
    var d = new Uint8Array(32);
    pack25519(d, a);
    return d[0] & 1;
  }
  function unpack25519(o, n) {
    var i;
    for (i = 0; i < 16; i++) o[i] = n[2*i] + (n[2*i+1] << 8);
    o[15] &= 0x7fff;
  }
  function A(o, a, b) {
    var i;
    for (i = 0; i < 16; i++) o[i] = (a[i] + b[i])|0;
  }
  function Z(o, a, b) {
    var i;
    for (i = 0; i < 16; i++) o[i] = (a[i] - b[i])|0;
  }
  function M(o, a, b) {
    var i, j, t = new Float64Array(31);
    for (i = 0; i < 31; i++) t[i] = 0;
    for (i = 0; i < 16; i++) {
      for (j = 0; j < 16; j++) {
        t[i+j] += a[i] * b[j];
      }
    }
    for (i = 0; i < 15; i++) {
      t[i] += 38 * t[i+16];
    }
    for (i = 0; i < 16; i++) o[i] = t[i];
    car25519(o);
    car25519(o);
  }
  function S(o, a) {
    M(o, a, a);
  }
  function inv25519(o, i) {
    var c = gf();
    var a;
    for (a = 0; a < 16; a++) c[a] = i[a];
    for (a = 253; a >= 0; a--) {
      S(c, c);
      if(a !== 2 && a !== 4) M(c, c, i);
    }
    for (a = 0; a < 16; a++) o[a] = c[a];
  }
  function pow2523(o, i) {
    var c = gf();
    var a;
    for (a = 0; a < 16; a++) c[a] = i[a];
    for (a = 250; a >= 0; a--) {
        S(c, c);
        if(a !== 1) M(c, c, i);
    }
    for (a = 0; a < 16; a++) o[a] = c[a];
  }
  function add64() {
    var a = 0, b = 0, c = 0, d = 0, m16 = 65535, l, h, i;
    for (i = 0; i < arguments.length; i++) {
      l = arguments[i].lo;
      h = arguments[i].hi;
      a += (l & m16); b += (l >>> 16);
      c += (h & m16); d += (h >>> 16);
    }

    b += (a >>> 16);
    c += (b >>> 16);
    d += (c >>> 16);

    return new u64((c & m16) | (d << 16), (a & m16) | (b << 16));
  }
  function shr64(x, c) {
    return new u64((x.hi >>> c), (x.lo >>> c) | (x.hi << (32 - c)));
  }
  function xor64() {
    var l = 0, h = 0, i;
    for (i = 0; i < arguments.length; i++) {
      l ^= arguments[i].lo;
      h ^= arguments[i].hi;
    }
    return new u64(h, l);
  }
  function R(x, c) {
    var h, l, c1 = 32 - c;
    if (c < 32) {
      h = (x.hi >>> c) | (x.lo << c1);
      l = (x.lo >>> c) | (x.hi << c1);
    } else if (c < 64) {
      h = (x.lo >>> c) | (x.hi << c1);
      l = (x.hi >>> c) | (x.lo << c1);
    }
    return new u64(h, l);
  }
  function Ch(x, y, z) {
    var h = (x.hi & y.hi) ^ (~x.hi & z.hi),
        l = (x.lo & y.lo) ^ (~x.lo & z.lo);
    return new u64(h, l);
  }
  function Maj(x, y, z) {
    var h = (x.hi & y.hi) ^ (x.hi & z.hi) ^ (y.hi & z.hi),
        l = (x.lo & y.lo) ^ (x.lo & z.lo) ^ (y.lo & z.lo);
    return new u64(h, l);
  }
  function Sigma0(x) { return xor64(R(x,28), R(x,34), R(x,39)); }
  function Sigma1(x) { return xor64(R(x,14), R(x,18), R(x,41)); }
  function sigma0(x) { return xor64(R(x, 1), R(x, 8), shr64(x,7)); }
  function sigma1(x) { return xor64(R(x,19), R(x,61), shr64(x,6)); }
  function crypto_hashblocks(x, m, n) {
    var z = [], b = [], a = [], w = [], t, i, j;

    for (i = 0; i < 8; i++) z[i] = a[i] = dl64(x, 8*i);

    var pos = 0;
    while (n >= 128) {
      for (i = 0; i < 16; i++) w[i] = dl64(m, 8*i+pos);
      for (i = 0; i < 80; i++) {
        for (j = 0; j < 8; j++) b[j] = a[j];
        t = add64(a[7], Sigma1(a[4]), Ch(a[4], a[5], a[6]), K[i], w[i%16]);
        b[7] = add64(t, Sigma0(a[0]), Maj(a[0], a[1], a[2]));
        b[3] = add64(b[3], t);
        for (j = 0; j < 8; j++) a[(j+1)%8] = b[j];
        if (i%16 === 15) {
          for (j = 0; j < 16; j++) {
            w[j] = add64(w[j], w[(j+9)%16], sigma0(w[(j+1)%16]), sigma1(w[(j+14)%16]));
          }
        }
      }

      for (i = 0; i < 8; i++) {
        a[i] = add64(a[i], z[i]);
        z[i] = a[i];
      }

      pos += 128;
      n -= 128;
    }

    for (i = 0; i < 8; i++) ts64(x, 8*i, z[i]);
    return n;
  }
  function crypto_hash(out, m, n) {
    var h = new Uint8Array(64), x = new Uint8Array(256);
    var i, b = n;

    for (i = 0; i < 64; i++) h[i] = iv[i];

    crypto_hashblocks(h, m, n);
    n %= 128;

    for (i = 0; i < 256; i++) x[i] = 0;
    for (i = 0; i < n; i++) x[i] = m[b-n+i];
    x[n] = 128;

    n = 256-128*(n<112?1:0);
    x[n-9] = 0;
    ts64(x, n-8, new u64((b / 0x20000000) | 0, b << 3));
    crypto_hashblocks(h, x, n);

    for (i = 0; i < 64; i++) out[i] = h[i];

    return 0;
  }
  function add(p, q) {
    var a = gf(), b = gf(), c = gf(),
        d = gf(), e = gf(), f = gf(),
        g = gf(), h = gf(), t = gf();

    Z(a, p[1], p[0]);
    Z(t, q[1], q[0]);
    M(a, a, t);
    A(b, p[0], p[1]);
    A(t, q[0], q[1]);
    M(b, b, t);
    M(c, p[3], q[3]);
    M(c, c, D2);
    M(d, p[2], q[2]);
    A(d, d, d);
    Z(e, b, a);
    Z(f, d, c);
    A(g, d, c);
    A(h, b, a);

    M(p[0], e, f);
    M(p[1], h, g);
    M(p[2], g, f);
    M(p[3], e, h);
  }
  function cswap(p, q, b) {
    var i;
    for (i = 0; i < 4; i++) {
      sel25519(p[i], q[i], b);
    }
  }
  function pack(r, p) {
    var tx = gf(), ty = gf(), zi = gf();
    inv25519(zi, p[2]);
    M(tx, p[0], zi);
    M(ty, p[1], zi);
    pack25519(r, ty);
    r[31] ^= par25519(tx) << 7;
  }
  function scalarmult(p, q, s) {
    var b, i;
    set25519(p[0], gf0);
    set25519(p[1], gf1);
    set25519(p[2], gf1);
    set25519(p[3], gf0);
    for (i = 255; i >= 0; --i) {
      b = (s[(i/8)|0] >> (i&7)) & 1;
      cswap(p, q, b);
      add(q, p);
      add(p, p);
      cswap(p, q, b);
    }
  }
  function scalarbase(p, s) {
    var q = [gf(), gf(), gf(), gf()];
    set25519(q[0], X);
    set25519(q[1], Y);
    set25519(q[2], gf1);
    M(q[3], X, Y);
    scalarmult(p, q, s);
  }
  function modL(r, x) {
    var carry, i, j, k;
    for (i = 63; i >= 32; --i) {
      carry = 0;
      for (j = i - 32, k = i - 12; j < k; ++j) {
        x[j] += carry - 16 * x[i] * L[j - (i - 32)];
        carry = Math.floor((x[j] + 128) / 256);
        x[j] -= carry * 256;
      }
      x[j] += carry;
      x[i] = 0;
    }
    carry = 0;
    for (j = 0; j < 32; j++) {
      x[j] += carry - (x[31] >> 4) * L[j];
      carry = x[j] >> 8;
      x[j] &= 255;
    }
    for (j = 0; j < 32; j++) x[j] -= carry * L[j];
    for (i = 0; i < 32; i++) {
      x[i+1] += x[i] >> 8;
      r[i] = x[i] & 255;
    }
  }
  function reduce(r) {
    var x = new Float64Array(64), i;
    for (i = 0; i < 64; i++) x[i] = r[i];
    for (i = 0; i < 64; i++) r[i] = 0;
    modL(r, x);
  }
  function unpackneg(r, p) {
    var t = gf(), chk = gf(), num = gf(),
        den = gf(), den2 = gf(), den4 = gf(),
        den6 = gf();

    set25519(r[2], gf1);
    unpack25519(r[1], p);
    S(num, r[1]);
    M(den, num, D);
    Z(num, num, r[2]);
    A(den, r[2], den);

    S(den2, den);
    S(den4, den2);
    M(den6, den4, den2);
    M(t, den6, num);
    M(t, t, den);

    pow2523(t, t);
    M(t, t, num);
    M(t, t, den);
    M(t, t, den);
    M(r[0], t, den);

    S(chk, r[0]);
    M(chk, chk, den);
    if (neq25519(chk, num)) M(r[0], r[0], I);

    S(chk, r[0]);
    M(chk, chk, den);
    if (neq25519(chk, num)) return -1;

    if (par25519(r[0]) === (p[31]>>7)) Z(r[0], gf0, r[0]);

    M(r[3], r[0], r[1]);
    return 0;
  }
  function crypto_sign_open(m, sm, n, pk) {
    var i;
    var t = new Uint8Array(32), h = new Uint8Array(64);
    var p = [gf(), gf(), gf(), gf()],
        q = [gf(), gf(), gf(), gf()];

    if (n < 64) return -1;

    if (unpackneg(q, pk)) return -1;

    for (i = 0; i < n; i++) m[i] = sm[i];
    for (i = 0; i < 32; i++) m[i+32] = pk[i];
    crypto_hash(h, m, n);
    reduce(h);
    scalarmult(p, q, h);

    scalarbase(q, sm.subarray(32));
    add(p, q);
    pack(t, p);

    n -= 64;
    if (crypto_verify_32(sm, 0, t, 0)) {
      for (i = 0; i < n; i++) m[i] = 0;
      return -1;
    }

    for (i = 0; i < n; i++) m[i] = sm[i + 64];
    return n;
  }

  return {
    /** True when sig (64 bytes) is pk's (32 bytes) Ed25519 signature of msg. Uint8Arrays. */
    verify: function (msg, sig, pk) {
      if (!(sig && sig.length === 64 && pk && pk.length === 32)) return false;
      var sm = new Uint8Array(64 + msg.length);
      var m = new Uint8Array(64 + msg.length);
      var i;
      for (i = 0; i < 64; i++) sm[i] = sig[i];
      for (i = 0; i < msg.length; i++) sm[i + 64] = msg[i];
      return crypto_sign_open(m, sm, sm.length, pk) >= 0;
    },
  };
})();

/** Bytes of a base64 string (standard or URL alphabet), or null when it is not base64. */
function base64Bytes(s) {
  if (typeof s !== 'string') return null;
  var t = s.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  if (!/^[A-Za-z0-9+/]*$/.test(t) || t.length % 4 === 1) return null;
  var A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  var out = new Uint8Array(Math.floor(t.length * 3 / 4));
  var buf = 0, bits = 0, n = 0;
  for (var i = 0; i < t.length; i++) {
    buf = (buf << 6) | A.indexOf(t[i]);
    bits += 6;
    if (bits >= 8) { bits -= 8; out[n++] = (buf >> bits) & 255; }
  }
  return out;
}

/** UTF-8 bytes of a string, without TextEncoder (the Tray sandbox is not promised one). */
function utf8Bytes(s) {
  var out = [];
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      var d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; }
    }
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return new Uint8Array(out);
}

/** How old or how far ahead a signed request may be, in milliseconds. */
var SIGNED_REQUEST_WINDOW_MS = 5 * 60 * 1000;

/**
 * The version of the request contract between the review app and FIN-API. Raise it when a
 * change on one side needs the other: FIN-API refuses a different one with a clear message,
 * so a half-done release fails loudly rather than oddly. Both sides read it from here.
 */
var FIN_API_CONTRACT = 2;

/** What is signed: a fixed label, the key id, the time and the exact payload text. */
function signedRequestMessage(kid, ts, payload) {
  return 'fin-api.v1\n' + kid + '\n' + ts + '\n' + payload;
}

/**
 * Check a signed request to FIN-API and return what it asks for.
 *
 * body.signed is { kid, ts, payload, sig }: payload is the request as JSON text, ts the time it
 * was signed (ms since 1970), sig the base64 Ed25519 signature of signedRequestMessage(kid, ts,
 * payload). keys is the app_signing_keys config value: JSON { "<kid>": "<base64 public key>" }.
 * Several keys may be trusted at once, so a key can be replaced without a gap.
 *
 * Fails closed: no keys configured, an unknown key, a bad signature, a stale or future time, a
 * payload that is not an object or the wrong contract version are all refusals.
 * Returns { ok: true, request } or { ok: false, message }.
 */
function verifySignedRequest(body, keys, now) {
  var refuse = function (message) { return { ok: false, message: message }; };
  var trusted = keys;
  if (typeof trusted === 'string') { try { trusted = JSON.parse(trusted); } catch (e) { trusted = null; } }
  if (!trusted || typeof trusted !== 'object' || !Object.keys(trusted).length) {
    return refuse('FIN-API has no app signing key configured (app_signing_keys), so it accepts no request.');
  }
  var s = body && body.signed;
  if (!s || typeof s !== 'object') return refuse('Unsigned request: FIN-API only accepts requests signed by the review app.');
  var kid = String(s.kid || '');
  if (!Object.prototype.hasOwnProperty.call(trusted, kid)) return refuse('The request was signed with a key FIN-API does not trust (' + kid.slice(0, 24) + ').');
  var ts = Number(s.ts);
  if (!isFinite(ts) || Math.abs(Number(now) - ts) > SIGNED_REQUEST_WINDOW_MS) return refuse('The request is too old or its clock is wrong. Try again.');
  if (typeof s.payload !== 'string') return refuse('The signed request has no payload.');
  var pk = base64Bytes(String(trusted[kid]));
  var sig = base64Bytes(String(s.sig || ''));
  if (!pk || pk.length !== 32) return refuse('The configured key ' + kid + ' is not a 32-byte Ed25519 public key.');
  if (!sig || !ED25519.verify(utf8Bytes(signedRequestMessage(kid, s.ts, s.payload)), sig, pk)) return refuse('The request signature does not match.');
  var request;
  try { request = JSON.parse(s.payload); } catch (e) { return refuse('The signed payload is not JSON.'); }
  if (!request || typeof request !== 'object' || Array.isArray(request)) return refuse('The signed payload is not an object.');
  if (Number(request.contract) !== FIN_API_CONTRACT) {
    return refuse('The review app and FIN-API are on different releases (app contract ' + request.contract + ', FIN-API ' + FIN_API_CONTRACT + '). Release both together.');
  }
  return { ok: true, request: request };
}

/* ---- File store: SharePoint or the NetSuite File Cabinet (FIN-FILES, 2026-12-18) -------------
 *
 * Every workflow that touched SharePoint now calls FIN-FILES with the Graph request it used to
 * make itself. With file_store "sharepoint" (the default) FIN-FILES makes that request unchanged.
 * With file_store "netsuite" it does the same thing in the NetSuite File Cabinet (SuiteQL to
 * look, SOAP to add, change and read files) and answers in Graph's shape, so the callers' logic,
 * written against Graph, is the same for both. Folder ids in the Configuration data are then
 * File Cabinet folder ids, and an invoice's drive_item_id is its file's internal id.
 *
 * What NetSuite cannot do the same way:
 *  - a claim is a check-then-move, not Graph's atomic If-Match move: the eTag (file id and its
 *    last-modified time) is compared just before the move. FIN-0 runs one at a time, so two
 *    claims of one file need two FIN-0 runs at once; FIN-P's ledger row still records both.
 *  - File Cabinet folders here are flat: a path with folders in it ("2026/x.json") becomes one
 *    name ("2026__x.json"), and finding it by path flattens it the same way.
 *  - there are no change notifications: new files are picked up by the intake workflows calling
 *    FIN-0 and by FIN-SCHED, not FIN-HOOK. FIN-RENEW's subscription renewal is answered as done.
 */
var FILE_STORES = ['sharepoint', 'netsuite'];
var GRAPH_ROOT = 'https://graph.microsoft.com/v1.0';

/** Which store the Configuration data names; anything unknown is refused, never guessed. */
function fileStoreName(v) {
  var s = String(v === undefined || v === null ? '' : v).trim().toLowerCase();
  if (!s) { return 'sharepoint'; }
  if (FILE_STORES.indexOf(s) === -1) { throw new Error('file_store must be sharepoint or netsuite, not "' + s + '".'); }
  return s;
}

/** UTF-8 text to base64, without Buffer or btoa (a Tray script step has neither for sure). */
function utf8ToBase64(text) {
  var str = String(text === undefined || text === null ? '' : text);
  var bytes = [];
  for (var i = 0; i < str.length; i++) {
    var c = str.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
      var d = str.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; }
    }
    if (c < 0x80) { bytes.push(c); }
    else if (c < 0x800) { bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63)); }
    else if (c < 0x10000) { bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); }
    else { bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); }
  }
  var A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  var out = '';
  for (var j = 0; j < bytes.length; j += 3) {
    var n = (bytes[j] << 16) | ((bytes[j + 1] || 0) << 8) | (bytes[j + 2] || 0);
    out += A[(n >> 18) & 63] + A[(n >> 12) & 63] + (j + 1 < bytes.length ? A[(n >> 6) & 63] : '=') + (j + 2 < bytes.length ? A[n & 63] : '=');
  }
  return out;
}

/** A File Cabinet file name for a Graph path under a folder: folders in the path are folded in. */
function fileCabinetName(path) {
  var parts = String(path || '').split('/').map(function (p) { try { return decodeURIComponent(p); } catch (e) { return p; } })
    .map(function (p) { return p.trim(); }).filter(Boolean);
  if (!parts.length || parts.some(function (p) { return p === '.' || p === '..'; })) { throw new Error('Not a file path: "' + path + '".'); }
  var name = parts.join('__');
  if (name.length > 100) { throw new Error('File name too long for the File Cabinet: "' + name.slice(0, 60) + '…".'); }
  return name;
}

var suiteqlQuoted = function (s) { return "'" + suiteqlText(s) + "'"; };
var nsId = function (v, what) {
  var s = String(v === undefined || v === null ? '' : v).trim();
  if (!/^\d{1,12}$/.test(s)) { throw new Error(what + ' must be a NetSuite internal id (digits), not "' + s + '".'); }
  return s;
};
// The account's own time zone, for both: a file's age is now_local - modified, whatever the zone.
var FILE_COLUMNS = "id, name, folder, filesize, filetype, TO_CHAR(lastmodifieddate, 'YYYY-MM-DD\"T\"HH24:MI:SS') AS modified, "
  + "TO_CHAR(CURRENT_DATE, 'YYYY-MM-DD\"T\"HH24:MI:SS') AS now_local";

/** The eTag the NetSuite store gives a file: its id and when it last changed. */
function fileCabinetETag(row) { return '"{' + String(row.id) + '},' + String(row.modified || '') + '"'; }

/** A File Cabinet file in Graph's driveItem shape (what the callers read). */
function fileCabinetItem(row) {
  // SuiteQL gives times in the account's zone, with no zone said: the age, NetSuite's now less the
  // file's time, is zone-free, and is taken back from this clock to give Graph's UTC time.
  var modified = null;
  if (row.modified) {
    var age = row.now_local ? Date.parse(String(row.now_local) + 'Z') - Date.parse(String(row.modified) + 'Z') : 0;
    modified = new Date(Date.now() - (isNaN(age) ? 0 : age)).toISOString().replace(/\.\d{3}Z$/, 'Z');
  }
  return {
    id: String(row.id), name: String(row.name), eTag: fileCabinetETag(row), cTag: fileCabinetETag(row),
    size: Number(row.filesize) || 0, lastModifiedDateTime: modified,
    file: { mimeType: /\.pdf$/i.test(String(row.name)) ? 'application/pdf' : 'application/octet-stream' },
    parentReference: { id: String(row.folder) }
  };
}

/**
 * FIN-FILES script-1: what the request asks for, and how this store does it.
 *
 * req: { op?: 'download', drive_item_id?, method, url (a full Graph URL) or endpoint (a Graph
 * path), if_match?, content_type?, conflict? ('rename'), body?, binary? (true when a file object
 * comes with it) }. store: the Configuration data's file_store.
 *
 * SharePoint: { store, route: 'sp-download' | 'sp-binary' | 'sp-raw', full_url, method, headers,
 * body }. NetSuite: { store, route: 'ns-noop' | 'ns-download' | 'ns-sql', op, sql?, ... }.
 */
function fileStorePlan(req, store) {
  var s = fileStoreName(store);
  var r = req || {};
  var op = String(r.op || '').trim();
  var method = String(r.method || 'GET').toUpperCase();
  var path = String(r.url || r.endpoint || '').trim();
  if (path.indexOf(GRAPH_ROOT) === 0) { path = path.slice(GRAPH_ROOT.length); }
  if (path && path.charAt(0) !== '/') { throw new Error('Not a Graph path: "' + path.slice(0, 80) + '".'); }
  var query = '';
  var q = path.indexOf('?');
  if (q !== -1) { query = path.slice(q + 1); path = path.slice(0, q); }
  if (r.conflict === 'rename' && method === 'PUT') { query += (query ? '&' : '') + '@microsoft.graph.conflictBehavior=rename'; }

  if (s === 'sharepoint') {
    if (op === 'download') {
      if (!r.drive_item_id) { throw new Error('download needs drive_item_id.'); }
      return { store: s, route: 'sp-download', drive_item_id: String(r.drive_item_id) };
    }
    if (!path) { throw new Error('FIN-FILES needs a Graph url or endpoint.'); }
    var headers = [];
    if (r.if_match) { headers.push({ key: 'If-Match', value: String(r.if_match) }); }
    if (r.content_type) { headers.push({ key: 'Content-Type', value: String(r.content_type) }); }
    return {
      store: s, route: r.binary ? 'sp-binary' : 'sp-raw', method: method,
      full_url: GRAPH_ROOT + path + (query ? '?' + query : ''), headers: headers,
      body: r.body === undefined || r.body === null ? (method === 'GET' ? '' : {}) : r.body
    };
  }

  // NetSuite File Cabinet.
  if (op === 'download') {
    return { store: s, route: 'ns-download', op: 'download', file_id: nsId(r.drive_item_id, 'drive_item_id') };
  }
  if (/^\/subscriptions(\/|$)/.test(path)) { return { store: s, route: 'ns-noop', op: 'noop', reply: { status_code: 200, body: {} } }; }
  var m = /^\/drives\/[^/]+\/items\/([^/:]+)(?::\/(.+?)(:\/content)?)?(\/children)?$/.exec(path);
  if (!m) { throw new Error('FIN-FILES (netsuite) cannot do ' + method + ' ' + path.slice(0, 120) + '.'); }
  var item = decodeURIComponent(m[1]), sub = m[2], content = !!m[3], children = !!m[4];
  var wantUrl = /downloadUrl/i.test(query);
  if (children && method === 'GET') {
    return { store: s, route: 'ns-sql', op: 'list', folder: nsId(item, 'folder'),
      sql: 'SELECT ' + FILE_COLUMNS + ' FROM file WHERE folder = ' + nsId(item, 'folder') + ' ORDER BY id' };
  }
  if (sub && content && method === 'PUT') {
    var name = fileCabinetName(sub);
    var folder = nsId(item, 'folder');
    var rename = /conflictBehavior=rename/.test(query);
    var textBody = r.binary ? null : (typeof r.body === 'string' ? r.body : JSON.stringify(r.body === undefined ? '' : r.body));
    return { store: s, route: 'ns-sql', op: 'put', folder: folder, name: name, rename: rename, binary: !!r.binary,
      content_base64: textBody === null ? null : utf8ToBase64(textBody),
      file_type: /\.pdf$/i.test(name) ? '_PDF' : '_PLAINTEXT',
      sql: 'SELECT ' + FILE_COLUMNS + ' FROM file WHERE folder = ' + folder + (rename ? '' : ' AND name = ' + suiteqlQuoted(name)) };
  }
  if (sub && !content && method === 'GET') {
    var fname = fileCabinetName(sub);
    var ffolder = nsId(item, 'folder');
    return { store: s, route: 'ns-sql', op: 'find', folder: ffolder, name: fname, want_url: wantUrl,
      sql: 'SELECT ' + FILE_COLUMNS + ' FROM file WHERE folder = ' + ffolder + ' AND name = ' + suiteqlQuoted(fname) };
  }
  if (!sub && !children && method === 'PATCH') {
    var body = r.body || {};
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    var to = body.parentReference && body.parentReference.id;
    if (!to) { throw new Error('FIN-FILES (netsuite) can only move a file (parentReference.id).'); }
    var id = nsId(item, 'drive_item_id');
    var target = nsId(to, 'parentReference.id');
    return { store: s, route: 'ns-sql', op: 'move', file_id: id, folder: target, if_match: r.if_match ? String(r.if_match) : '',
      sql: 'SELECT ' + FILE_COLUMNS + ' FROM file WHERE id = ' + id + ' OR (folder = ' + target
        + ' AND name IN (SELECT name FROM file WHERE id = ' + id + '))' };
  }
  if (!sub && !children && method === 'GET') {
    var gid = nsId(item, 'drive_item_id');
    return { store: s, route: 'ns-sql', op: 'item', file_id: gid, want_url: wantUrl,
      sql: 'SELECT ' + FILE_COLUMNS + ' FROM file WHERE id = ' + gid };
  }
  throw new Error('FIN-FILES (netsuite) cannot do ' + method + ' ' + path.slice(0, 120) + '.');
}

/** A free name in a folder: "x.pdf", then "x 1.pdf", "x 2.pdf"… as Graph's rename does. */
function freeFileName(name, taken) {
  var have = {};
  (taken || []).forEach(function (t) { have[String(t).toLowerCase()] = true; });
  if (!have[String(name).toLowerCase()]) { return name; }
  var dot = name.lastIndexOf('.');
  var stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
  for (var i = 1; i < 1000; i++) { var c = stem + ' ' + i + ext; if (!have[c.toLowerCase()]) { return c; } }
  throw new Error('No free name for "' + name + '".');
}

/** An error the callers read as an HTTP status (FIN-0's claim reads 412 and 404). */
function fileStoreFail(status, message) {
  return { action: 'fail', status_code: status, message: message + ' {"status_code":' + status + '}' };
}

/**
 * FIN-FILES script-2 (NetSuite): from the plan and the SuiteQL rows, what to do.
 * { action: 'reply', reply } | { action: 'fail', status_code, message } |
 * { action: 'add' | 'update', file_id?, fields, name, folder } | { action: 'get', file_id, item? }
 */
function fileStoreDecide(plan, rows) {
  var p = plan || {};
  var list = (Array.isArray(rows) ? rows : (rows && rows.items) || []).filter(function (x) { return x && x.id !== undefined; });
  if (p.op === 'list') {
    return { action: 'reply', reply: { status_code: 200, body: { value: list.map(fileCabinetItem) } } };
  }
  if (p.op === 'find' || p.op === 'item') {
    var hit = p.op === 'item' ? list.filter(function (x) { return String(x.id) === p.file_id; })[0] : list[0];
    if (!hit) { return fileStoreFail(404, 'Not found: ' + (p.name || p.file_id) + '.'); }
    if (p.want_url) { return { action: 'get', file_id: String(hit.id), item: fileCabinetItem(hit) }; }
    return { action: 'reply', reply: { status_code: 200, body: fileCabinetItem(hit) } };
  }
  if (p.op === 'move') {
    var cur = list.filter(function (x) { return String(x.id) === p.file_id; })[0];
    if (!cur) { return fileStoreFail(404, 'File ' + p.file_id + ' is not in the File Cabinet.'); }
    if (p.if_match && p.if_match !== fileCabinetETag(cur)) { return fileStoreFail(412, 'File ' + p.file_id + ' has changed since it was listed.'); }
    if (String(cur.folder) === p.folder) {
      return { action: 'reply', reply: { status_code: 200, body: fileCabinetItem(cur) } };
    }
    var taken = list.filter(function (x) { return String(x.id) !== p.file_id && String(x.folder) === p.folder; }).map(function (x) { return x.name; });
    var newName = freeFileName(String(cur.name), taken);
    var fields = [{ name: 'folder', attributes: { internalId: p.folder } }];
    if (newName !== String(cur.name)) { fields.push({ name: 'name', value: newName }); }
    return { action: 'update', file_id: p.file_id, fields: fields, name: newName, folder: p.folder, size: Number(cur.filesize) || 0 };
  }
  if (p.op === 'put') {
    var same = list.filter(function (x) { return String(x.name).toLowerCase() === String(p.name).toLowerCase(); })[0];
    var content = p.content_base64;
    if (content === null || content === undefined) { throw new Error('No file content to put.'); }
    if (same && !p.rename) {
      return { action: 'update', file_id: String(same.id), name: String(same.name), folder: p.folder,
        fields: [{ name: 'content', value: content }] };
    }
    var name = p.rename ? freeFileName(p.name, list.map(function (x) { return x.name; })) : p.name;
    return { action: 'add', name: name, folder: p.folder, fields: [
      { name: 'name', value: name }, { name: 'folder', attributes: { internalId: p.folder } },
      { name: 'fileType', value: p.file_type || '_PLAINTEXT' }, { name: 'content', value: content }] };
  }
  throw new Error('FIN-FILES has nothing to decide for "' + p.op + '".');
}

/**
 * FIN-FILES script-3 (NetSuite): the reply after a SOAP add or update, in Graph's shape.
 * Throws on a NetSuite refusal so the caller's error path runs, as a failed Graph call would.
 */
function fileStoreWritten(decision, soap) {
  var d = decision || {};
  var r = soap || {};
  var ok = r.isSuccess === true || r.isSuccess === 'true';
  var id = r.record && (r.record.internalId || (r.record.attributes && r.record.attributes.internalId));
  if (!ok || !id) {
    var why = JSON.stringify(r.status || r.error || r).slice(0, 300);
    throw new Error('NetSuite refused the file ' + (d.action === 'add' ? 'add' : 'change') + ' (' + (d.name || d.file_id) + '): ' + why + ' {"status_code":502}');
  }
  var now = new Date().toISOString().replace(/\.\d{3}Z$/, '');
  var row = { id: String(id), name: d.name, folder: d.folder, filesize: d.size || 0, modified: now };
  return { status_code: d.action === 'add' ? 201 : 200, body: fileCabinetItem(row) };
}

/** FIN-FILES (NetSuite), after a file was read and made a Tray file: a download's { file }, or a
 * find's driveItem with its download URL (the Tray file's URL, which lasts as a Graph one does). */
function fileStoreGot(plan, decision, file) {
  var f = file || {};
  if (!f.url) { throw new Error('NetSuite gave no file content for ' + ((decision && decision.file_id) || (plan && plan.file_id)) + '. {"status_code":502}'); }
  if (plan && plan.op === 'download') { return { file: f }; }
  var item = Object.assign({}, (decision && decision.item) || {});
  item['@microsoft.graph.downloadUrl'] = f.url;
  return { response: { status_code: 200, body: item } };
}


/* ===================================================================
 * The review app's files (FIN-API action "files", 2026-12-18)
 *
 * With file_store "netsuite" the app has no SharePoint auth: it asks FIN-API, which asks
 * FIN-FILES. Each op is built here from the configured folder ids, so the app can name an
 * invoice, an archive file or a new upload, never any other place in the store.
 *   pdf     (drive_item_id)  the invoice PDF, only from New Invoices, WIP, Processed or Exceptions
 *   words   (drive_item_id)  Evidence/<id>.json, the page words FIN-P kept
 *   archive (path)           Invoice Archive/<year>/<file>-row<n>.json (FIN-RETAIN)
 *   inbox   ()               the files waiting in New Invoices
 *   upload  (name, url)      put the PDF at url (a short-lived https link) into New Invoices
 * First step: appFileFirst gives FIN-FILES' request. Then appFileAfter reads its answer and
 * either replies or, for pdf, asks for the download. appFileReply builds the reply.
 * =================================================================== */
var APP_FILE_OPS = ['pdf', 'words', 'archive', 'inbox', 'upload'];
var APP_ARCHIVE_PATH = /^Invoice Archive\/(\d{4}|undated)\/[A-Za-z0-9_-]{1,80}-row\d{1,12}\.json$/;
var APP_MAX_PDF_BYTES = 15 * 1024 * 1024;

function appFileFolders(cfg) {
  var c = cfg || {};
  var pick = function (k) { return c[k] === undefined || c[k] === null ? '' : String(c[k]).trim(); };
  return { drive: pick('drive'), inbox: pick('inbox'), wip: pick('wip'), processed: pick('processed'),
    exceptions: pick('exceptions'), evidence: pick('evidence'), archive: pick('archive') };
}

function appFileFirst(input, cfg) {
  var b = input || {};
  var f = appFileFolders(cfg);
  var op = String(b.op || '').trim();
  var no = function (m) { return { ok: false, op: op, message: m }; };
  if (APP_FILE_OPS.indexOf(op) === -1) { return no('Unknown file request "' + op.slice(0, 20) + '".'); }
  if (!f.drive) { return no('The file store is not configured (sharepoint_drive_id).'); }
  var root = '/drives/' + f.drive + '/items/';
  var id = b.drive_item_id === undefined || b.drive_item_id === null ? '' : String(b.drive_item_id).trim();
  var goodId = /^[A-Za-z0-9!_-]{1,120}$/.test(id);
  if (op === 'pdf') {
    if (!goodId) { return no('drive_item_id is not an invoice file id.'); }
    return { ok: true, op: op, drive_item_id: id, req: { method: 'GET', endpoint: root + encodeURIComponent(id) } };
  }
  if (op === 'words') {
    if (!goodId) { return no('drive_item_id is not an invoice file id.'); }
    if (!f.evidence) { return no('The evidence folder is not configured.'); }
    return { ok: true, op: op, req: { method: 'GET',
      endpoint: root + f.evidence + ':/' + encodeURIComponent(id + '.json') + '?select=id,size,@microsoft.graph.downloadUrl' } };
  }
  if (op === 'archive') {
    var path = String(b.path || '');
    if (!APP_ARCHIVE_PATH.test(path)) { return no('Not an archive file.'); }
    if (!f.archive) { return no('The archive folder is not configured.'); }
    var rest = path.replace(/^Invoice Archive\//, '').split('/').map(encodeURIComponent).join('/');
    return { ok: true, op: op, req: { method: 'GET', endpoint: root + f.archive + ':/' + rest + '?select=id,size,@microsoft.graph.downloadUrl' } };
  }
  if (!f.inbox) { return no('The inbox folder is not configured.'); }
  if (op === 'inbox') {
    return { ok: true, op: op, req: { method: 'GET', endpoint: root + f.inbox + '/children?$select=name,createdDateTime,lastModifiedDateTime,file&$top=200' } };
  }
  var name = String(b.name || '').trim();
  var url = String(b.url || '').trim();
  if (!/^[^\/\\:*?"<>|#%]{1,200}\.pdf$/i.test(name) || /^\.|\.\./.test(name)) { return no('The file name is not usable.'); }
  if (!/^https:\/\/[^\s]+$/.test(url) || url.length > 4000) { return no('The upload link must be an https URL.'); }
  return { ok: true, op: op, req: { method: 'PUT', endpoint: root + f.inbox + ':/' + encodeURIComponent(name) + ':/content',
    content_type: 'application/pdf', conflict: 'rename',
    // Tray's file object needs every field; expires is the link's end, in Unix seconds.
    binary: { name: name, url: url, mime_type: 'application/pdf',
      expires: Number(b.expires) > 0 ? Math.floor(Number(b.expires)) : Math.floor(Date.now() / 1000) + 600 } } };
}

/** FIN-FILES' answer ({ response: { status_code, body } }, or null when the call failed). */
function appFileAfter(first, answer, cfg) {
  var f = appFileFolders(cfg);
  var reply = function (r) { return { reply: r, download: null }; };
  if (!first || !first.ok) { return reply({ ok: false, message: (first && first.message) || 'Bad file request.' }); }
  var res = answer && answer.response ? answer.response : null;
  var status = res ? Number(res.status_code) : 0;
  var body = res && res.body && typeof res.body === 'object' ? res.body : {};
  if (!res || status < 200 || status > 299) {
    return reply({ ok: false, message: first.op === 'upload' ? 'The file store would not take the file.' : 'Not found.' });
  }
  if (first.op === 'pdf') {
    var parent = String((body.parentReference && body.parentReference.id) || '');
    var allowed = [f.inbox, f.wip, f.processed, f.exceptions].filter(Boolean);
    if (allowed.indexOf(parent) === -1) { return reply({ ok: false, message: 'That file is not in the invoice folders.' }); }
    var name = String(body.name || '');
    if (Number(body.size || 0) > APP_MAX_PDF_BYTES) { return reply({ ok: false, name: name, message: 'File is too large to preview.' }); }
    return { reply: null, name: name, download: { op: 'download', drive_item_id: first.drive_item_id } };
  }
  if (first.op === 'words' || first.op === 'archive') {
    var link = body['@microsoft.graph.downloadUrl'];
    return reply(link ? { ok: true, url: String(link) } : { ok: false, message: 'Not found.' });
  }
  if (first.op === 'inbox') {
    var files = (Array.isArray(body.value) ? body.value : []).filter(function (x) { return x && x.file; })
      .map(function (x) { return { name: String(x.name || ''), created: String(x.createdDateTime || x.lastModifiedDateTime || '') }; });
    return reply({ ok: true, files: files });
  }
  return reply({ ok: true, name: String(body.name || '') });
}

/** The reply: appFileAfter's, or the PDF's link from FIN-FILES' download ({ file: { url } }). */
function appFileReply(after, download) {
  if (after && after.reply) { return after.reply; }
  var file = download && download.file;
  if (!file || !file.url) { return { ok: false, message: 'The PDF could not be read.' }; }
  return { ok: true, name: String((after && after.name) || file.name || ''), url: String(file.url) };
}

module.exports = {
  appFileFirst, appFileAfter, appFileReply, APP_ARCHIVE_PATH,
  ARCHIVE_AFTER_DAYS, slimArchivedRow, isArchivedRow, archivePlan, isArchivePath,
  SHAREPOINT_PLACE_KEYS, sharepointPlaces,
  ED25519, base64Bytes, utf8Bytes, SIGNED_REQUEST_WINDOW_MS, FIN_API_CONTRACT, signedRequestMessage, verifySignedRequest,
  rereadRequest, rereadDecide, RECHECK_SETTLES, REREAD_SETTLES,
  REREAD_OPEN_STATES, replaceFromReread, rereadReplacePlan,
  RULE_SOFTENABLE, cleanRules, settingsRules, limitsWithRules, applyWarnOnly, rulesChanges,
  sha256Hex, policyFingerprint, cleanPolicy, policyChanges, readPolicyVersions, planPolicySave, policyView, POLICY_MAX_CHARS,
  HELIX_ROLES, withHelixRoles, ROLE_RANK, PAYMENT_FIELDS, BANK_HOLDS, AMOUNT_HOLDS, OVERRIDE_REASON_MIN, readApprovalPolicy, roleOf,
  touchedPayment, standingApprovals, approvalsNeeded, bankVerifiedBy, decisionGate, ON_FILE_HOLDS, gateFindings,
  npiCheckDigit, npiValid, UNMARKED, tokenise, normaliseWord, ocrConfidence, DEFAULT_FLOOR,
  readFloor, npiBearing, detectMultipleDocuments, MONEY_TOLERANCE, classifyVariance,
  SIGN_AGNOSTIC_TOTALS, totalsDiffer, pageGroups, parseMoney, CURRENCY_SYMBOLS, DOLLAR_COUNTRIES,
  currencyCode, round2, invoiceLineBalances, invoiceTotalsFindings, taxRateFinding, MONTHS,
  isoDate, parseInvoiceDate, termsDays, dueDateFinding, ukVatValid, ibanValid, sortCodeValid,
  abaRoutingValid, companyKey, vendorIsCustomer, COMPANY_SUFFIX, billedToOtherCompany, invoiceKey,
  INVOICE_REQUIRED, NOT_PAYABLE_KINDS, NOT_A_BILL_KINDS, validateInvoice, tokeniseRaw,
  CURRENCY_PRINTED, currencyConfidence, dateConfidence, BANK_FIELDS, exactRunConfidence,
  invoiceFieldConfidence, invoiceBankRef, INVOICE_FIELDS, ADDRESS_ROLES, ADDRESS_PARTS,
  flattenAddresses, INVOICE_LINES_STORED, DEFAULT_AUTO_APPROVE_LIMITS, isUnitedStates,
  readApprovalLimits, DEFAULT_OWN_COMPANY_NAMES, readListSetting, readNumberSetting,
  remitToIsBillTo, billToName, looksLikeDocumentNumber, shapeInvoiceRecord, AMOUNT_FIELDS,
  needsAmountsRetry, amountsGapHint, amountFigures, mergeAmountsRetry, PAYMENT_KINDS,
  TRUSTED_STATES, bankTrusted, summaryKey, summaryPaidKeys, keyNumber, keyVendor, nearDuplicate,
  priorFindings, applyPriorFindings, recheckAfterWrite, backfillPriorFindings,
  backfillApprovalLimits, LOOKALIKE, foldLookalikes, TEXT_LAYER_MIN_AGREEMENT,
  TEXT_LAYER_CONFIDENCE, correctFromTextLayer, TEXT_LAYER_MAX_CHARS, textLayerFor, withTextLayer,
  humanCorrections, humanBoxes, boxPlace, humanConfirmations, LINES_REVIEW_FIELD,
  humanLineCorrection, lineCorrectionShape, correctionShape, VENDOR_MEMORY_MAX_CHARS,
  promptSafeName, vendorMemory, INVOICE_CHECK_IDS, totalsCheckable, invoiceChecksRun, invoiceRegressionCase, reviseAfterReview, netsuiteQueries, netsuiteSnapshot, applyNetsuiteFindings, rereadNetsuite, netsuiteBillPlan, netsuiteBillOutcome, netsuiteBillExternalId, netsuitePaymentUpdates, NETSUITE_PAYMENT_SQL, retentionPlan, netsuiteIntakeSql, netsuiteIntakeName, netsuiteIntakePlan, netsuiteIntakeRow, MAIL_INTAKE_FIELDS, MAIL_INTAKE_DEFAULTS, MAIL_KINDS, mailIntakeColumns, mailIsPdf, mailScreen, mailKey, mailIntakePlan, mailClassifyBrief, mailClassifyResult, mailIntakeName, mailFilesToTake, mailIntakeRow, mailOutcome, mailIntakeList, mailFolderIn, mailGraphPrefix, mailFolderLookup, mailWatchedFolder, mailFolderIds, graphBody, mailFromGraph, mailAttachmentFromGraph, mailMessageUrls, NETSUITE_RESTLET_VERSION, netsuiteFileContent, netsuiteAttachPlan, netsuiteAttachEvent, NETSUITE_INTAKE_COLUMNS, NETSUITE_INTAKE_DEFAULTS, invoiceRowFor, REJECT_REASONS, REJECT_MIN_NOTE, rejectReason, rejectionRecord, mayResolveRejection, rejectionFacts, rejectionBrief, rejectionDraftCheck, REJECT_TASKS, NETSUITE_HOLDS, NETSUITE_MODES, DOCUMENT_KIND_FIELD, DOCUMENT_KINDS, runInvoiceRegression,
  invoiceRegressionSet, checkInvoiceRegressions, evidenceWords, round4, unionBox, locateField,
  pageWords, addressPartAccept, invoiceFieldBoxes, backfillFieldBoxes, rowsNeedingBoxes,
  CELL_MAX_CHARS, fitFieldsToCell, transcriptFromWords, evidenceFromWords, refreshFromReread,
  rowsNeedingReread, LEARN_MIN_TIMES, LEARNED_FIELDS, learnNorm, looseVendorKey, linePattern, compactLine,
  lineFromCompact, listedRow, readOf, rowReadVendor, fieldObservation, lineEdits, learnedFixes, linesReconcile,
  applyLearnedFixes, learnedFixMessage, WORKED_EXAMPLE_MAX_CHARS, wordsOnly, nameWords, workedExampleFor,
  workedExampleText, linesFromExample, evidenceRecord,
  FIELD_SETTINGS_MAX_CHARS, CUSTOM_FIELD_TYPES, CUSTOM_FIELDS_MAX, CUSTOM_PREFIX, FIELD_HIDEABLE, settingText, customFieldKey,
  builtinFieldLabel, cleanFieldSettings, fieldSettingsChanges, readFieldSettings, fieldSettingsAdmin, planFieldSettingsSave,
  builtinFieldList, fieldSettingsView, fieldsPromptBlock, applyFieldSettingsToRecord, hideFields,
  documentsInPdf, applySeveralDocumentsFinding, firstDocumentOnly,
  FILE_STORES, fileStoreName, utf8ToBase64, fileCabinetName, fileCabinetETag, fileCabinetItem, fileStorePlan,
  freeFileName, fileStoreDecide, fileStoreWritten, fileStoreGot
};
