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
    sharepoint: "<sharepoint authentication id>",
    // FIN-API is an API Management operation in the Tray project; this is an HTTP Bearer
    // Token authentication holding that project's API client token. The platform adds it per call.
    finapi: "<finapi bearer token authentication id>",
    // An Anthropic authentication for the Ask Tray assistant (functions/_agents/). Optional:
    // remove this, aiProviders and the Assistant if you don't want it.
    anthropic: "<anthropic authentication id>",
  },
  // Which AI SDK provider serves each authentication alias the agents use.
  aiProviders: {
    anthropic: "anthropic",
  },
  // Server-only config, read via ctx.config. The same values as the Tray project's
  // Configuration data.
  config: {
    driveId: "<sharepoint_drive_id>",
    inboxFolderId: "<inbox_folder_id>",
    wipFolderId: "<wip_folder_id>",
    processedFolderId: "<processed_folder_id>",
    exceptionsFolderId: "<exceptions_folder_id>",
    evidenceFolderId: "<evidence_folder_id>",
    // The installer prints this: https://<tray project id>-api.trayapp.io/finance-api
    finApiUrl: "<FIN-API address>",
  },
});
