#!/usr/bin/env node
// Installs the invoice-processing Tray project into your workspace.
//
//   TRAY_API_TOKEN=... node tray/install.mjs --workspace <id> --project <id> \
//     --sharepoint-auth <id> --netsuite-auth <id> --netsuite-soap-auth <id> \
//     --outlook-auth <id> --config tray/config.json [--region us1]
//
// Files in the NetSuite File Cabinet instead of SharePoint (no SharePoint needed):
//
//   TRAY_API_TOKEN=... node tray/install.mjs --workspace <id> --project <id> --file-store netsuite \
//     --netsuite-auth <id> --netsuite-soap-auth <id> [--outlook-auth <id>] --config tray/config.json
//
// With --file-store netsuite the *_folder_id values in the config are File Cabinet folder internal
// ids, sharepoint_drive_id may stay empty, and the SharePoint-only workflows (FIN-HOOK,
// FIN-RENEW) are imported but never used.
//
// The NetSuite authentications: a NetSuite (REST, token-based) one for the PO and vendor checks,
// the vendor bill and its payment status; a NetSuite (SOAP web services) one, on the same account,
// for taking invoice PDFs off NetSuite tickets (FIN-NSIN). The Microsoft Outlook one reads the AP
// mailbox (FIN-MAIL).
//
// Tray's project import brings the workflows and their Configuration data, but not the
// data tables: the workflows would still point at tables in our workspace. So this script
// creates the data tables in your project first, rewrites every table and column id in the
// export to yours, then imports. Run it against an empty project. Running it again on the
// same project reuses the tables it made and re-imports over the workflows.
//
// Needs Node 22 or later and nothing else.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const token = process.env.TRAY_API_TOKEN;
const region = args.region ?? "us1";
const API = { us1: "https://api.tray.io", eu1: "https://api.eu1.tray.io", ap1: "https://api.ap1.tray.io", ap2: "https://api.ap2.tray.io" }[region];
const APP_DOMAIN = { us1: "trayapp.io", eu1: "eu1.trayapp.io", ap1: "ap1.trayapp.io", ap2: "ap2.trayapp.io" }[region];

function fail(msg) { console.error(`\n✗ ${msg}`); process.exit(1); }
if (!token) fail("Set TRAY_API_TOKEN to an API user token for the workspace (Tray: Settings → API users).");
if (!API) fail(`Unknown --region ${region}. Use us1, eu1, ap1 or ap2.`);
const store = String(args["file-store"] ?? "sharepoint").toLowerCase();
if (!["sharepoint", "netsuite"].includes(store)) fail(`--file-store is sharepoint or netsuite, not ${store}.`);
for (const k of ["workspace", "project", "config", ...(store === "sharepoint" ? ["sharepoint-auth"] : ["netsuite-soap-auth", "netsuite-auth"])]) if (!args[k]) fail(`Missing --${k}.`);

const exportJson = JSON.parse(readFileSync(join(here, "invoice-processing.project.json"), "utf8"));
const config = JSON.parse(readFileSync(args.config, "utf8"));
config.file_store = store;
// The workflows address files Graph-style (/drives/<drive>/items/<folder>...) in both stores; in
// the File Cabinet the drive part is only a placeholder.
if (store === "netsuite" && !String(config.sharepoint_drive_id ?? "").trim()) config.sharepoint_drive_id = "netsuite";

// Every key the export declares must be present; these must also be filled in.
const REQUIRED = ["sharepoint_drive_id", "inbox_folder_id", "wip_folder_id", "processed_folder_id",
  "exceptions_folder_id", "evidence_folder_id", "own_company_names", "auto_approve_limit"];
const declared = Object.keys(exportJson.projects[0].config);
if (store === "netsuite") {
  const notIds = ["inbox_folder_id", "wip_folder_id", "processed_folder_id", "exceptions_folder_id", "evidence_folder_id", "archive_folder_id"]
    .filter((k) => !/^\d+$/.test(String(config[k] ?? "").trim()));
  if (notIds.length) fail(`With --file-store netsuite these must be File Cabinet folder internal ids (numbers): ${notIds.join(", ")}`);
}
const missing = declared.filter((k) => !(k in config)).concat(REQUIRED.filter((k) => !String(config[k] ?? "").trim()));
if (missing.length) fail(`${args.config} needs a value for: ${[...new Set(missing)].join(", ")}`);
const extra = Object.keys(config).filter((k) => !declared.includes(k));
if (extra.length) fail(`${args.config} has keys the project doesn't use: ${extra.join(", ")}`);

async function call(method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, ok: res.ok, data };
}

const ws = args.workspace, pid = args.project;
const tablesPath = `/internal/v1/workspaces/${ws}/projects/${pid}/datatables`;

console.log("Checking the project…");
const existing = await call("GET", `${tablesPath}?orderBy=name&first=999`);
if (!existing.ok) fail(`Could not read the project's data tables (HTTP ${existing.status}). Check the token, --workspace and --project.`);

