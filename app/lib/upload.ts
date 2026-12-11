// Upload invoice (functions/upload.post.ts): the limits and the file name it keeps.

/** About 4 MB: the file travels base64-encoded and a function invocation takes about 6 MB in all. */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

/** A file name SharePoint accepts and the queue shows sensibly: no path, no reserved characters, ending .pdf. */
export function uploadName(raw: string): string {
  const base = String(raw).split(/[\\/]/).pop() ?? "";
  const clean = base.replace(/["*:<>?|#%\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim();
  const ext = /\.pdf$/i.exec(clean)?.[0] ?? ".pdf";
  let stem = clean.replace(/\.pdf$/i, "").replace(/^\.+/, "").trim();
  if (!/\.pdf$/i.test(clean)) stem = stem.replace(/\.[^.]*$/, "");
  stem = (stem || "invoice").slice(0, 116).trim();
  return stem + ext;
}
