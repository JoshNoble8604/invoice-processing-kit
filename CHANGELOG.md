# Changelog

What changed in each release of the kit, newest first. **Upgrade steps** are what an installed
project needs beyond re-running `tray/install.mjs` and `helix deploy` (see `CLAUDE.md`, "Upgrading").

## 2026-12-18: files in the NetSuite File Cabinet

- **No SharePoint needed.** New workflow *Invoices - Files in SharePoint or NetSuite (FIN-FILES)*:
  every file read, write and move in the project goes through it. With `file_store` set to
  `netsuite` the files live in NetSuite File Cabinet folders; with `sharepoint` (the default)
  nothing changes.
- The installer takes `--file-store netsuite`, then needs no `--sharepoint-auth` and checks the
  folder ids are File Cabinet internal ids.
- The review app reads PDFs, page words, archived rows and the inbox through FIN-API's new
  `files` action when `fileStore` is `netsuite`, and uploads through it, so it needs no
  SharePoint authentication.
- README: "Files in NetSuite instead of SharePoint". New `CLAUDE.md`: a setup guide for an AI
  assistant. This changelog.

**Upgrade steps:** add `"file_store": "sharepoint"` to `tray/config.json` (or `netsuite` to
move to the File Cabinet: new folders, new folder ids, and the app's `fileStore`). Files already
in SharePoint are not moved to NetSuite.

## 2026-12-17: route hardening

- Every app route runs its input schema; cross-site posts are refused; an Ask Tray conversation
  belongs to the person who started it; archive reads stay in the archive folder; only managers and
  admins can read or draft a rejection's follow-up.
- Date placing can no longer backtrack for seconds on a long run of digits (ReDoS).
- Security scan on every pull request (Gitleaks, OSV-Scanner, Semgrep, zizmor); patched build
  dependencies (tar 8, minimatch 11.0.12, vite 6.4.6).

## 2026-12-10: NetSuite, rejections, email intake

- NetSuite: PO and vendor checks while reading (FIN-NS), the vendor bill on approval (FIN-NSB),
  payment status back on the invoice (FIN-NSPAY), invoices from NetSuite tickets (FIN-NSIN), the
  invoice PDF on the bill, and an optional RESTlet (`app/netsuite/invoice-restlet`).
- Rejections with reasons, owners and an AI-drafted follow-up (FIN-REJECT).
- Email intake from an AP mailbox on the Microsoft Outlook connector (FIN-MAIL); PDF splitting.
- Signed requests between the app and FIN-API (`app_signing_keys`); roles in Helix Access
  Control; the 90-day archive (FIN-RETAIN).

**Upgrade steps:** new installer flags `--netsuite-auth`, `--netsuite-soap-auth`,
`--outlook-auth`; new config keys (see `tray/config.example.json`); set `NETSUITE_APP` in
`app/lib/review.ts`.

## 2026-11-02: first release

The Tray project (intake, OCR, AI field read, rules, filing), the installer, the Helix review app
and the samples.
