/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-API.files.
 *
 * The review app's files through FIN-FILES (SharePoint or the NetSuite File Cabinet)
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: APP_FILE_OPS, APP_ARCHIVE_PATH, APP_MAX_PDF_BYTES, appFileFolders, appFileFirst, appFileAfter, appFileReply
 * =================================================================== */
/* ===================================================================
 * The review app's files (FIN-API action "files", 2026-12-18)
 *
 * With file_store "netsuite" the app has no SharePoint auth: it asks FIN-API, which asks
 * FIN-FILES. Each op is built here from the configured folder ids, so the app can name an
 * invoice, an archive file or a new upload, never any other place in the store.
 *   pdf     (drive_item_id)  the invoice PDF, only from New Invoices, WIP, Processed or Exceptions
 *   words   (drive_item_id)  Evidence/<id>.json, the page words FIN-P kept
 *   archive (path)           Invoice Archive/<year>/<file>-row<n>.json (FIN-RETAIN)
 *   inbox   ()               the files waiting in New Invoices
 *   upload  (name, url)      put the PDF at url (a short-lived https link) into New Invoices
 * First step: appFileFirst gives FIN-FILES' request. Then appFileAfter reads its answer and
 * either replies or, for pdf, asks for the download. appFileReply builds the reply.
 * =================================================================== */
var APP_FILE_OPS = ['pdf', 'words', 'archive', 'inbox', 'upload'];

var APP_ARCHIVE_PATH = /^Invoice Archive\/(\d{4}|undated)\/[A-Za-z0-9_-]{1,80}-row\d{1,12}\.json$/;

var APP_MAX_PDF_BYTES = 15 * 1024 * 1024;

function appFileFolders(cfg) {
  var c = cfg || {};
  var pick = function (k) { return c[k] === undefined || c[k] === null ? '' : String(c[k]).trim(); };
  return { drive: pick('drive'), inbox: pick('inbox'), wip: pick('wip'), processed: pick('processed'),
    exceptions: pick('exceptions'), evidence: pick('evidence'), archive: pick('archive') };
}

function appFileFirst(input, cfg) {
  var b = input || {};
  var f = appFileFolders(cfg);
  var op = String(b.op || '').trim();
  var no = function (m) { return { ok: false, op: op, message: m }; };
  if (APP_FILE_OPS.indexOf(op) === -1) { return no('Unknown file request "' + op.slice(0, 20) + '".'); }
  if (!f.drive) { return no('The file store is not configured (sharepoint_drive_id).'); }
  var root = '/drives/' + f.drive + '/items/';
  var id = b.drive_item_id === undefined || b.drive_item_id === null ? '' : String(b.drive_item_id).trim();
  var goodId = /^[A-Za-z0-9!_-]{1,120}$/.test(id);
  if (op === 'pdf') {
    if (!goodId) { return no('drive_item_id is not an invoice file id.'); }
    return { ok: true, op: op, drive_item_id: id, req: { method: 'GET', endpoint: root + encodeURIComponent(id) } };
  }
  if (op === 'words') {
    if (!goodId) { return no('drive_item_id is not an invoice file id.'); }
    if (!f.evidence) { return no('The evidence folder is not configured.'); }
    return { ok: true, op: op, req: { method: 'GET',
      endpoint: root + f.evidence + ':/' + encodeURIComponent(id + '.json') + '?select=id,size,@microsoft.graph.downloadUrl' } };
  }
  if (op === 'archive') {
    var path = String(b.path || '');
    if (!APP_ARCHIVE_PATH.test(path)) { return no('Not an archive file.'); }
    if (!f.archive) { return no('The archive folder is not configured.'); }
    var rest = path.replace(/^Invoice Archive\//, '').split('/').map(encodeURIComponent).join('/');
    return { ok: true, op: op, req: { method: 'GET', endpoint: root + f.archive + ':/' + rest + '?select=id,size,@microsoft.graph.downloadUrl' } };
  }
  if (!f.inbox) { return no('The inbox folder is not configured.'); }
  if (op === 'inbox') {
    return { ok: true, op: op, req: { method: 'GET', endpoint: root + f.inbox + '/children?$select=name,createdDateTime,lastModifiedDateTime,file&$top=200' } };
  }
  var name = String(b.name || '').trim();
  var url = String(b.url || '').trim();
  if (!/^[^\/\\:*?"<>|#%]{1,200}\.pdf$/i.test(name) || /^\.|\.\./.test(name)) { return no('The file name is not usable.'); }
  if (!/^https:\/\/[^\s]+$/.test(url) || url.length > 4000) { return no('The upload link must be an https URL.'); }
  return { ok: true, op: op, req: { method: 'PUT', endpoint: root + f.inbox + ':/' + encodeURIComponent(name) + ':/content',
    content_type: 'application/pdf', conflict: 'rename',
    // Tray's file object needs every field; expires is the link's end, in Unix seconds.
    binary: { name: name, url: url, mime_type: 'application/pdf',
      expires: Number(b.expires) > 0 ? Math.floor(Number(b.expires)) : Math.floor(Date.now() / 1000) + 600 } } };
}

/** FIN-FILES' answer ({ response: { status_code, body } }, or null when the call failed). */
function appFileAfter(first, answer, cfg) {
  var f = appFileFolders(cfg);
  var reply = function (r) { return { reply: r, download: null }; };
  if (!first || !first.ok) { return reply({ ok: false, message: (first && first.message) || 'Bad file request.' }); }
  var res = answer && answer.response ? answer.response : null;
  var status = res ? Number(res.status_code) : 0;
  var body = res && res.body && typeof res.body === 'object' ? res.body : {};
  if (!res || status < 200 || status > 299) {
    return reply({ ok: false, message: first.op === 'upload' ? 'The file store would not take the file.' : 'Not found.' });
  }
  if (first.op === 'pdf') {
    var parent = String((body.parentReference && body.parentReference.id) || '');
    var allowed = [f.inbox, f.wip, f.processed, f.exceptions].filter(Boolean);
    if (allowed.indexOf(parent) === -1) { return reply({ ok: false, message: 'That file is not in the invoice folders.' }); }
    var name = String(body.name || '');
    if (Number(body.size || 0) > APP_MAX_PDF_BYTES) { return reply({ ok: false, name: name, message: 'File is too large to preview.' }); }
    return { reply: null, name: name, download: { op: 'download', drive_item_id: first.drive_item_id } };
  }
  if (first.op === 'words' || first.op === 'archive') {
    var link = body['@microsoft.graph.downloadUrl'];
    return reply(link ? { ok: true, url: String(link) } : { ok: false, message: 'Not found.' });
  }
  if (first.op === 'inbox') {
    var files = (Array.isArray(body.value) ? body.value : []).filter(function (x) { return x && x.file; })
      .map(function (x) { return { name: String(x.name || ''), created: String(x.createdDateTime || x.lastModifiedDateTime || '') }; });
    return reply({ ok: true, files: files });
  }
  return reply({ ok: true, name: String(body.name || '') });
}

/** The reply: appFileAfter's, or the PDF's link from FIN-FILES' download ({ file: { url } }). */
function appFileReply(after, download) {
  if (after && after.reply) { return after.reply; }
  var file = download && download.file;
  if (!file || !file.url) { return { ok: false, message: 'The PDF could not be read.' }; }
  return { ok: true, name: String((after && after.name) || file.name || ''), url: String(file.url) };
}
