/* ===================================================================
 * GENERATED — do not edit here. Paste into FIN-FILES.
 *
 * The file store: a Graph request made in SharePoint, or the same done in the NetSuite File Cabinet
 *
 * Source: lib/validation.js, where these have tests. Regenerate with
 *   node tools/gen-tray-prelude.mjs
 *
 * Editing this block inside the Tray step is how the two copies drift, which has
 * already happened twice in this build and both times was found by accident. Change
 * the rule in lib/validation.js, run the tests, regenerate, paste.
 *
 * Included: suiteqlText, FILE_STORES, GRAPH_ROOT, fileStoreName, utf8ToBase64, fileCabinetName, suiteqlQuoted, nsId, FILE_COLUMNS, fileCabinetETag, fileCabinetItem, fileStorePlan, freeFileName, fileStoreFail, fileStoreDecide, fileStoreWritten, fileStoreGot
 * =================================================================== */
/** The SuiteQL text for a value: single quotes doubled, at most 100 characters. */
function suiteqlText(v) {
  return String(v === null || v === undefined ? '' : v).slice(0, 100).replace(/'/g, "''");
}

/* ---- File store: SharePoint or the NetSuite File Cabinet (FIN-FILES, 2026-12-18) -------------
 *
 * Every workflow that touched SharePoint now calls FIN-FILES with the Graph request it used to
 * make itself. With file_store "sharepoint" (the default) FIN-FILES makes that request unchanged.
 * With file_store "netsuite" it does the same thing in the NetSuite File Cabinet (SuiteQL to
 * look, SOAP to add, change and read files) and answers in Graph's shape, so the callers' logic,
 * written against Graph, is the same for both. Folder ids in the Configuration data are then
 * File Cabinet folder ids, and an invoice's drive_item_id is its file's internal id.
 *
 * What NetSuite cannot do the same way:
 *  - a claim is a check-then-move, not Graph's atomic If-Match move: the eTag (file id and its
 *    last-modified time) is compared just before the move. FIN-0 runs one at a time, so two
 *    claims of one file need two FIN-0 runs at once; FIN-P's ledger row still records both.
 *  - File Cabinet folders here are flat: a path with folders in it ("2026/x.json") becomes one
 *    name ("2026__x.json"), and finding it by path flattens it the same way.
 *  - there are no change notifications: new files are picked up by the intake workflows calling
 *    FIN-0 and by FIN-SCHED, not FIN-HOOK. FIN-RENEW's subscription renewal is answered as done.
 */
var FILE_STORES = ['sharepoint', 'netsuite'];

var GRAPH_ROOT = 'https://graph.microsoft.com/v1.0';

/** Which store the Configuration data names; anything unknown is refused, never guessed. */
function fileStoreName(v) {
  var s = String(v === undefined || v === null ? '' : v).trim().toLowerCase();
  if (!s) { return 'sharepoint'; }
  if (FILE_STORES.indexOf(s) === -1) { throw new Error('file_store must be sharepoint or netsuite, not "' + s + '".'); }
  return s;
}

/** UTF-8 text to base64, without Buffer or btoa (a Tray script step has neither for sure). */
function utf8ToBase64(text) {
  var str = String(text === undefined || text === null ? '' : text);
  var bytes = [];
  for (var i = 0; i < str.length; i++) {
    var c = str.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
      var d = str.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; }
    }
    if (c < 0x80) { bytes.push(c); }
    else if (c < 0x800) { bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63)); }
    else if (c < 0x10000) { bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); }
    else { bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); }
  }
  var A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  var out = '';
  for (var j = 0; j < bytes.length; j += 3) {
    var n = (bytes[j] << 16) | ((bytes[j + 1] || 0) << 8) | (bytes[j + 2] || 0);
    out += A[(n >> 18) & 63] + A[(n >> 12) & 63] + (j + 1 < bytes.length ? A[(n >> 6) & 63] : '=') + (j + 2 < bytes.length ? A[n & 63] : '=');
  }
  return out;
}

/** A File Cabinet file name for a Graph path under a folder: folders in the path are folded in. */
function fileCabinetName(path) {
  var parts = String(path || '').split('/').map(function (p) { try { return decodeURIComponent(p); } catch (e) { return p; } })
    .map(function (p) { return p.trim(); }).filter(Boolean);
  if (!parts.length || parts.some(function (p) { return p === '.' || p === '..'; })) { throw new Error('Not a file path: "' + path + '".'); }
  var name = parts.join('__');
  if (name.length > 100) { throw new Error('File name too long for the File Cabinet: "' + name.slice(0, 60) + '…".'); }
  return name;
}

