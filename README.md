# Invoice processing (Tray + Helix)

Vendor invoices dropped into a SharePoint folder are read, checked and filed without anyone
touching them, unless something is wrong. Anything wrong waits in a review app for a person.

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
| `tray/invoice-processing.project.json` | The Tray project: 10 workflows, 7 data table definitions, the FIN-API operation. No credentials or data. |
| `tray/install.mjs` | Installs it into your workspace (see why below). |
| `tray/config.example.json` | The settings you fill in. |
| `app/` | The Helix review app (React + Helix functions), with its tests. |
| `samples/` | 16 synthetic invoices, each built to produce one outcome, and what to expect. |

## What you need

- A Tray workspace with **Merlin AI**, API Management and Helix. The OCR and the field read
  use Tray's built-in Merlin connectors, so there is no AI key to bring for the pipeline. To
  check you have Merlin: open any workflow, search the connector panel for "Merlin". If
  nothing comes up, ask your Tray contact to enable it; without it every invoice fails at the
  read.
- A Tray **API user token** for that workspace, contributor or higher: Settings → API users →
  create a user, then create a token for it.
- A SharePoint document library and a Tray **SharePoint** authentication that can read and
  write it.
- Node 22 or later, and the Helix CLI (`npm i -g @trayai/helix-cli`, then `helix login`).
- Optional, for Ask Tray: an Anthropic API key held as a Tray **Anthropic** authentication.

### Where to find each id

| Id | Where |
|---|---|
| Workspace id | The Tray URL: `app.tray.io/workspaces/<workspace id>/…` |
| Project id | Open the project; the URL is `…/projects/<project id>/…` |
| Authentication ids | In `app/`, run `helix workspace select` (pick your workspace), then `helix auth connect` once per authentication and name it `sharepoint`, `finapi` or `anthropic` when asked. Each one's id is written into `helix.config.ts`; copy the `sharepoint` one for the installer. |
| Region | `us1` if your Tray URL is `app.tray.io`; otherwise the part after `app.` (`eu1`, `ap1`, `ap2`) |

## 1. SharePoint folders

In the library, create five folders: **New Invoices**, **WIP**, **Processed**, **Exceptions**,
**Evidence**. You need the drive id of the library and the item id of each folder. In Graph
Explorer:

```
GET https://graph.microsoft.com/v1.0/sites/<tenant>.sharepoint.com:/sites/<site>:/drives
GET https://graph.microsoft.com/v1.0/drives/<drive id>/root/children?$select=id,name
```

## 2. Settings

Copy `tray/config.example.json` to `tray/config.json` and fill it in:

| Key | Value |
|---|---|
| `sharepoint_drive_id` | The library's drive id (starts `b!`) |
| `inbox_folder_id` … `evidence_folder_id` | The five folder ids |
| `own_company_names` | Your legal and trading names, comma-separated. Required: an invoice that names you as the vendor is held, and so is one addressed to a company that isn't one of these. For the samples, include `Northwind Traders Ltd`. |
| `auto_approve_limit` | Invoices above this total always wait for a person |
| `approval_policy` | Who may approve. Leave `<your Helix user id>` for now: you replace it in step 5 once the app shows your id. Until it holds a real admin, **every approval is refused**. |
| `graph_subscription_id`, `graph_client_state_sha256` | Leave empty unless you set up instant pickup (step 7) |

## 3. Install the Tray project

Create an empty project in your workspace (Projects → Add project), then:

```
TRAY_API_TOKEN=<token> node tray/install.mjs \
  --workspace <workspace id> --project <project id> \
  --sharepoint-auth <SharePoint authentication id> --config tray/config.json \
  [--region us1|eu1|ap1|ap2]
```

Why a script and not Tray's Import: an import brings the workflows and their settings but not
the data tables, and the workflows address table columns by id. The script creates the seven
tables in your project, points every reference at them, then imports. It also adds the
FIN-API operation. If that last part is refused, add it by hand: project → Operations → Create,
name `financeapi`, `POST /finance-api`, workflow *Invoices - Review app connection (FIN-API)*.

The script prints the FIN-API address. Keep it for step 5.

## 4. Switch it on

1. Project → **API Management → Access control**: create a client, allow it the `financeapi`
   operation, then create a client token for it and copy the token.
2. Switch on **Invoices - Hourly inbox check (FIN-SCHED)** and **Invoices - Review app
   connection (FIN-API)**. The installer leaves the other callable workflows on and every
   triggered workflow off.
3. Check the token reaches FIN-API:

   Read the token into a variable without echoing it, so it stays out of your shell history,
   then call FIN-API and clear it:

   ```
   read -rs FINAPI_TOKEN
   curl -s -X POST <FIN-API address> -H "Authorization: Bearer $FINAPI_TOKEN" \
     -H "Content-Type: application/json" -d '{"action":"list"}'
   unset FINAPI_TOKEN
   ```

   JSON back means it works. `403` means the client isn't allowed the operation (step 1);
   `404` means the operation doesn't exist (step 3); `401` means the token is wrong.

To check the pipeline before the app: drop `samples/01_brightwater_BW-10482.pdf` into New
Invoices and run FIN-SCHED from the builder. Within a minute the file moves to Exceptions and a
row appears in `invoice_extractions`, `pending` with `NEW_VENDOR`: the first bill from any
vendor waits for a person (see "Things to know").

## 5. Deploy the review app

In your workspace, create two authentications: an **HTTP Bearer Token** holding the client
token from step 4, and (optional) an **Anthropic** one. Then in `app/`:

1. `helix workspace select`, then `helix auth connect` for each of `sharepoint`, `finapi`
   (the HTTP Bearer Token one) and `anthropic`. This writes their ids into `helix.config.ts`.
