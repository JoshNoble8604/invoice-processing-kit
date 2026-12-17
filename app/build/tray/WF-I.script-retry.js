/* ===================================================================
 * GENERATED — do not edit here. Paste into WF-I.script-retry.
 *
 * Keep a second, amounts-only read of an invoice when it reconciles
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: UNMARKED, tokenise, normaliseWord, ocrConfidence, DEFAULT_FLOOR, readFloor, MONEY_TOLERANCE, classifyVariance, SIGN_AGNOSTIC_TOTALS, totalsDiffer, parseMoney, CURRENCY_SYMBOLS, DOLLAR_COUNTRIES, currencyCode, round2, invoiceLineBalances, invoiceTotalsFindings, taxRateFinding, MONTHS, isoDate, parseInvoiceDate, termsDays, dueDateFinding, ukVatValid, ibanValid, sortCodeValid, abaRoutingValid, companyKey, vendorIsCustomer, COMPANY_SUFFIX, billedToOtherCompany, invoiceKey, INVOICE_REQUIRED, NOT_PAYABLE_KINDS, NOT_A_BILL_KINDS, totalsCheckable, invoiceChecksRun, validateInvoice, tokeniseRaw, CURRENCY_PRINTED, currencyConfidence, dateConfidence, BANK_FIELDS, exactRunConfidence, invoiceFieldConfidence, invoiceBankRef, INVOICE_FIELDS, ADDRESS_ROLES, ADDRESS_PARTS, flattenAddresses, INVOICE_LINES_STORED, DEFAULT_AUTO_APPROVE_LIMITS, isUnitedStates, readApprovalLimits, DEFAULT_OWN_COMPANY_NAMES, readListSetting, readNumberSetting, remitToIsBillTo, billToName, looksLikeDocumentNumber, shapeInvoiceRecord, AMOUNT_FIELDS, amountFigures, mergeAmountsRetry, PAYMENT_KINDS, NETSUITE_MODES, TEXT_LAYER_CONFIDENCE, withTextLayer, LINES_REVIEW_FIELD, LEARN_MIN_TIMES, LEARNED_FIELDS, learnNorm, looseVendorKey, linePattern, compactLine, lineFromCompact, listedRow, readOf, rowReadVendor, fieldObservation, lineEdits, learnedFixes, linesReconcile, applyLearnedFixes, learnedFixMessage, linesFromExample, SHA256_K, sha256Hex, policyFingerprint, CUSTOM_FIELD_TYPES, CUSTOM_FIELDS_MAX, FIELD_LABEL_MAX, FIELD_GUIDE_MAX, CUSTOM_KEY_RE, CUSTOM_PREFIX, FIELD_HIDEABLE, settingText, customFieldKey, builtinFieldLabel, RULE_SOFTENABLE, RULE_CHECK_OF, RULES_MAX_CURRENCIES, OWN_NAMES_MAX, cleanRules, settingsRules, limitsWithRules, applyWarnOnly, rulesChanges, cleanFieldSettings, fieldSettingsChanges, readFieldSettings, applyFieldSettingsToRecord, hideFields
 * =================================================================== */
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

var AMOUNT_FIELDS = ['line_items', 'subtotal', 'discount', 'tax_rate', 'tax_amount', 'shipping', 'total', 'amount_paid', 'balance_due'];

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

var PAYMENT_KINDS = { receipt: true, payment_confirmation: true };

/** The findings that hold an invoice, beside the ones against what is on file. */
var NETSUITE_MODES = ['hold', 'warn', 'off'];

var TEXT_LAYER_CONFIDENCE = 0.99;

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

/** Where FIN-API records that a person corrected the line items: { by, v, was }, each { count, sum }. */
var LINES_REVIEW_FIELD = 'Inv_Line_Items_Review';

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

/** The fingerprint of a policy version, over the one before it and everything saved in it. */
function policyFingerprint(prevFp, row) {
  return sha256Hex([String(prevFp || ''), String(row.version), String(row.policy_json || ''),
    String(row.saved_by || ''), String(row.saved_at || ''), String(row.note || '')].join('\n'));
}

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
