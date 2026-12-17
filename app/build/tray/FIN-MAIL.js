/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-MAIL.
 *
 * Which emails in the AP mailbox are new, what the model says each is, and where it and its PDFs go
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: MAIL_INTAKE_FIELDS, MAIL_INTAKE_DEFAULTS, MAIL_KINDS, MAIL_TAKE_KINDS, mailIntakeColumns, mailIsPdf, MAIL_AUTO_REPLY, mailScreen, GRAPH_BASE, mailGraphPrefix, mailFolderPath, odataQuote, mailFolderLookup, graphList, graphBody, sameName, mailWatchedFolder, mailFolderIds, mailFromGraph, mailBodyText, mailAttachmentFromGraph, mailMessageUrls, mailKey, mailIntakePlan, mailClassifyBrief, mailClassifyResult, mailIntakeName, mailFilesToTake, mailIntakeRow, MAIL_BASE_FOLDER, mailFolderIn, mailOutcome, SHA256_K, sha256Hex
 * =================================================================== */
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
