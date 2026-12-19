# Setting up invoice processing: guide for an AI assistant

You are helping someone install this kit: a Tray project that reads, checks and files vendor
invoices, and a Helix review app where people handle the ones that need a person. `README.md` is
the full manual; this file is the order to do it in, what to check after each step, and what only
the person can do. `CHANGELOG.md` says what changed in each release.

## Ground rules

- **The person does anything that signs in or holds a secret.** Creating Tray authentications
  (SharePoint, NetSuite, Outlook, Anthropic, HTTP Bearer Token), the Tray API user token, the API
  Management client token, `helix login`, and approving a Helix deployment are theirs. Ask for the
  resulting **ids**, never the secrets. The installer reads the API token from the
  `TRAY_API_TOKEN` environment variable: ask them to set it in their own shell; don't write it to
  a file or repeat it.
- **Never commit `tray/config.json`** or any file with their ids and keys. It is already
  in `.gitignore`; keep it that way.
- Install into a **new, empty Tray project**. Running the installer again on the same project
  re-imports over the workflows (that is also how an upgrade is applied, see the end).
- The kit's code is the reference: change rules in `app/lib/validation.js`, never inside Tray.
- Real invoices may contain personal and bank data. Test with `samples/` first.

## 0. Ask these first

1. **Where will the invoice files live?** SharePoint, or the **NetSuite File Cabinet** (no
   SharePoint at all). This decides steps 1, 3 and 5. A customer without Microsoft 365 uses
   NetSuite.
2. **Which intake?** Uploads in the app always work. Optional: an AP mailbox (needs Microsoft 365
   / Outlook), NetSuite tickets (email capture into support cases), a folder they drop files into.
3. **Tray region** (`us1` if their Tray URL is `app.tray.io`, else `eu1`, `ap1`, `ap2`).
4. **Ask Tray assistant** in the app: yes (needs an Anthropic API key as a Tray authentication) or no.
5. Their **legal and trading company names** (`own_company_names`) and the **auto-approve
   limit** (`auto_approve_limit`).

## 1. Check the prerequisites (README "What you need")

Confirm with the person, one by one:

- Tray workspace with **Merlin AI**, API Management and Helix. Merlin check: in any workflow,
  search the connector panel for "Merlin". Without it every invoice fails at the read.
- A Tray **API user token** (contributor or higher) for the workspace.
- Two NetSuite authentications in that workspace on the same account: **NetSuite** (REST,
  token-based) and **NetSuite SOAP**. Role permissions: README "What you need"; for files in
  NetSuite also README "Files in NetSuite instead of SharePoint", step 2.
- SharePoint storage only: a **SharePoint** authentication that can write the library.
- Node 22+ and the Helix CLI (`npm i -g @trayai/helix-cli`, then the person runs `helix login`).

Get the workspace id, the project id (they create an empty project) and each authentication id
(README "Where to find each id").

## 2. Folders

- **NetSuite File Cabinet**: README "Files in NetSuite instead of SharePoint", step 1. Six folders
  under one parent. Get their internal ids with the SuiteQL there; each must be a number.
- **SharePoint**: README step 1. Drive id (starts `b!`) and six folder item ids.

## 3. Settings

`cp tray/config.example.json tray/config.json` and fill it in from README step 2. Leave
`file_store` (the installer sets it), `graph_*` (empty), `app_signing_keys` and the
`<your Helix user id>` in `approval_policy` as they are: those come in step 6. For files in
NetSuite leave `sharepoint_drive_id` empty.

## 4. Install the Tray project

NetSuite files:

```
node tray/install.mjs --workspace <id> --project <id> --file-store netsuite \
  --netsuite-auth <id> --netsuite-soap-auth <id> [--outlook-auth <id>] --config tray/config.json [--region <r>]
```

SharePoint files: README step 3 (`--sharepoint-auth` instead of `--file-store netsuite`).

