/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-NSIN.
 *
 * Which NetSuite ticket PDFs to take into New Invoices, and the intake row for each
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: suiteqlRows, NETSUITE_INTAKE_COLUMNS, NETSUITE_INTAKE_DEFAULTS, netsuiteIntakeSql, netsuiteIntakeName, netsuiteIntakePlan, NETSUITE_RESTLET_VERSION, netsuiteFileContent, netsuiteIntakeRow
 * =================================================================== */
/** Rows as SuiteQL returns them (an array, or { items }). */
function suiteqlRows(v) {
  if (Array.isArray(v)) { return v; }
  if (v && Array.isArray(v.items)) { return v.items; }
  return [];
}

/* ----- NetSuite intake (FIN-NSIN, added 2026-12-10) -----
 * Invoices that arrive on a NetSuite ticket: email capture makes a support case and files the
 * PDF in the File Cabinet (by default "Attachments Received", folder -10). FIN-NSIN asks NetSuite
 * for PDFs in the watched folders, takes each one it has not taken before into New Invoices, and
 * from there the ordinary pipeline reads it. The case it came on is carried as case_ref.
 * netsuite_intake columns: file_id, file_name, case_ref, message_id, drive_item_id, outcome, at, detail. */
var NETSUITE_INTAKE_COLUMNS = { file_id: 'ONL6LE-6EW84W', file_name: 'NDYPNR-RJPJ4L', case_ref: 'KR5KBQ-BXNKAY', message_id: 'KRWE88-A5ORAN',
  drive_item_id: 'P3OZ2K-WJJXNB', outcome: 'KAJLA2-X6ZWNV', at: 'KAGYJN-5KE5X6', detail: 'KOZ4VK-NV88B2' };

var NETSUITE_INTAKE_DEFAULTS = { folders: ['-10'], limit: 10, max_bytes: 20 * 1024 * 1024 };

/** The SuiteQL for PDFs in the watched folders, with the email (and its case) each came on when NetSuite knows it. */
function netsuiteIntakeSql(folders) {
  var ids = (Array.isArray(folders) && folders.length ? folders : NETSUITE_INTAKE_DEFAULTS.folders)
    .map(function (f) { return String(f).trim(); }).filter(function (f) { return /^-?\d{1,9}$/.test(f); });
  if (!ids.length) { ids = NETSUITE_INTAKE_DEFAULTS.folders.slice(); }
  return 'SELECT f.id AS file_id, f.name AS file_name, f.filesize AS file_size, f.folder AS folder, f.createddate AS created, '
    + 'MAX(mf.message) AS message_id, MAX(m.activity) AS activity_id, MAX(BUILTIN.DF(m.activity)) AS case_ref '
    + 'FROM file f LEFT JOIN messagefile mf ON mf.file = f.id LEFT JOIN message m ON m.id = mf.message '
    + "WHERE f.filetype = 'PDF' AND f.folder IN (" + ids.join(', ') + ') '
    + 'GROUP BY f.id, f.name, f.filesize, f.folder, f.createddate ORDER BY f.id';
}

