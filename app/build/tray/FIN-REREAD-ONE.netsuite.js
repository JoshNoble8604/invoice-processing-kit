/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-REREAD-ONE.netsuite.
 *
 * After reading an invoice again, check its vendor and PO against NetSuite again
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: DEFAULT_FLOOR, readFloor, MONEY_TOLERANCE, classifyVariance, SIGN_AGNOSTIC_TOTALS, totalsDiffer, parseMoney, CURRENCY_SYMBOLS, DOLLAR_COUNTRIES, currencyCode, round2, invoiceLineBalances, invoiceTotalsFindings, taxRateFinding, MONTHS, isoDate, parseInvoiceDate, termsDays, dueDateFinding, ukVatValid, ibanValid, sortCodeValid, abaRoutingValid, companyKey, vendorIsCustomer, COMPANY_SUFFIX, billedToOtherCompany, invoiceKey, INVOICE_REQUIRED, NOT_PAYABLE_KINDS, NOT_A_BILL_KINDS, totalsCheckable, invoiceChecksRun, validateInvoice, INVOICE_FIELDS, isUnitedStates, PAYMENT_KINDS, PO_UNBILLABLE, NETSUITE_MODES, NETSUITE_HOLDS, suiteqlRows, netsuiteSnapshot, applyNetsuiteFindings, rereadNetsuite, RULE_SOFTENABLE, RULE_CHECK_OF, applyWarnOnly
 * =================================================================== */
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

function isUnitedStates(country) {
  return /^(US|USA|UNITED STATES( OF AMERICA)?)$/i.test(String(country || '').trim());
}

var PAYMENT_KINDS = { receipt: true, payment_confirmation: true };

/** NetSuite PO statuses that cannot be billed against. */
var PO_UNBILLABLE = /closed|fully billed|rejected|cancel|pending supervisor approval/i;

/** The findings that hold an invoice, beside the ones against what is on file. */
var NETSUITE_MODES = ['hold', 'warn', 'off'];

var NETSUITE_HOLDS = { NETSUITE_UNAVAILABLE: 1, VENDOR_NOT_IN_NETSUITE: 1, VENDOR_INACTIVE_IN_NETSUITE: 1,
  PO_NOT_FOUND: 1, PO_VENDOR_MISMATCH: 1, PO_NOT_OPEN: 1, PO_CURRENCY_MISMATCH: 1, PO_AMOUNT_EXCEEDED: 1 };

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
