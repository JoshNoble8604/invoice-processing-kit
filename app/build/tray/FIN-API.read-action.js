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
 * Included: DEFAULT_FLOOR, readFloor, parseMoney, INVOICE_REQUIRED, INVOICE_FIELDS, ADDRESS_PARTS, DEFAULT_AUTO_APPROVE_LIMITS, readApprovalLimits, readNumberSetting, NETSUITE_MODES, rereadRequest, SHA256_K, sha256Hex, REJECT_REASONS, rejectReason, POLICY_ID_RE, POLICY_MAX_CHARS, policyFingerprint, cleanPolicy, policyChanges, readPolicyVersions, HELIX_ROLES, withHelixRoles, planPolicySave, policyView, FIELD_SETTINGS_MAX_CHARS, CUSTOM_FIELD_TYPES, CUSTOM_FIELDS_MAX, FIELD_LABEL_MAX, FIELD_GUIDE_MAX, CUSTOM_KEY_RE, FIELD_HIDEABLE, settingText, customFieldKey, builtinFieldLabel, RULE_SOFTENABLE, RULES_MAX_CURRENCIES, OWN_NAMES_MAX, cleanRules, settingsRules, limitsWithRules, rulesChanges, cleanFieldSettings, fieldSettingsChanges, readFieldSettings, fieldSettingsAdmin, planFieldSettingsSave, builtinFieldList, fieldSettingsView, ED25519, base64Bytes, utf8Bytes, SIGNED_REQUEST_WINDOW_MS, FIN_API_CONTRACT, signedRequestMessage, verifySignedRequest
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
