# Invoice processing (Tray + Helix)

Vendor invoices dropped into a folder (in SharePoint, or in the NetSuite File Cabinet) are read,
checked and filed without anyone touching them, unless something is wrong. Anything wrong waits in
a review app for a person.

> **Setting this up with an AI assistant?** `CLAUDE.md` is a step-by-step setup guide written for
> one (Claude Code reads it automatically). **What changed in each release:** `CHANGELOG.md`.

- **Tray** does the work: it picks up each PDF, reads it (OCR, then an AI read of the
  fields), runs deterministic rules (totals add up, duplicates and near-duplicates, already
  paid, bank details changed, addressed to another company, missing fields, approval limits)
  and files it to **Processed** or **Exceptions**.
- **Helix** is the review app: the queue, each invoice beside its PDF with every field boxed
  where it was printed, corrections, approve/reject, and an optional AI assistant ("Ask Tray")
  that can answer questions about the queue and propose decisions a person confirms.

```
SharePoint "New Invoices"
   │  hourly sweep (FIN-SCHED), or instantly with a Graph subscription (FIN-HOOK)
   ▼
FIN-0  claim: move to WIP (a file is never processed twice)
   ▼
FIN-P  per invoice ──► FIN-OCR  OCR (Merlin IDP, tables): every word with its box and confidence
   │               ──► WF-I     AI field read (Merlin) + the rules
   │  record in invoice_extractions / invoice_ledger, words to Evidence/
   ▼
Processed  (auto-approved, under the limit, nothing wrong)
Exceptions (held for a person, or unreadable)        ◄── review app (Helix) via FIN-API
```

## What's in this folder