var suiteqlQuoted = function (s) { return "'" + suiteqlText(s) + "'"; };

var nsId = function (v, what) {
  var s = String(v === undefined || v === null ? '' : v).trim();
  if (!/^\d{1,12}$/.test(s)) { throw new Error(what + ' must be a NetSuite internal id (digits), not "' + s + '".'); }
  return s;
};

// The account's own time zone, for both: a file's age is now_local - modified, whatever the zone.
var FILE_COLUMNS = "id, name, folder, filesize, filetype, TO_CHAR(lastmodifieddate, 'YYYY-MM-DD\"T\"HH24:MI:SS') AS modified, "
  + "TO_CHAR(CURRENT_DATE, 'YYYY-MM-DD\"T\"HH24:MI:SS') AS now_local";

/** The eTag the NetSuite store gives a file: its id and when it last changed. */
function fileCabinetETag(row) { return '"{' + String(row.id) + '},' + String(row.modified || '') + '"'; }

/** A File Cabinet file in Graph's driveItem shape (what the callers read). */
function fileCabinetItem(row) {
  // SuiteQL gives times in the account's zone, with no zone said: the age, NetSuite's now less the
  // file's time, is zone-free, and is taken back from this clock to give Graph's UTC time.
  var modified = null;
  if (row.modified) {
    var age = row.now_local ? Date.parse(String(row.now_local) + 'Z') - Date.parse(String(row.modified) + 'Z') : 0;
    modified = new Date(Date.now() - (isNaN(age) ? 0 : age)).toISOString().replace(/\.\d{3}Z$/, 'Z');
  }
  return {
    id: String(row.id), name: String(row.name), eTag: fileCabinetETag(row), cTag: fileCabinetETag(row),
    size: Number(row.filesize) || 0, lastModifiedDateTime: modified,
    file: { mimeType: /\.pdf$/i.test(String(row.name)) ? 'application/pdf' : 'application/octet-stream' },
    parentReference: { id: String(row.folder) }
  };
}

/**
 * FIN-FILES script-1: what the request asks for, and how this store does it.
 *
 * req: { op?: 'download', drive_item_id?, method, url (a full Graph URL) or endpoint (a Graph
 * path), if_match?, content_type?, conflict? ('rename'), body?, binary? (true when a file object
 * comes with it) }. store: the Configuration data's file_store.
 *
 * SharePoint: { store, route: 'sp-download' | 'sp-binary' | 'sp-raw', full_url, method, headers,
 * body }. NetSuite: { store, route: 'ns-noop' | 'ns-download' | 'ns-sql', op, sql?, ... }.
 */
