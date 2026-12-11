/**
 * @NApiVersion 2.1
 * @NScriptType Restlet
 * @NModuleScope SameAccount
 *
 * The one NetSuite script the invoice processing solution needs. Deployed by a NetSuite admin
 * from this SuiteCloud project (see netsuite/invoice-restlet/README.md); called by Tray through
 * the NetSuite REST (token-based) authentication.
 *
 *   GET                                        -> { ok, version, folders }
 *   POST { action: 'get_file', file_id }       -> { ok, version, file_id, name, size, folder_id, content_base64 }
 *   POST { action: 'attach_to_bill', bill_id, file_name, content_base64 }
 *                                              -> { ok, version, file_id }
 *
 * get_file replaces the SOAP web services call FIN-NSIN makes today (Oracle is retiring SOAP).
 * It only hands out PDFs in the folders named in the deployment's "Invoice folders" parameter,
 * so the integration role cannot be used to read anything else from the File Cabinet.
 *
 * attach_to_bill stores the invoice PDF in the deployment's "Bill attachments folder" and
 * attaches it to the vendor bill. Idempotent by file name: a retry reuses the file.
 */
define(['N/file', 'N/record', 'N/search', 'N/runtime'], (file, record, search, runtime) => {
  const VERSION = '1.0.0';
  const MAX_BYTES = 10 * 1024 * 1024;

  const param = (name) => runtime.getCurrentScript().getParameter({ name }) || '';
  const ids = (s) => String(s).split(',').map((x) => parseInt(x.trim(), 10)).filter((n) => n || n === 0 || n < 0);
  const invoiceFolders = () => ids(param('custscript_tray_inv_folders'));
  const billFolder = () => parseInt(param('custscript_tray_inv_bill_folder'), 10) || null;
  const fail = (error) => ({ ok: false, error: String(error).slice(0, 300) });

  const get = () => ({ ok: true, version: VERSION, folders: invoiceFolders(), bill_folder: billFolder() });

  const getFile = (body) => {
    const id = parseInt(body.file_id, 10);
    if (!id) return fail('file_id is required');
    const f = file.load({ id });
    const allowed = invoiceFolders();
    if (!allowed.length) return fail('No invoice folders are set on this deployment (Invoice folders).');
    if (allowed.indexOf(Number(f.folder)) === -1) return fail(`File ${id} is not in an invoice folder.`);
    if (f.fileType !== file.Type.PDF) return fail(`File ${id} is not a PDF.`);
    if (f.size > MAX_BYTES) return fail(`File ${id} is larger than 10 MB.`);
    return { ok: true, version: VERSION, file_id: String(id), name: f.name, size: f.size, folder_id: String(f.folder), content_base64: f.getContents() };
  };

  const attachToBill = (body) => {
    const billId = parseInt(body.bill_id, 10);
    const folderId = billFolder();
    const name = String(body.file_name || '').replace(/[\\/:*?"<>|]/g, '_').slice(0, 180);
    if (!folderId) return fail('No folder is set on this deployment for bill attachments (Bill attachments folder).');
    if (!billId || !name || !/\.pdf$/i.test(name)) return fail('bill_id and a .pdf file_name are required');
    let fileId = null;
    search.create({ type: 'file', filters: [['name', 'is', name], 'AND', ['folder', 'anyof', folderId]], columns: ['internalid'] })
      .run().each((r) => { fileId = parseInt(r.id, 10); return false; });
    if (!fileId) {
      const content = String(body.content_base64 || '');
      if (!content) return fail('content_base64 is empty');
      fileId = file.create({ name, fileType: file.Type.PDF, contents: content, folder: folderId, isOnline: false }).save();
    }
    record.attach({ record: { type: 'file', id: fileId }, to: { type: record.Type.VENDOR_BILL, id: billId } });
    return { ok: true, version: VERSION, file_id: String(fileId) };
  };

  const post = (body) => {
    try {
      const b = typeof body === 'string' ? JSON.parse(body) : body || {};
      if (b.action === 'get_file') return getFile(b);
      if (b.action === 'attach_to_bill') return attachToBill(b);
      return fail('action must be get_file or attach_to_bill');
    } catch (e) {
      return fail((e && e.message) || e);
    }
  };

  return { get, post };
});
