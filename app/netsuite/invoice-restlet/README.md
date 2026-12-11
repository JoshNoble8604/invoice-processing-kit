# NetSuite RESTlet for invoice processing (version 1.0.0)

One SuiteScript 2.1 RESTlet, deployed as a SuiteCloud project. It does the two things NetSuite's
REST API cannot:

- **get_file**: hands Tray an invoice PDF from the File Cabinet. FIN-NSIN uses it to take invoices
  off NetSuite tickets. Until it is deployed FIN-NSIN uses SOAP web services, which Oracle is retiring.
- **attach_to_bill**: attaches the invoice PDF to the vendor bill FIN-NSB made.

It reads only PDFs in the folders listed on its deployment, so the integration role cannot use it
to read anything else.

## Deploy (NetSuite admin)

1. `npm install -g @oracle/suitecloud-cli`, then in this folder `suitecloud account:setup` for the account.
2. `suitecloud project:deploy`.
3. In NetSuite, open **Customization > Scripting > Script Deployments > Tray invoice processing**:
   - **Invoice folders**: the internal ids of the folders email capture files invoice PDFs in
     (default `-10`, Attachments Received). Check where a test ticket's attachment actually lands.
   - **Bill attachments folder**: a folder for PDFs attached to bills.
   - **Roles**: only the integration role Tray's token uses.
4. Give that role: SuiteScript, RESTlets, Documents and Files (View, Create), Vendor Bills (Edit).
5. Send the admin of the Tray project the RESTlet's external URL
   (`https://<account>.restlets.api.netsuite.com/app/site/hosting/restlet.nl?script=customscript_tray_invoice_restlet&deploy=customdeploy_tray_invoice_restlet`).
   It goes in the Tray project's Configuration data as `netsuite_restlet_url`.

## Check

A GET to the URL through the Tray NetSuite authentication returns `{ ok: true, version: "1.0.0", folders: [...] }`.

## Confirm how tickets link to their emails

FIN-NSIN links each PDF to its case through the case's messages (`messagefile` → `message.activity`).
Ask the admin to open one ticket that came in by email and confirm its PDF shows under the case's
Messages. If the account files them differently, the link is empty but the PDFs still come in.

## Changing it

Raise `VERSION` in the script and in this file's title, and the version FIN-NSIN expects
(`NETSUITE_RESTLET_VERSION` in lib/validation.js).
