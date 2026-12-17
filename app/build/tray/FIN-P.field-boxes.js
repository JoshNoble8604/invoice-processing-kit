/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-P.field-boxes.
 *
 * Shape the extraction for the table, with where each field was printed
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: normaliseWord, MONTHS, isoDate, parseInvoiceDate, INVOICE_FIELDS, evidenceRecord, evidenceWords, round4, unionBox, locateField, pageWords, addressPartAccept, invoiceFieldBoxes, CELL_MAX_CHARS, fitFieldsToCell, SHAREPOINT_PLACE_KEYS, sharepointPlaces
 * =================================================================== */
function normaliseWord(w) { return String(w).toLowerCase().replace(/[^a-z0-9]/g, ''); }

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
