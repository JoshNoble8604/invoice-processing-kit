import { defineConfig } from "@trayai/helix-sdk";

// Invoice review app — the front door to the "Invoice Processing" Tray project.
//
// The pipeline is entirely Tray: FIN-0 claims each invoice by moving it from "New Invoices"
// to "WIP", FIN-P reads it (DP-READ) and checks it (WF-I), and files it to "Processed" or
// "Exceptions". This app shows the queue, lets a person correct and decide, and asks the
// Tray project to sweep. Replace every <…> below; README step 5 says where each comes from.
export default defineConfig({
  name: "invoice-review",
  // The Tray workspace the "Invoice Processing" project was installed into.
  workspaceId: "<workspace id>",
  // us1, eu1, ap1 or ap2: the same region the Tray project was installed in.
  region: "us1",
  authentications: {
    // The SharePoint authentication the Tray project uses (the same site and library).
    // Files in the NetSuite File Cabinet (fileStore "netsuite" below)? Delete this line: the app
    // then reads every file through FIN-API and needs no SharePoint access.
    sharepoint: "<sharepoint authentication id>",
    // FIN-API is an API Management operation in the Tray project; this is an HTTP Bearer
    // Token authentication holding that project's API client token. The platform adds it per call.
    finapi: "<finapi bearer token authentication id>",
    // An Anthropic authentication for the Ask Tray assistant (functions/_agents/). Optional:
    // remove this, aiProviders and the Assistant if you don't want it.
    anthropic: "<anthropic authentication id>",
    // Optional. A Microsoft Teams authentication: alerts are posted to the channel below.
    // Without it (and alertsTeamId) alerts are only logged and shown in the app.
    // teams: "<teams authentication id>",
    // Optional. An HTTP Bearer Token authentication holding a Tray API token: lets the Approval
    // policy page list the app's members by name. Without it, people are entered by user id.
    // trayapi: "<tray api token authentication id>",
  },
  // Which AI SDK provider serves each authentication alias the agents use.
  aiProviders: {
    anthropic: "anthropic",
  },
  // Server-only config, read via ctx.config. The same values as the Tray project's
  // Configuration data.
  // The app's roles (role id -> name on the Helix project's Access Control tab). Give each person
  // one there after the first deploy; someone with no role can't use the app. Keep these ids: the
  // app and the Tray project both use them (functions/_shared/access.ts, withHelixRoles).
  roles: {
    ap_user: "AP user",
    manager: "Manager",
    rules_editor: "Rules editor",
    admin: "Admin",
  },
  config: {
    // Where the invoice files are: "sharepoint", or "netsuite" for the NetSuite File Cabinet.
    // The same as file_store in the Tray project's Configuration (install.mjs --file-store).
    fileStore: "sharepoint",
    // With fileStore "netsuite" the folder ids below are not read by the app (FIN-API uses the
    // Tray project's own); driveId and the folder ids may be left as they are.
    driveId: "<sharepoint_drive_id>",
    // The Invoice Archive folder (archive_folder_id): opening an archived invoice reads its file here.
    archiveFolderId: "<archive_folder_id>",
    inboxFolderId: "<inbox_folder_id>",
    // WIP and Processed: the invoice viewer reads only from the pipeline's folders.
    wipFolderId: "<wip_folder_id>",
    processedFolderId: "<processed_folder_id>",
    exceptionsFolderId: "<exceptions_folder_id>",
    evidenceFolderId: "<evidence_folder_id>",
    // The installer prints this: https://<tray project id>-api.trayapp.io/finance-api
    finApiUrl: "<FIN-API address>",
    // Optional: this app's Helix project id (for the members list) and its address (a link in alerts).
    // helixProjectId: "<helix project id>",
    // appUrl: "https://<helix project id>.helix-app.ai",
    // Optional: the Teams team and channel alerts are posted to (with the teams authentication).
    // alertsTeamId: "<team id>",
    // alertsChannelId: "<channel id>",
    // How long an open rejection may wait before it is an alert (default 3 days).
    // alertRejectionDays: 3,
  },
});