function fileStorePlan(req, store) {
  var s = fileStoreName(store);
  var r = req || {};
  var op = String(r.op || '').trim();
  var method = String(r.method || 'GET').toUpperCase();
  var path = String(r.url || r.endpoint || '').trim();
  if (path.indexOf(GRAPH_ROOT) === 0) { path = path.slice(GRAPH_ROOT.length); }
  if (path && path.charAt(0) !== '/') { throw new Error('Not a Graph path: "' + path.slice(0, 80) + '".'); }
  var query = '';
  var q = path.indexOf('?');
  if (q !== -1) { query = path.slice(q + 1); path = path.slice(0, q); }
  if (r.conflict === 'rename' && method === 'PUT') { query += (query ? '&' : '') + '@microsoft.graph.conflictBehavior=rename'; }

  if (s === 'sharepoint') {
    if (op === 'download') {
      if (!r.drive_item_id) { throw new Error('download needs drive_item_id.'); }
      return { store: s, route: 'sp-download', drive_item_id: String(r.drive_item_id) };
    }
    if (!path) { throw new Error('FIN-FILES needs a Graph url or endpoint.'); }
    var headers = [];
    if (r.if_match) { headers.push({ key: 'If-Match', value: String(r.if_match) }); }
    if (r.content_type) { headers.push({ key: 'Content-Type', value: String(r.content_type) }); }
    return {
      store: s, route: r.binary ? 'sp-binary' : 'sp-raw', method: method,
      full_url: GRAPH_ROOT + path + (query ? '?' + query : ''), headers: headers,
      body: r.body === undefined || r.body === null ? (method === 'GET' ? '' : {}) : r.body
    };
  }

  // NetSuite File Cabinet.
  if (op === 'download') {
    return { store: s, route: 'ns-download', op: 'download', file_id: nsId(r.drive_item_id, 'drive_item_id') };
  }
  if (/^\/subscriptions(\/|$)/.test(path)) { return { store: s, route: 'ns-noop', op: 'noop', reply: { status_code: 200, body: {} } }; }
  var m = /^\/drives\/[^/]+\/items\/([^/:]+)(?::\/(.+?)(:\/content)?)?(\/children)?$/.exec(path);
  if (!m) { throw new Error('FIN-FILES (netsuite) cannot do ' + method + ' ' + path.slice(0, 120) + '.'); }
  var item = decodeURIComponent(m[1]), sub = m[2], content = !!m[3], children = !!m[4];
  var wantUrl = /downloadUrl/i.test(query);
  if (children && method === 'GET') {
    return { store: s, route: 'ns-sql', op: 'list', folder: nsId(item, 'folder'),
      sql: 'SELECT ' + FILE_COLUMNS + ' FROM file WHERE folder = ' + nsId(item, 'folder') + ' ORDER BY id' };
  }
  if (sub && content && method === 'PUT') {
    var name = fileCabinetName(sub);
    var folder = nsId(item, 'folder');
    var rename = /conflictBehavior=rename/.test(query);
    var textBody = r.binary ? null : (typeof r.body === 'string' ? r.body : JSON.stringify(r.body === undefined ? '' : r.body));
    return { store: s, route: 'ns-sql', op: 'put', folder: folder, name: name, rename: rename, binary: !!r.binary,
      content_base64: textBody === null ? null : utf8ToBase64(textBody),
      file_type: /\.pdf$/i.test(name) ? '_PDF' : '_PLAINTEXT',
      sql: 'SELECT ' + FILE_COLUMNS + ' FROM file WHERE folder = ' + folder + (rename ? '' : ' AND name = ' + suiteqlQuoted(name)) };
  }
  if (sub && !content && method === 'GET') {
    var fname = fileCabinetName(sub);
    var ffolder = nsId(item, 'folder');
    return { store: s, route: 'ns-sql', op: 'find', folder: ffolder, name: fname, want_url: wantUrl,
      sql: 'SELECT ' + FILE_COLUMNS + ' FROM file WHERE folder = ' + ffolder + ' AND name = ' + suiteqlQuoted(fname) };
  }
  if (!sub && !children && method === 'PATCH') {
    var body = r.body || {};
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    var to = body.parentReference && body.parentReference.id;
    if (!to) { throw new Error('FIN-FILES (netsuite) can only move a file (parentReference.id).'); }
    var id = nsId(item, 'drive_item_id');
    var target = nsId(to, 'parentReference.id');
    return { store: s, route: 'ns-sql', op: 'move', file_id: id, folder: target, if_match: r.if_match ? String(r.if_match) : '',
      sql: 'SELECT ' + FILE_COLUMNS + ' FROM file WHERE id = ' + id + ' OR (folder = ' + target
        + ' AND name IN (SELECT name FROM file WHERE id = ' + id + '))' };
  }
  if (!sub && !children && method === 'GET') {
    var gid = nsId(item, 'drive_item_id');
    return { store: s, route: 'ns-sql', op: 'item', file_id: gid, want_url: wantUrl,
      sql: 'SELECT ' + FILE_COLUMNS + ' FROM file WHERE id = ' + gid };
  }
  throw new Error('FIN-FILES (netsuite) cannot do ' + method + ' ' + path.slice(0, 120) + '.');
}

/** A free name in a folder: "x.pdf", then "x 1.pdf", "x 2.pdf"… as Graph's rename does. */
function freeFileName(name, taken) {
  var have = {};
  (taken || []).forEach(function (t) { have[String(t).toLowerCase()] = true; });
  if (!have[String(name).toLowerCase()]) { return name; }
  var dot = name.lastIndexOf('.');
  var stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
  for (var i = 1; i < 1000; i++) { var c = stem + ' ' + i + ext; if (!have[c.toLowerCase()]) { return c; } }
  throw new Error('No free name for "' + name + '".');
}

/** An error the callers read as an HTTP status (FIN-0's claim reads 412 and 404). */
function fileStoreFail(status, message) {
  return { action: 'fail', status_code: status, message: message + ' {"status_code":' + status + '}' };
}

/**
 * FIN-FILES script-2 (NetSuite): from the plan and the SuiteQL rows, what to do.
 * { action: 'reply', reply } | { action: 'fail', status_code, message } |
 * { action: 'add' | 'update', file_id?, fields, name, folder } | { action: 'get', file_id, item? }
 */
