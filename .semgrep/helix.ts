// Tests for the rules in helix.yml. Run: scripts/security/selftest.sh
//
// Semgrep's test format: a "ruleid: <rule>" comment means the next line must match
// that rule, and "ok: <rule>" means it must not. This file is excluded from the
// normal scan (.semgrepignore) because it is deliberately full of bad patterns.
import { exec, execSync } from "node:child_process";
import { sql } from "drizzle-orm";
import { defineFunction } from "@trayai/helix-sdk";

export const authed = defineFunction(async (ctx: any) => {
  // ruleid: helix-authed-request-to-user-controlled-url
  await ctx.http.authed("slack").get(ctx.input.url);

  // ruleid: helix-authed-request-to-user-controlled-url
  await ctx.http.authed("crm").post(`https://${ctx.input.host}/v1/accounts`, {});

  // ruleid: helix-authed-request-to-user-controlled-url
  await ctx.http.authed("crm").get(`${ctx.input.baseUrl}/v1/accounts`);

  const target = ctx.input.callbackUrl;
  // ruleid: helix-authed-request-to-user-controlled-url
  await ctx.http.authed("crm").put(target, {});

  // ok: helix-authed-request-to-user-controlled-url
  await ctx.http.authed("crm").get("https://api.crm.example.com/v1/accounts");

  // ok: helix-authed-request-to-user-controlled-url
  await ctx.http.authed("crm").get(`https://api.crm.example.com/v1/accounts/${ctx.input.accountId}`);

  // ok: helix-authed-request-to-user-controlled-url
  await ctx.http.authed("slack").get(`https://slack.com/api/conversations.info?channel=${ctx.input.channelId}`);

  // Unauthenticated requests carry no stored credential; other rules cover plain SSRF.
  // ok: helix-authed-request-to-user-controlled-url
  await fetch(ctx.input.url);
});

export const sqlRaw = defineFunction(async (ctx: any) => {
  const db = ctx.db();
  // ruleid: helix-sql-raw-with-request-input
  await db.execute(sql.raw(`select * from orders where customer = '${ctx.input.customer}'`));

  const q = "select * from orders where id = " + ctx.input.id;
  // ruleid: helix-sql-raw-with-request-input
  await db.execute(sql.raw(q));

  // ok: helix-sql-raw-with-request-input
  await db.execute(sql`select * from orders where customer = ${ctx.input.customer}`);

  // ok: helix-sql-raw-with-request-input
  await db.execute(sql.raw("select count(*) from orders"));
});

export const codeExec = defineFunction(async (ctx: any) => {
  // ruleid: helix-code-execution-with-request-input
  exec(`ping -c 1 ${ctx.input.host}`);

  // ruleid: helix-code-execution-with-request-input
  execSync("nslookup " + ctx.input.host);

  // ruleid: helix-code-execution-with-request-input
  eval(ctx.input.expression);

  // ruleid: helix-code-execution-with-request-input
  new Function("x", ctx.input.body);

  // ok: helix-code-execution-with-request-input
  exec("uptime");
});

// ruleid: helix-hardcoded-credential
const CRM_API_TOKEN = "not-a-real-token-only-for-tests";

// ruleid: helix-hardcoded-credential
let webhookSecret = "this-is-a-placeholder-value";

// Tray code stages are plain JavaScript and often use var.
// ruleid: helix-hardcoded-credential
var slackBotToken = "placeholder-value-for-tests";

// ok: helix-hardcoded-credential
const CRM_TOKEN_ALIAS = "crm";

// ok: helix-hardcoded-credential
const tokenHeaderName = "X-Api-Token";

// ok: helix-hardcoded-credential
const pageTitle = "Accounts and their owners";

export { CRM_API_TOKEN, webhookSecret };
