/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-P.prior-findings.
 *
 * Check an extracted invoice against what is already on file — duplicates, paid, bank change
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: MONEY_TOLERANCE, parseMoney, round2, companyKey, invoiceKey, INVOICE_FIELDS, PAYMENT_KINDS, TRUSTED_STATES, bankTrusted, summaryKey, summaryPaidKeys, keyNumber, keyVendor, nearDuplicate, priorFindings, applyPriorFindings, PO_UNBILLABLE, NETSUITE_HOLDS, suiteqlRows, netsuiteSnapshot, DOC_NUMBER_RE, PAGE_OF_RE, documentsInPdf, applySeveralDocumentsFinding, applyNetsuiteFindings, LOOKALIKE, foldLookalikes
 * =================================================================== */
const MONEY_TOLERANCE = 0.02;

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

function invoiceKey(vendor, invoiceNumber) {
  var v = companyKey(vendor);
  // Prefixes stack: Litware prints '#INV100245' on the invoice and '370784' on its receipt.
  // One pass stripped only the '#', so the receipt never matched and a paid bill was queued.
  var n = String(invoiceNumber || '').toUpperCase().trim(), prev;
  do { prev = n; n = n.replace(/^(INVOICE|INV|NO|NUMBER|#)[\s.:#\-]*/, ''); } while (n !== prev && n);
  n = n.replace(/[^A-Z0-9]/g, '').replace(/^0+(?=.)/, '');
  return v && n ? v + '|' + n : null;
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

/** NetSuite PO statuses that cannot be billed against. */
var PO_UNBILLABLE = /closed|fully billed|rejected|cancel|pending supervisor approval/i;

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

var LOOKALIKE = { '0': 'o', '1': 'l', 'i': 'l', '|': 'l', '5': 's', '8': 'b', '2': 'z' };

/** A word with the characters a recogniser confuses folded together, for comparison only. */
function foldLookalikes(s) {
  return String(s || '').toLowerCase().split('').map(function (c) { return LOOKALIKE[c] || c; }).join('');
}