function fileStoreDecide(plan, rows) {
  var p = plan || {};
  var list = (Array.isArray(rows) ? rows : (rows && rows.items) || []).filter(function (x) { return x && x.id !== undefined; });
  if (p.op === 'list') {
    return { action: 'reply', reply: { status_code: 200, body: { value: list.map(fileCabinetItem) } } };
  }
  if (p.op === 'find' || p.op === 'item') {
    var hit = p.op === 'item' ? list.filter(function (x) { return String(x.id) === p.file_id; })[0] : list[0];
    if (!hit) { return fileStoreFail(404, 'Not found: ' + (p.name || p.file_id) + '.'); }
    if (p.want_url) { return { action: 'get', file_id: String(hit.id), item: fileCabinetItem(hit) }; }
    return { action: 'reply', reply: { status_code: 200, body: fileCabinetItem(hit) } };
  }
  if (p.op === 'move') {
    var cur = list.filter(function (x) { return String(x.id) === p.file_id; })[0];
    if (!cur) { return fileStoreFail(404, 'File ' + p.file_id + ' is not in the File Cabinet.'); }
    if (p.if_match && p.if_match !== fileCabinetETag(cur)) { return fileStoreFail(412, 'File ' + p.file_id + ' has changed since it was listed.'); }
    if (String(cur.folder) === p.folder) {
      return { action: 'reply', reply: { status_code: 200, body: fileCabinetItem(cur) } };
    }
    var taken = list.filter(function (x) { return String(x.id) !== p.file_id && String(x.folder) === p.folder; }).map(function (x) { return x.name; });
    var newName = freeFileName(String(cur.name), taken);
    var fields = [{ name: 'folder', attributes: { internalId: p.folder } }];
    if (newName !== String(cur.name)) { fields.push({ name: 'name', value: newName }); }
    return { action: 'update', file_id: p.file_id, fields: fields, name: newName, folder: p.folder, size: Number(cur.filesize) || 0 };
  }
  if (p.op === 'put') {
    var same = list.filter(function (x) { return String(x.name).toLowerCase() === String(p.name).toLowerCase(); })[0];
    var content = p.content_base64;
    if (content === null || content === undefined) { throw new Error('No file content to put.'); }
    if (same && !p.rename) {
      return { action: 'update', file_id: String(same.id), name: String(same.name), folder: p.folder,
        fields: [{ name: 'content', value: content }] };
    }
    var name = p.rename ? freeFileName(p.name, list.map(function (x) { return x.name; })) : p.name;
    return { action: 'add', name: name, folder: p.folder, fields: [
      { name: 'name', value: name }, { name: 'folder', attributes: { internalId: p.folder } },
      { name: 'fileType', value: p.file_type || '_PLAINTEXT' }, { name: 'content', value: content }] };
  }
  throw new Error('FIN-FILES has nothing to decide for "' + p.op + '".');
}

/**
 * FIN-FILES script-3 (NetSuite): the reply after a SOAP add or update, in Graph's shape.
 * Throws on a NetSuite refusal so the caller's error path runs, as a failed Graph call would.
 */
function fileStoreWritten(decision, soap) {
  var d = decision || {};
  var r = soap || {};
  var ok = r.isSuccess === true || r.isSuccess === 'true';
  var id = r.record && (r.record.internalId || (r.record.attributes && r.record.attributes.internalId));
  if (!ok || !id) {
    var why = JSON.stringify(r.status || r.error || r).slice(0, 300);
    throw new Error('NetSuite refused the file ' + (d.action === 'add' ? 'add' : 'change') + ' (' + (d.name || d.file_id) + '): ' + why + ' {"status_code":502}');
  }
  var now = new Date().toISOString().replace(/\.\d{3}Z$/, '');
  var row = { id: String(id), name: d.name, folder: d.folder, filesize: d.size || 0, modified: now };
  return { status_code: d.action === 'add' ? 201 : 200, body: fileCabinetItem(row) };
}

/** FIN-FILES (NetSuite), after a file was read and made a Tray file: a download's { file }, or a
 * find's driveItem with its download URL (the Tray file's URL, which lasts as a Graph one does). */
function fileStoreGot(plan, decision, file) {
  var f = file || {};
  if (!f.url) { throw new Error('NetSuite gave no file content for ' + ((decision && decision.file_id) || (plan && plan.file_id)) + '. {"status_code":502}'); }
  if (plan && plan.op === 'download') { return { file: f }; }
  var item = Object.assign({}, (decision && decision.item) || {});
  item['@microsoft.graph.downloadUrl'] = f.url;
  return { response: { status_code: 200, body: item } };
}