/** The SharePoint name for a NetSuite file: "NS <id> - <name>.pdf", no reserved characters, at most 120 long. */
function netsuiteIntakeName(fileId, name) {
  var base = String(name || '').split(/[\\/]/).pop().replace(/["*:<>?|#%\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  var stem = base.replace(/\.pdf$/i, '').replace(/^\.+/, '').trim() || 'invoice';
  var head = 'NS ' + String(fileId) + ' - ';
  return head + stem.slice(0, 120 - head.length - 4).trim() + '.pdf';
}

/**
 * Which NetSuite files to take this run. rows: the SuiteQL items; taken: netsuite_intake list_rows
 * pages (elements). A file already in netsuite_intake, whatever its outcome, is never taken again,
 * so a file that failed is retried only when its row is removed. Oldest first, at most limit.
 * Returns { take: [{file_id, file_name, name, case_ref, message_id, file_size}], skipped: [{file_id, file_name, reason}], waiting }.
 */
function netsuiteIntakePlan(rows, taken, opts) {
  var o = opts || {};
  var cap = typeof o.limit === 'number' && o.limit > 0 ? o.limit : NETSUITE_INTAKE_DEFAULTS.limit;
  var max = typeof o.max_bytes === 'number' && o.max_bytes > 0 ? o.max_bytes : NETSUITE_INTAKE_DEFAULTS.max_bytes;
  var seen = {};
  (taken || []).forEach(function (page) {
    var list = Array.isArray(page) ? page : (page && typeof page === 'object' ? Object.keys(page).map(function (k) { return page[k]; }) : []);
    list.forEach(function (r) { var id = r && r.properties && r.properties[NETSUITE_INTAKE_COLUMNS.file_id]; if (id) { seen[String(id)] = true; } });
  });
  var fresh = [], skipped = [];
  (Array.isArray(rows) ? rows : []).forEach(function (r) {
    var id = r && r.file_id !== undefined && r.file_id !== null ? String(r.file_id) : '';
    if (!/^\d+$/.test(id) || seen[id]) { return; }
    seen[id] = true;
    var size = Number(r.file_size);
    if (size > max) { skipped.push({ file_id: id, file_name: String(r.file_name || ''), reason: 'Over ' + Math.round(max / 1048576) + ' MB' }); return; }
    fresh.push({ file_id: id, file_name: String(r.file_name || '').slice(0, 200), name: netsuiteIntakeName(id, r.file_name),
      case_ref: String(r.case_ref || '').slice(0, 200), message_id: r.message_id ? String(r.message_id) : '', file_size: isNaN(size) ? 0 : size });
  });
  fresh.sort(function (a, b) { return Number(a.file_id) - Number(b.file_id); });
  return { take: fresh.slice(0, cap), skipped: skipped, waiting: Math.max(0, fresh.length - cap) };
}

/**
 * The NetSuite RESTlet this build speaks to (netsuite/invoice-restlet). Its replies carry their
 * version; a different MAJOR version is refused, so a changed RESTlet cannot be half-understood.
 */
var NETSUITE_RESTLET_VERSION = '1.0.0';

/**
 * FIN-NSIN: the file's content, from whichever way it was fetched. reply: the RESTlet's get_file
 * reply (when netsuite_restlet_url is set); record: the SOAP file record (the fallback). Only a
 * PDF counts ("%PDF-" is "JVBERi0" in base64); anything else is refused with why.
 * Returns { ok, content, via, why }.
 */
function netsuiteFileContent(reply, record) {
  var r = reply && typeof reply === 'string' ? (function () { try { return JSON.parse(reply); } catch (e) { return { ok: false, error: 'The RESTlet did not reply with JSON' }; } })() : reply;
  var via = r ? 'restlet' : 'soap', c = '';
  if (r) {
    if (r.ok !== true) { return { ok: false, content: '', via: via, why: 'The RESTlet refused: ' + String(r.error || 'no reason given').slice(0, 300) }; }
    var want = NETSUITE_RESTLET_VERSION.split('.')[0], have = String(r.version || '').split('.')[0];
    if (have !== want) { return { ok: false, content: '', via: via, why: 'The RESTlet is version ' + (r.version || 'unknown') + '; this build needs ' + want + '.x. Deploy netsuite/invoice-restlet from this release.' }; }
    c = typeof r.content_base64 === 'string' ? r.content_base64 : '';
  } else if (record && typeof record === 'object') {
    c = typeof record.content === 'string' ? record.content : '';
  }
  c = c.replace(/\s+/g, '');
  if (!c) { return { ok: false, content: '', via: via, why: 'NetSuite gave no file content' }; }
  if (c.indexOf('JVBERi0') !== 0) { return { ok: false, content: '', via: via, why: 'NetSuite gave a file that is not a PDF' }; }
  return { ok: true, content: c, via: via, why: '' };
}

/** The netsuite_intake row for one file's outcome (taken / failed / skipped), as data-tables create_row properties. */
function netsuiteIntakeRow(item, outcome, driveItemId, detail, now) {
  var c = NETSUITE_INTAKE_COLUMNS, it = item || {};
  var v = { file_id: it.file_id, file_name: it.file_name, case_ref: it.case_ref, message_id: it.message_id,
    drive_item_id: driveItemId || '', outcome: outcome, at: now || new Date().toISOString(), detail: String(detail || '').slice(0, 1000) };
  return Object.keys(c).map(function (k) { return { key: c[k], value: String(v[k] === undefined || v[k] === null ? '' : v[k]) }; });
}