**Check:** it ends `✓ Installed.`, lists the workflows (including *Invoices - Files in SharePoint
or NetSuite (FIN-FILES)*) and prints the **FIN-API address**: keep it. If it says the API
operation was not added, the person adds it by hand (README step 3, last paragraph).

## 5. Switch it on (README step 4)

The person creates the API Management client and its token, and switches on **FIN-SCHED** and
**FIN-API** (plus FIN-MAIL / FIN-NSIN if chosen). Never switch on FIN-HOOK or FIN-RENEW when files
are in NetSuite: they are SharePoint-only.

**Check** with the curl in README step 4: `{"refusal": "Unsigned request…"}` is the right answer.

**Check the pipeline:** put `samples/01_brightwater_BW-10482.pdf` in New Invoices (SharePoint:
upload it; NetSuite: File Cabinet → New Invoices → Add File), then run **FIN-SCHED** from the
builder. Within a minute it moves to **Processed** and a row appears in the `invoice_extractions`
table with `auto_approved`. If it lands in Exceptions instead, the row's `validation_json` says why.

## 6. The review app (README step 5)

In `app/`:

1. `helix workspace select`; then `helix auth connect` for `finapi` (an HTTP Bearer Token
   authentication the person makes, holding the client token) and, if wanted, `anthropic`.
   SharePoint files only: also `sharepoint`.
2. Edit `app/helix.config.ts`: `workspaceId`, `region`, `finApiUrl` (the FIN-API address).
   NetSuite files: set `fileStore: "netsuite"` and delete the `sharepoint` authentication line.
   SharePoint files: fill in `driveId` and the folder ids.
3. In `app/lib/review.ts`, set `NETSUITE_APP` to their account's NetSuite address so links to
   bills open in their account.
4. No Ask Tray: remove the files README step 5 lists.
5. `npm ci && npx vitest run`, then `helix deploy --wait`. If their organization approves
   deployments, the deploy waits for the person to approve it in Helix.
6. Trust the app's key: `helix logs --search "App signing key"`, `helix logs get <id>`, and the
   person puts `{"<kid>": "<public_key>"}` in the Tray project's Configuration as
   `app_signing_keys`.
7. The person gives people roles on the Helix project's **Access Control** tab (themselves first,
   as Admin), then copies their user id from the app's Approval policy page into
   `approval_policy` in the Tray Configuration (replacing `<your Helix user id>`).

**Check:** the app opens and shows the sample from step 5; opening it shows the PDF beside its
fields. Upload `samples/02_…` from the app: it should appear in the queue or in Processed within a
minute or two.

## 7. Try the samples

`samples/README.md`: upload them in the order given and compare each outcome with the table.

## When something is wrong

| Symptom | Look at |
|---|---|
| Every invoice fails at the read | Merlin not enabled in the workspace |
| FIN-API answers `Unsigned request` to the app | `app_signing_keys` in the Tray Configuration doesn't hold the app's current key (step 6.6) |
| App says "you don't have a role yet" | Access Control tab in Helix (step 6.7) |
| Every approval is refused | `approval_policy` still has `<your Helix user id>`, or the person has no Approver/Admin role |
| A file in New Invoices is never picked up | FIN-SCHED is off; or the file isn't a PDF; or (NetSuite) the SOAP role can't edit files in the folders |
| A workflow doesn't see a Configuration change | Tray reads the Configuration when a workflow is saved: open the workflow and save it (or re-run the installer) |
| NetSuite errors in FIN-FILES | The NetSuite role's File Cabinet and SuiteQL permissions; the folder ids are internal ids |

A failed run's details are in the Tray workflow's **Logs** tab; the app's are `helix logs --errors`.

## Upgrading to a new release

Read `CHANGELOG.md` for the release, especially **Upgrade steps**. Usually: pull, re-run the
installer with the same arguments and `tray/config.json` (add any new keys `config.example.json`
gained), then `helix deploy --wait` in `app/`. The installer keeps the data tables and their rows.
