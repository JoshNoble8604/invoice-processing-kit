/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-API.read-action.
 *
 * Read which versions of the approval policy and the field settings are in force, and plan new ones an admin saves
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: DEFAULT_FLOOR, readFloor, parseMoney, INVOICE_REQUIRED, INVOICE_FIELDS, ADDRESS_PARTS, DEFAULT_AUTO_APPROVE_LIMITS, readApprovalLimits, readNumberSetting, NETSUITE_MODES, rereadRequest, SHA256_K, sha256Hex, REJECT_REASONS, rejectReason, POLICY_ID_RE, POLICY_MAX_CHARS, policyFingerprint, cleanPolicy, policyChanges, readPolicyVersions, planPolicySave, policyView, FIELD_SETTINGS_MAX_CHARS, CUSTOM_FIELD_TYPES, CUSTOM_FIELDS_MAX, FIELD_LABEL_MAX, FIELD_GUIDE_MAX, CUSTOM_KEY_RE, FIELD_HIDEABLE, settingText, customFieldKey, builtinFieldLabel, RULE_SOFTENABLE, RULES_MAX_CURRENCIES, OWN_NAMES_MAX, cleanRules, settingsRules, limitsWithRules, rulesChanges, cleanFieldSettings, fieldSettingsChanges, readFieldSettings, fieldSettingsAdmin, planFieldSettingsSave, builtinFieldList, fieldSettingsView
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

/**
 * Per-currency limits, each roughly the USD one, so currencies the AP set already sees keep
 * auto-approving. Overridden by `auto_approve_limit_<ISO>` config rows (`auto_approve_limit`
 * alone is the USD one). A currency not listed here or in config has no limit of its own.
 */
var DEFAULT_AUTO_APPROVE_LIMITS = { USD: 10000, GBP: 7500, EUR: 8500, CAD: 13500, AUD: 15000, JPY: 1500000 };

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

/** The findings that hold an invoice, beside the ones against what is on file. */
var NETSUITE_MODES = ['hold', 'warn', 'off'];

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
  { code: 'other', label: 'Something else', about: 'Say what in the note.', next: 'Read the note and decide.', owner_role: 'approver', agent: null, extraction: false }
];

function rejectReason(code) {
  for (var i = 0; i < REJECT_REASONS.length; i++) { if (REJECT_REASONS[i].code === code) { return REJECT_REASONS[i]; } }
  return null;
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
  var c = cleanPolicy(a.proposed);
  if (c.error) { return no('BAD_POLICY', c.error); }
  var p = c.policy;
  if (!p.admins.length) { return no('NO_ADMIN', 'Keep at least one admin.'); }
  if (!glass && p.admins.indexOf(user) === -1) { return no('OWN_ADMIN', 'You cannot take away your own admin role. Ask another admin.'); }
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
    ok: state.ok, source: state.source, version: state.version, problem: state.problem || '', policy: p,
    saved_by: state.saved_by || '', saved_at: state.saved_at || '', history: state.history || [],
    settings_admins: state.settings_admins || [], limits: limits || {},
    you: { id: u, role: role, settings_admin: glass, can_edit: glass || (state.ok && role === 'admin'),
      rules_editor: rulesEditor && (glass || state.ok) }
  };
}

/** A settings document must fit one data-table cell, like a policy. */
var FIELD_SETTINGS_MAX_CHARS = 3500;

var CUSTOM_FIELD_TYPES = ['text', 'number', 'date'];

var CUSTOM_FIELDS_MAX = 12;

var FIELD_LABEL_MAX = 40;

var FIELD_GUIDE_MAX = 200;

var CUSTOM_KEY_RE = /^[a-z][a-z0-9_]{1,39}$/;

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