// 1. Data tables: reuse one with the same name, else create it with as many columns as ours.
let text = JSON.stringify(exportJson);
for (const table of exportJson.data_tables) {
  let target = existing.data.elements.find((t) => t.name === table.name && !t.archived);
  if (target) {
    console.log(`  data table ${table.name}: using the one already in the project`);
  } else {
    const made = await call("POST", tablesPath, { name: table.name, description: table.description ?? "", columnCount: table.columns.length });
    if (!made.ok) fail(`Could not create data table ${table.name} (HTTP ${made.status}): ${JSON.stringify(made.data)}`);
    target = made.data;
    console.log(`  data table ${table.name}: created`);
  }
  text = text.split(table.id).join(target.id);
  for (const col of table.columns) {
    const mine = target.columns.find((c) => c.name === col.name && !c.archived);
    if (!mine) fail(`Data table ${table.name} in your project has no column "${col.name}". Delete the table and run again.`);
    text = text.split(col.id).join(mine.id);
  }
}
const rewired = JSON.parse(text);
rewired.data_tables = [];

// 2. Import, with your SharePoint authentication and configuration.
console.log("Importing the workflows…");
const need = await call("POST", `/v1/projects/${pid}/imports/requirements`, { exportedProjectJson: rewired, connectorMapping: [], serviceMapping: [] });
if (!need.ok) fail(`Tray refused the import file (HTTP ${need.status}): ${JSON.stringify(need.data)}`);
// Which argument answers each authentication the import asks for. Both NetSuite connectors use
// the "netsuite" service; the SOAP one is the older service version (below 5).
const authArg = (r) => r.service.name === "sharepoint" ? "sharepoint-auth"
  : r.service.name === "microsoft-outlook" ? "outlook-auth"
  : r.service.name === "netsuite" ? (Number(r.service.version) < 5 ? "netsuite-soap-auth" : "netsuite-auth") : null;
const authResolution = need.data.authenticationsRequirements.map((r) => {
  const arg = authArg(r);
  if (!arg) fail(`The import asks for a ${r.service.name} authentication, which this script doesn't know about.`);
  // Files in NetSuite: the SharePoint steps are never run, so they are left without one.
  if (arg === "sharepoint-auth" && store === "netsuite" && !args[arg]) return null;
  if (!args[arg]) fail(`The import needs a ${r.service.name} authentication: pass --${arg} <id>.`);
  return { authExportId: r.authExportId, authenticationId: args[arg] };
}).filter(Boolean);
const imported = await call("POST", `/v1/projects/${pid}/imports`, {
  exportedProjectJson: rewired, authenticationResolution: authResolution, configOverride: config, connectorMapping: [], serviceMapping: [],
});
if (!imported.ok) fail(`Import failed (HTTP ${imported.status}): ${JSON.stringify(imported.data)}`);
const made = [...imported.data.projectImpact.workflows.created, ...(imported.data.projectImpact.workflows.updated ?? [])];
for (const w of made) console.log(`  ${w.name}`);
const finApi = made.find((w) => w.name.includes("(FIN-API)"));
const finHook = made.find((w) => w.name.includes("(FIN-HOOK)"));

// 3. The API operation the review app calls. Tray has no public API for this, so it may be
// refused; the README says how to add it by hand.
console.log("Adding the financeapi API operation…");
const apim = exportJson.apim_operations[0];
const ops = await call("GET", `/private/v1/projects/${pid}/api/operations`);
const have = ops.ok && JSON.stringify(ops.data).includes(`"${apim.path}"`);
let apimOk = have;
if (!have && finApi) {
  const op = await call("POST", `/private/v1/projects/${pid}/api/operations`, {
    name: apim.name, description: apim.description, workflowId: finApi.id, method: apim.method, path: apim.path,
    enabled: true, isPublic: false, isConnectorOperation: false,
  });
  apimOk = op.ok;
  if (!op.ok) console.log(`  not added (HTTP ${op.status}); add it by hand, see README step 3`);
}
if (apimOk) console.log(`  ${apim.method} ${apim.path} → ${finApi?.name}`);

console.log(`
✓ Installed.

Next (README steps 4–7):
  - Project → Access control: create an API client and copy its token. The review app sends it.
  - Switch on "Invoices - Hourly inbox check (FIN-SCHED)" and "Invoices - Review app connection (FIN-API)".
  - FIN-API address for the review app's finApiUrl:
      https://${pid}-api.${APP_DOMAIN}${apim.path}
${store === "netsuite"
    ? "  - New invoices are picked up by the hourly check (FIN-SCHED), and at once after an upload in the app.\n  - In the review app's helix.config.ts set fileStore: \"netsuite\"."
    : `  - Optional instant pickup: point a Microsoft Graph subscription at FIN-HOOK${finHook ? ` (${finHook.id})` : ""}.`}
`);