| Path | What it is |
|---|---|
| `tray/invoice-processing.project.json` | The Tray project: 19 workflows, 8 data table definitions, the FIN-API operation. No credentials or data. |
| `tray/install.mjs` | Installs it into your workspace (see why below). |
| `tray/config.example.json` | The settings you fill in. |
| `app/` | The Helix review app (React + Helix functions), with its tests. `app/tray/` and `app/build/tray/` are the readable source of every Tray script step (`app/tools/tray-step.mjs compose <block>[+<step file>]` prints a step's script). |
| `samples/` | 16 synthetic invoices, each built to produce one outcome, and what to expect. |

## What you need

- A Tray workspace with **Merlin AI**, API Management and Helix. The OCR and the field read
  use Tray's built-in Merlin connectors, so there is no AI key to bring for the pipeline. To
  check you have Merlin: open any workflow, search the connector panel for "Merlin". If
  nothing comes up, ask your Tray contact to enable it; without it every invoice fails at the
  read.
- A Tray **API user token** for that workspace, contributor or higher: Settings → API users →
  create a user, then create a token for it.
- Somewhere for the invoice files, one of:
  - a SharePoint document library and a Tray **SharePoint** authentication that can read and
    write it; or
  - **no SharePoint**: folders in the NetSuite File Cabinet, through the NetSuite authentications
    below (see [Files in NetSuite instead of SharePoint](#files-in-netsuite-instead-of-sharepoint)).
- Node 22 or later, and the Helix CLI (`npm i -g @trayai/helix-cli`, then `helix login`).
- **NetSuite**, with two Tray authentications on the same account: a **NetSuite** (REST, token-based)
  one, for the PO and vendor checks, the vendor bill and its payment status; and a **NetSuite SOAP**
  one, for taking invoice PDFs off NetSuite tickets. The integration role needs SuiteQL, purchase
  orders, vendors, vendor bills, SOAP web services and File Cabinet view.
- **Microsoft 365**, for email intake: a Tray **Microsoft Outlook** authentication that can read and
  move mail in the AP mailbox (its own, or a shared mailbox it has access to).
- Optional, for Ask Tray: an Anthropic API key held as a Tray **Anthropic** authentication.

### Where to find each id

| Id | Where |
|---|---|
| Workspace id | The Tray URL: `app.tray.io/workspaces/<workspace id>/…` |
| Project id | Open the project; the URL is `…/projects/<project id>/…` |
| Authentication ids | In `app/`, run `helix workspace select` (pick your workspace), then `helix auth connect` once per authentication and name it `sharepoint`, `finapi` or `anthropic` when asked. Each one's id is written into `helix.config.ts`; copy the `sharepoint` one for the installer. |
| Region | `us1` if your Tray URL is `app.tray.io`; otherwise the part after `app.` (`eu1`, `ap1`, `ap2`) |

## 1. Folders

Files in NetSuite instead? Make the folders as in
[Files in NetSuite instead of SharePoint](#files-in-netsuite-instead-of-sharepoint), then carry on
at step 2.


In the library, create six folders: **New Invoices**, **WIP**, **Processed**, **Exceptions**,
**Evidence**, **Invoice Archive**. You need the drive id of the library and the item id of each folder. In Graph
Explorer:

```
GET https://graph.microsoft.com/v1.0/sites/<tenant>.sharepoint.com:/sites/<site>:/drives
GET https://graph.microsoft.com/v1.0/drives/<drive id>/root/children?$select=id,name
```

## 2. Settings

Copy `tray/config.example.json` to `tray/config.json` and fill it in:

| Key | Value |
|---|---|
| `sharepoint_drive_id` | The library's drive id (starts `b!`). Files in NetSuite: leave empty |
| `inbox_folder_id` … `evidence_folder_id` | The five folder ids (File Cabinet internal ids when files are in NetSuite) |
| `file_store` | Leave it: the installer sets it from `--file-store` (`sharepoint` or `netsuite`) |
| `own_company_names` | Your legal and trading names, comma-separated. Required: an invoice that names you as the vendor is held, and so is one addressed to a company that isn't one of these. For the samples, include `Northwind Traders Ltd`. |
| `auto_approve_limit` | Invoices above this total always wait for a person |
| `approval_policy` | Who may approve. Leave `<your Helix user id>` for now: you replace it in step 5 once the app shows your id. Until it holds a real admin, **every approval is refused**. |
| `graph_subscription_id`, `graph_client_state_sha256` | Leave empty unless you set up instant pickup (step 7) |
| `app_signing_keys` | Leave the example for now: you put the review app's key here in step 5. Until then **FIN-API refuses every request**. |
| `archive_folder_id` | The Invoice Archive folder's id |
| `archive_after_days` | How long a settled invoice stays whole in the table before it is archived (default 90) |
| `netsuite_restlet_url` | Empty, unless you deploy the NetSuite RESTlet (see NetSuite) |
| `netsuite_pdf_folder_id` | Without the RESTlet: the File Cabinet folder for invoice PDFs linked on bills (see NetSuite); empty puts no PDF on bills |
| `mail_mailbox` | The AP mailbox's address if it is a shared mailbox; empty reads the Outlook authentication's own mailbox |
| `mail_intake_folder` | The mail folder invoices arrive in, at most two levels deep (e.g. `AP Invoices` or `AP Invoices/Staging`). It needs three subfolders: **Processed**, **Not invoices** and **Check** |
| `mail_own_addresses` | Addresses the mailbox sends from, comma-separated: mail from these is never taken |

## 3. Install the Tray project

Create an empty project in your workspace (Projects → Add project), then:

```
TRAY_API_TOKEN=<token> node tray/install.mjs \
  --workspace <workspace id> --project <project id> \
  --sharepoint-auth <SharePoint authentication id> \
  --netsuite-auth <NetSuite REST authentication id> --netsuite-soap-auth <NetSuite SOAP authentication id> \
  --outlook-auth <Microsoft Outlook authentication id> \
  --config tray/config.json \
  [--region us1|eu1|ap1|ap2]
```

Why a script and not Tray's Import: an import brings the workflows and their settings but not
the data tables, and the workflows address table columns by id. The script creates the
tables in your project, points every reference at them, then imports. It also adds the
FIN-API operation. If that last part is refused, add it by hand: project → Operations → Create,
name `financeapi`, `POST /finance-api`, workflow *Invoices - Review app connection (FIN-API)*.

The script prints the FIN-API address. Keep it for step 5.

## 4. Switch it on

1. Project → **API Management → Access control**: create a client, allow it the `financeapi`
   operation, then create a client token for it and copy the token.
2. Switch on **Invoices - Hourly inbox check (FIN-SCHED)** and **Invoices - Review app
   connection (FIN-API)**. For email intake, create the mail folder and its three subfolders
   (Settings), then switch on **Invoices - Take invoices from the AP mailbox (FIN-MAIL)**. The installer leaves the other callable workflows on and every
   triggered workflow off.
3. Check the token reaches FIN-API:

   ```
   curl -s -X POST <FIN-API address> -H "Authorization: Bearer <client token>" \
     -H "Content-Type: application/json" -d '{"action":"list"}'
   ```

   `{"refusal": "Unsigned request…"}` back means FIN-API is reached and is guarding itself: only
   the review app, which signs every request, gets answers. `403` means the client isn't allowed the operation (step 1);
   `404` means the operation doesn't exist (step 3); `401` means the token is wrong.

To check the pipeline before the app: drop `samples/01_brightwater_BW-10482.pdf` into New
Invoices and run FIN-SCHED from the builder. Within a minute the file moves to Processed and a
row appears in `invoice_extractions` with `auto_approved`.

## 5. Deploy the review app

In your workspace, create two authentications: an **HTTP Bearer Token** holding the client
token from step 4, and (optional) an **Anthropic** one. Then in `app/`:

1. `helix workspace select`, then `helix auth connect` for each of `sharepoint`, `finapi`
   (the HTTP Bearer Token one) and `anthropic`. This writes their ids into `helix.config.ts`.
2. Fill in the rest of `helix.config.ts`: `region` if you aren't on `us1`, the `config` values
   (the same ids as step 2), and `finApiUrl`, the address the installer printed.
3. `npm ci && npx vitest run` (104 tests; 8 that need the pipeline's step sources are skipped).
4. `helix deploy --wait`. The first deploy creates the Helix project.
5. **Trust the app's key.** The app makes its signing key on first use and logs the public half
   every half hour: `helix logs --search "App signing key"`, then `helix logs get <id>` shows
   `{"kid": "app-…", "public_key": "…"}`. In Tray's **Configuration**, set `app_signing_keys` to
   `{"<kid>": "<public_key>"}`. From then on FIN-API answers the app, and only the app: a request
   with the API token alone, or one more than five minutes old, is refused.
6. **Give people their roles.** In the Helix console, open the app's **Access Control** tab and,
   for each person (yourself first), **Edit roles**: AP user, Manager, Rules editor or Admin
   (`roles` in `helix.config.ts`). Someone without a role sees "you don't have a role yet" and
   nothing else. A change applies on their next request, with no redeploy. The Approval policy page
   lists who holds which role; admins set the two-approver threshold and who handles each kind of
   rejection there.
7. **Break-glass admin.** Open the app's **Approval policy** page and copy your user id. In Tray,
   open the project's **Configuration** and replace `<your Helix user id>` in `approval_policy`
   with it: that person can always repair the policy, whatever the roles say.

No Ask Tray? Delete `functions/_agents`, `functions/_tools`, `functions/agent.post.ts`,
`app/Assistant.tsx` and its line in `App.tsx`, and the `anthropic` lines in `helix.config.ts`.

`helix ci init --provider github --strategy manual-production` writes a GitHub Actions deploy
for the app if you want deploys from your repository.

## 6. Try the samples

`samples/README.md` lists each file, the outcome to expect and the order to upload them in
(some are checked against earlier ones). They are all billed to the fictional Northwind
Traders Ltd.

## 7. Optional: instant pickup

Without this, invoices are picked up hourly. With it, within seconds. Create a Microsoft Graph
subscription on the library whose `notificationUrl` is the public URL of **Invoices - New
file alert from SharePoint (FIN-HOOK)** and whose `clientState` is a random secret:

```
POST https://graph.microsoft.com/v1.0/subscriptions
{ "changeType": "updated", "resource": "/drives/<drive id>/root",
  "notificationUrl": "<FIN-HOOK URL>", "clientState": "<secret>",
  "expirationDateTime": "<now + 29 days, ISO 8601>" }
```

Put the returned `id` in the project's Configuration as `graph_subscription_id`, the SHA-256 hex of the
secret in `graph_client_state_sha256`, and switch on FIN-HOOK and **Invoices - Keep
SharePoint alerts switched on (FIN-RENEW)**, which renews the subscription daily. Switch
FIN-HOOK on before creating the subscription: Graph checks the URL straight away.

## Using the review app

- **The queue** holds what needs a person. Each invoice opens beside its PDF, every field boxed
  where it was printed. Click a field, then drag on the page to box it again: the words inside
  fill the field (an amount takes just the figure, "$1,116.00" fills 1116.00).
- **Line items** are boxed part by part: a description, quantity, unit price and amount each
  have their own box, picked and redrawn on their own. A description that wraps is boxed
  across its rows.
- **Fields the read missed** are under "More fields" in each section; fill one in to add it.
- **Undo** a change before saving: per field, for the line items, or all at once.
- **Approve or reject** sends only what you changed; the record keeps the values and boxes it
  replaced, and the next invoice from that vendor is read with your corrections in mind.
- **Payment controls** are enforced by FIN-API, not the app: a reviewer saves corrections,
  an approver approves up to `auto_approve_limit`, an admin above it, and large invoices need
  two different approvers. Whoever changed a payment field (vendor, amounts, bank, line items)
  cannot approve that invoice. New or changed bank details need a call-back record (who was
  called, on what number) by someone other than the approver.
- **The Approval policy page** lets admins set roles and the two-approver threshold. Each save
  is a new, fingerprinted version in `approval_policy_versions`; if the history is edited or
  deleted, approvals stop and the app shows why.
- **An audit log**: every decision, allowed or refused, and every policy save is a row in
  `invoice_events`.
- **Check the read** records whether each field was read right, with any boxes you drew,
  without changing the invoice. Saved checks are what read accuracy is measured against.

## The workflows

Every step has a plain-English name and every workflow a description saying what it does, so
the canvas can be read without the code. Scripts are used only where the work is rules or
reshaping data: the invoice rules, the payment controls, the OCR clean-up and the security
checks. Everything else (moving files, dates, the data tables, calling other workflows) is a
standard Tray step.

| Workflow | Trigger | Does |
|---|---|---|
| Invoices - Hourly inbox check (FIN-SCHED) | Schedule | Runs FIN-0 |
| Invoices - Files in SharePoint or NetSuite (FIN-FILES) | Callable | Every file read, write and move, in SharePoint or the NetSuite File Cabinet (`file_store`) |
| Invoices - New file alert from SharePoint (FIN-HOOK) | Webhook | Checks the Graph secret, runs FIN-0 |
| Invoices - Keep SharePoint alerts switched on (FIN-RENEW) | Schedule, daily | Renews the Graph subscription |
| Invoices - Pick up new invoices (FIN-0) | Callable | Claims up to 20 files into WIP, starts FIN-P for each |
| Invoices - Process an invoice (FIN-P) | Callable | Repairs a damaged PDF, OCR, field read, rules, files it |
| Invoices - Handle an invoice that failed to process (FIN-PF) | Callable | Records the failure, moves the file to Exceptions |
| Invoices - Read the fields and check the rules (WF-I) | Callable | The AI field read and every rule |
| Invoices - Read a document with Merlin IDP (FIN-OCR) | Callable | OCR (tables) into words, boxes and confidences |
| Invoices - List invoices on file (FIN-LIST) | Callable | Every invoice already on file, for the duplicate, paid and bank checks |
| Invoices - Take invoices from the AP mailbox (FIN-MAIL) | Schedule, every 5 minutes | Sorts each email in the mail folder with AI: invoices and credit notes go to New Invoices, statements and the like to Not invoices, anything unsure to Check |
| Invoices - Review app connection (FIN-API) | API operation | List, decide, correct, check and sweep, for the app |

## Things to know

- **Nothing is paid or posted anywhere.** Approved invoices are filed and recorded; connecting
  an ERP or accounting system is the next step for you to add.
- **Who an invoice is addressed to is checked.** When the bill-to names a company (Ltd, Inc,
  LLC…) and none of `own_company_names` appears in it, the invoice is held as
  `BILLED_TO_OTHER_COMPANY` (sample 10). A bill-to that is only a person's name or an email is
  not judged. If a name of yours is held this way, add it to `own_company_names`.
- **Duplicates are caught exactly and nearly.** The same vendor and number is
  `DUPLICATE_INVOICE`. The same vendor, currency and total with either the same invoice date or
  a number that matches once look-alike characters (O/0, l/1, S/5) are folded together is
  `POSSIBLE_DUPLICATE`: a re-scan that misread the number.
- **A vendor's first bank details always wait for a person**, and any later change is held.
- **Amounts come from the totals block.** Subtotal, discount, tax and shipping are taken only
  where the invoice prints them once for the whole bill; a per-line adjustment or tax column
  stays with its line. A receipt with no number of its own is filed without one (its title,
  "September 2022 Receipt", is never used as the number) and is not held for it.
- **Any PDF is read.** A PDF the text helper cannot open (common from real vendors) is read from
  the OCR alone instead of failing.
- **Data tables** cap a cell at a few thousand characters and a table at 20,000 rows, which
  suits hundreds of invoices a week. A long invoice keeps its first lines on the record; every
  line, all of which were checked, is kept in `Evidence/<file id>.json`, and the review app
  shows them all.
- These are reference implementations: review and adapt them before production use.


## NetSuite

The NetSuite workflows come switched off, like every triggered workflow.

| Workflow | What it does |
|---|---|
| FIN-NS | Called while an invoice is read. Looks up the PO it names (line by line) and the vendor. A vendor not in NetSuite, or a PO that doesn't match, holds the invoice. |
| FIN-NSB | Called on approval. Makes the vendor bill from the PO. Its external id is the invoice's, so it is never made twice. |
| FIN-NSPAY | Hourly. Brings each bill's status, and its payment, back to the invoice. |
| FIN-REREAD-ONE | Checks an invoice against NetSuite again after someone corrects its vendor or PO. |
| FIN-NSIN | Every 15 minutes. Takes invoices that arrive on NetSuite tickets (see below). |

### Invoices that arrive on NetSuite tickets (FIN-NSIN)

When an email-capture job makes a support case from an emailed invoice, NetSuite files the PDF
in the File Cabinet, usually in **Attachments Received** (folder `-10`). Each run, FIN-NSIN:

1. Asks NetSuite (SuiteQL) for PDFs in that folder, with the email and case each came on.
2. Gets each new one's contents: through the invoice RESTlet when `netsuite_restlet_url` is set,
   otherwise over SOAP. Only PDFs go any further.
3. Puts it in New Invoices as `NS <file id> - <name>.pdf`. From there it is read, checked,
   reviewed and, on approval, billed like any other invoice.
4. Records it in the `netsuite_intake` table, so no file is ever taken twice. Delete a file's row
   to take it again.

To switch it on:
1. Find your capture folder's internal id (Documents → Files → File Cabinet; hover the folder).
2. Open FIN-NSIN → step **What to ask NetSuite**, and set its `folders` variable (comma-separated
   ids; default `-10`) and `limit` (files per run; default 10).
3. Switch the workflow on.

In the app, set your NetSuite account id in `app/lib/review.ts` (`NETSUITE_APP`) so the
links to bills open in your account.

To try it on one folder first, run it from the Tray builder with the trigger input
`{"folders": "<folder id>", "limit": 1}`.

The link from each file to its case uses the case's email (message → case). Check that
`case_ref` in `netsuite_intake` shows the case on your account: case setups differ.

### The invoice PDF on the bill, without the RESTlet

FIN-NSB puts the invoice PDF on each bill it makes over SOAP: it adds the PDF to a File Cabinet
folder and sets the bill's **Invoice PDF** field to it. Once, in NetSuite:

1. Make a folder in the File Cabinet (for example "Invoice PDFs") and put its internal id in
   `netsuite_pdf_folder_id`.
2. Make a **Transaction Body Field**: label "Invoice PDF", ID `_fin_invoice_pdf` (it becomes
   `custbody_fin_invoice_pdf`), type **Document**, stored, applied to **Purchase** transactions.
3. Give the SOAP integration role permission to create files in that folder and edit vendor bills.

Each one is recorded in `invoice_events` (`netsuite_attach`), with NetSuite's own reason when it
refuses.

### The invoice RESTlet (optional)

Oracle is retiring NetSuite's SOAP web services, which FIN-NSIN and the PDF link above use. The RESTlet in
`app/netsuite/invoice-restlet` replaces it, and also attaches each invoice PDF to the vendor bill
FIN-NSB makes. It is a SuiteCloud project a NetSuite admin deploys (its README has the steps):

- **get_file** hands out only PDFs, only from the folders set on the deployment, at most 10 MB.
- **attach_to_bill** stores the PDF in the folder set on the deployment and attaches it to the
  bill. A retry reuses the file, so a PDF is never attached twice.

Then set `netsuite_restlet_url` to the deployment's external URL. Every reply carries the
RESTlet's version, and a different major version is refused, so deploy the RESTlet from the same
kit release as the workflows. Each attach is recorded in `invoice_events` (`netsuite_attach`).


## Files in NetSuite instead of SharePoint

Every workflow reads and writes files through one workflow, **Invoices - Files in SharePoint or
NetSuite (FIN-FILES)**. With `file_store` set to `netsuite` it keeps them in the NetSuite File
Cabinet instead, and the review app reads them through FIN-API, so nothing needs SharePoint.

1. **Folders.** In NetSuite, Documents → Files → File Cabinet, make a folder for the pipeline (for
   example "Invoice Processing") and in it six folders: **New Invoices**, **WIP**, **Processed**,
   **Exceptions**, **Evidence**, **Invoice Archive**. Each folder's internal id shows when you
   hover it, or run this SuiteQL (e.g. in Tray, a NetSuite step "Execute SuiteQL query"):
   `SELECT id, name, parent FROM mediaitemfolder WHERE name IN ('New Invoices','WIP','Processed','Exceptions','Evidence','Invoice Archive')`
2. **Permissions.** The SOAP integration role needs to create, edit and delete files in those
   folders (Documents and Files: Full); the REST role needs SuiteQL and File Cabinet view.
3. **Settings** (step 2): the six `*_folder_id` values are those internal ids. Leave
   `sharepoint_drive_id` empty.
4. **Install** (step 3) with `--file-store netsuite` and without `--sharepoint-auth`:
   ```
   TRAY_API_TOKEN=<token> node tray/install.mjs --workspace <id> --project <id> --file-store netsuite \
     --netsuite-auth <id> --netsuite-soap-auth <id> [--outlook-auth <id>] --config tray/config.json
   ```
   The SharePoint-only workflows (FIN-HOOK, FIN-RENEW) are installed but stay off.
5. **The app** (step 5): in `app/helix.config.ts` set `fileStore: "netsuite"` and delete the
   `sharepoint` authentication line; skip `helix auth connect` for `sharepoint`.
6. **New invoices** arrive by: an upload in the app (picked up at once); the AP mailbox (FIN-MAIL);
   NetSuite tickets (FIN-NSIN); or a file added to **New Invoices** by hand or by your own
   integration, picked up within the hour by FIN-SCHED. There is no instant pickup (step 7).

Things that differ in the File Cabinet:
- Files are moved between folders, never copied; a file keeps its internal id as it moves. The
  review app's `drive_item_id` for an invoice is that id.
- The File Cabinet has no sub-folders in these paths: a path like `2026/x-row1.json` is stored
  as `2026__x-row1.json` in the folder.
- A file is claimed by checking it hasn't changed, then moving it. Two pickups at the same moment
  could both see it; the second move then fails and that run reports an error (the file is
  processed once). Don't run FIN-0 from two places at once on purpose.
- Names are at most 100 characters.

## Keeping the tables small

Tray data tables hold a limited number of rows, so **FIN-RETAIN** runs daily. A settled invoice
(no open review or rejection) whose newest row is older than `archive_after_days` is written whole
to Invoice Archive as `<year>/<id>-row<n>.json`. Only once the file is written is the row cut down
to what the duplicate checks and learning need. The row stays, so a paid invoice is still caught as
a duplicate. Opening an archived invoice in the app loads the rest from its file. Archived rows are
deleted after seven years. Switch FIN-RETAIN on once `archive_folder_id` is set.

## Rejections

A reject needs a reason and a note of at least 10 characters. Each reason has an owner, set in
the app's Approval policy, and a next step. For most reasons, FIN-REJECT drafts the follow-up to
the vendor, or the internal note, using Tray's Merlin AI. Nothing is sent from Tray: the owner
copies the draft. Bank-detail rejections only ever get an internal call-back note.
