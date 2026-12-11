/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-P.vendor-memory.
 *
 * What reviewers corrected, per vendor: notes for the prompt, the fixes to apply, and a worked example to show
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: normaliseWord, parseMoney, round2, MONTHS, isoDate, parseInvoiceDate, companyKey, BANK_FIELDS, INVOICE_FIELDS, ADDRESS_PARTS, DEFAULT_OWN_COMPANY_NAMES, AMOUNT_FIELDS, LOOKALIKE, foldLookalikes, humanCorrections, humanBoxes, boxPlace, humanConfirmations, LINES_REVIEW_FIELD, humanLineCorrection, lineCorrectionShape, correctionShape, VENDOR_MEMORY_MAX_CHARS, promptSafeName, vendorMemory, LEARN_MIN_TIMES, LEARNED_FIELDS, learnNorm, looseVendorKey, linePattern, compactLine, lineFromCompact, listedRow, readOf, rowReadVendor, fieldObservation, lineEdits, learnedFixes, wordsOnly, nameWords, workedExampleFor
 * =================================================================== */
function normaliseWord(w) { return String(w).toLowerCase().replace(/[^a-z0-9]/g, ''); }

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

function round2(n) { return Math.round(n * 100) / 100; }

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

/** Fields that say where the money goes: matched in full or not at all. */
var BANK_FIELDS = { bank_account_number: 1, bank_iban: 1, bank_sort_code: 1, bank_routing_number: 1, bank_swift: 1 };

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

var ADDRESS_PARTS = ['street', 'city', 'region', 'postal_code', 'country'];

/** Our own names, so an invoice that names us as the vendor is caught. Config `own_company_names`. */
var DEFAULT_OWN_COMPANY_NAMES = [];

var AMOUNT_FIELDS = ['line_items', 'subtotal', 'discount', 'tax_rate', 'tax_amount', 'shipping', 'total', 'amount_paid', 'balance_due'];

var LOOKALIKE = { '0': 'o', '1': 'l', 'i': 'l', '|': 'l', '5': 's', '8': 'b', '2': 'z' };

/** A word with the characters a recogniser confuses folded together, for comparison only. */
function foldLookalikes(s) {
  return String(s || '').toLowerCase().split('').map(function (c) { return LOOKALIKE[c] || c; }).join('');
}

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
