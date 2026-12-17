/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-P.recheck.
 *
 * After writing, hold this invoice if a copy was written first
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: MONEY_TOLERANCE, round2, companyKey, invoiceKey, PAYMENT_KINDS, TRUSTED_STATES, bankTrusted, summaryKey, summaryPaidKeys, keyNumber, keyVendor, nearDuplicate, priorFindings, applyPriorFindings, recheckAfterWrite, LOOKALIKE, foldLookalikes, SHAREPOINT_PLACE_KEYS, sharepointPlaces
 * =================================================================== */
const MONEY_TOLERANCE = 0.02;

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

var LOOKALIKE = { '0': 'o', '1': 'l', 'i': 'l', '|': 'l', '5': 's', '8': 'b', '2': 'z' };

/** A word with the characters a recogniser confuses folded together, for comparison only. */
function foldLookalikes(s) {
  return String(s || '').toLowerCase().split('').map(function (c) { return LOOKALIKE[c] || c; }).join('');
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
