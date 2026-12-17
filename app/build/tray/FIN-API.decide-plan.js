/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-API.decide-plan.
 *
 * Plan the write-back of a reviewer's decision, with the summary its corrections give
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: normaliseWord, DEFAULT_FLOOR, readFloor, MONEY_TOLERANCE, classifyVariance, SIGN_AGNOSTIC_TOTALS, totalsDiffer, parseMoney, CURRENCY_SYMBOLS, DOLLAR_COUNTRIES, currencyCode, round2, invoiceLineBalances, invoiceTotalsFindings, taxRateFinding, MONTHS, isoDate, parseInvoiceDate, termsDays, dueDateFinding, ukVatValid, ibanValid, sortCodeValid, abaRoutingValid, companyKey, vendorIsCustomer, COMPANY_SUFFIX, billedToOtherCompany, invoiceKey, INVOICE_REQUIRED, NOT_PAYABLE_KINDS, NOT_A_BILL_KINDS, totalsCheckable, invoiceChecksRun, validateInvoice, invoiceBankRef, INVOICE_FIELDS, DEFAULT_AUTO_APPROVE_LIMITS, isUnitedStates, readApprovalLimits, readNumberSetting, PAYMENT_KINDS, LINES_REVIEW_FIELD, DOCUMENT_KIND_FIELD, DOCUMENT_KINDS, reviseAfterReview, evidenceWords, round4, unionBox, locateField, addressPartAccept, invoiceFieldBoxes, CELL_MAX_CHARS, fitFieldsToCell, REREAD_OPEN_STATES, REREAD_SETTLES, rereadTouched, replaceFromReread, rereadReplacePlan, ROLE_RANK, PAYMENT_FIELDS, BANK_HOLDS, AMOUNT_HOLDS, OVERRIDE_REASON_MIN, readApprovalPolicy, RECHECK_SETTLES, gateFindings, roleOf, touchedPayment, standingApprovals, approvalsNeeded, bankVerifiedBy, decisionGate, REJECT_MIN_NOTE, REJECT_REASONS, rejectReason, rejectionRecord, mayResolveRejection, CUSTOM_PREFIX, RULE_SOFTENABLE, RULE_CHECK_OF, limitsWithRules, applyWarnOnly, SHAREPOINT_PLACE_KEYS, sharepointPlaces
 * =================================================================== */
function normaliseWord(w) { return String(w).toLowerCase().replace(/[^a-z0-9]/g, ''); }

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

var PAYMENT_KINDS = { receipt: true, payment_confirmation: true };

/** Where FIN-API records that a person corrected the line items: { by, v, was }, each { count, sum }. */
var LINES_REVIEW_FIELD = 'Inv_Line_Items_Review';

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

/** The stored name of a custom field: Custom_<key>. */
var CUSTOM_PREFIX = 'Custom_';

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