2. Fill in the rest of `helix.config.ts`: `region` if you aren't on `us1`, the `config` values
   (the same ids as step 2), and `finApiUrl`, the address the installer printed.
3. `npm ci && npx vitest run` (136 tests; 8 that need the pipeline's step sources are skipped).
4. `helix deploy --wait`. The first deploy creates the Helix project.
5. In the Helix console, grant access to the people who review invoices.
6. **Make yourself an admin.** Open the app's **Approval policy** page and copy your user id
   ("Your user id is …"). In Tray, open the project's **Configuration** and replace
   `<your Helix user id>` in `approval_policy` with it. Then, back on the Approval policy
   page, add your approvers and reviewers and save: each save is kept as a version.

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
- **It learns from reviewers.** Once reviewers have made the same correction on three invoices
  from one vendor (a vendor name, bill-to, terms or address part read wrong, a line that should
  be dropped, merged or have its columns swapped), the next invoice from that vendor is fixed
  before anyone sees it, and the field shows what was changed and why. A line fix is applied
  only when the invoice's own totals still add up, and amounts are never changed. The AI is
  also shown an earlier invoice from the same vendor whose line items a person corrected. The
  Metrics page counts learned fixes per week, and how many a person changed back.
- **The Fields page** lets admins change the fields without code: add fields of your own
  (text, a number or a date; required or not; with a note telling the AI where they are
  printed), give a built-in field your team's name, tell the AI where your vendors print it, or
  hide one the checks do not read. A required field of your own that is missing, not on the
  page or not clearly read holds the invoice for review. Saves are fingerprinted versions in
  `field_settings_versions`, like the approval policy; if that history is edited outside the
  app, every new invoice is held until an admin saves again. Changes apply to invoices read
  after the save.
- **Payment controls** are enforced by FIN-API, not the app: a reviewer saves corrections,
  an approver approves up to `auto_approve_limit`, an admin above it, and large invoices need
  two different approvers. Whoever changed a payment field (vendor, amounts, bank, line items)
  cannot approve that invoice. New or changed bank details need a call-back record (who was
  called, on what number) by someone other than the approver.
- **The Approval policy page** lets admins set roles and the two-approver threshold. Each save
  is a new, fingerprinted version in `approval_policy_versions`; if the history is edited or
  deleted, approvals stop and the app shows why.
- **An audit log**: every decision, allowed or refused, and every policy or field settings save is a row in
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
| Invoices - New file alert from SharePoint (FIN-HOOK) | Webhook | Checks the Graph secret, runs FIN-0 |
| Invoices - Keep SharePoint alerts switched on (FIN-RENEW) | Schedule, daily | Renews the Graph subscription |
| Invoices - Pick up new invoices (FIN-0) | Callable | Claims up to 20 files into WIP, starts FIN-P for each |
| Invoices - Process an invoice (FIN-P) | Callable | Repairs a damaged PDF, OCR, field read, rules, files it |
| Invoices - Handle an invoice that failed to process (FIN-PF) | Callable | Records the failure, moves the file to Exceptions |
| Invoices - Read the fields and check the rules (WF-I) | Callable | The AI field read and every rule |
| Invoices - Read a document with Merlin IDP (FIN-OCR) | Callable | OCR (tables) into words, boxes and confidences |
| Invoices - List invoices on file (FIN-LIST) | Callable | Every invoice already on file, for the duplicate, paid and bank checks |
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
- **A vendor's first bill always waits for a person** (`NEW_VENDOR`). Until someone has
  approved one bill from a vendor, nothing from them is approved automatically, so a made-up
  bill from a made-up vendor cannot slip through because it adds up and is under the limit.
  Once one is approved, that vendor's later bills flow as usual. Receipts and credit notes are
  not held for this.
- **A vendor's first bank details always wait for a person**, and any later change is held.
- **What a document says is never taken as an instruction.** The file name and the text read
  from the page reach the AI only between document markers, cleaned of anything that could
  close them, and the prompt says to read them as data. Every value must also be found on the
  page, and the rules above are plain code the AI cannot change.
- **Problems are raised without anyone asking.** Every 30 minutes the review app checks for
  files that failed or are stuck mid-read, invoices waiting more than 3 days, files left in New
  Invoices (intake stopped), a broken approval policy or field settings, and a queue too long
  to show. Each is shown as a banner in the app and logged once as an error (`helix logs
  --errors`); `GET /alerts` returns the same list for a Teams, Slack or email hook. The limits
  are config values (`alertStallMinutes`, `alertInboxMinutes`, `alertWaitDays`,
  `alertFailedDays`).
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

## Security: the FIN-API client token

The review app checks who you are and FIN-API enforces the approval policy (roles, two
approvers, no approving your own corrections, bank call-backs). But FIN-API takes the reviewer's
user id from the app's request: it trusts whoever holds the API Management client token to say
who is deciding. **Treat that token as an admin credential.**

- Create one API Management client for the review app and give its token to nobody and nothing
  else. Hold it only in the Tray HTTP Bearer Token authentication the app uses.
- Do not grant other clients the `financeapi` operation, and do not use the `finapi`
  authentication in other workflows.
- If the token has been pasted anywhere (a terminal, a chat, a ticket), delete the client and
  create a new one.
- The review app only shows files in the pipeline's own folders (New Invoices, WIP, Processed,
  Exceptions), and Ask Tray sees only the last four characters of bank details.

Before real payments depend on `auto_approved`, add a signature the app makes and FIN-API checks
for each decision (a shared secret in a Tray authentication), so a stolen token alone cannot
approve.
