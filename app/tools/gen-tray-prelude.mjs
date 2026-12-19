#!/usr/bin/env node
/**
 * Generates the shared-rule blocks that go inside the Tray script steps, from
 * lib/validation.js.
 *
 *   node tools/gen-tray-prelude.mjs          # write build/tray/*.js
 *   node tools/gen-tray-prelude.mjs --check  # fail if the files on disk are stale
 *
 * WHY THIS EXISTS. Every rule the pipeline routes on is written twice: once in
 * lib/validation.js where it has tests, and once inside a Tray script step where it
 * actually runs. Nothing mechanically kept the two in step, and they drifted at least
 * twice — WF-B's re-read pass sat on a 0.75 confidence floor for several rounds after the
 * first pass moved to 0.85, and `classifyVariance` had to be changed in two places on the
 * same afternoon. Both were found by accident.
 *
 * A transcription step is the problem, so this removes it: the block to paste into a step
 * is produced from the tested source, verbatim.
 *
 * VERBATIM IS POSSIBLE BECAUSE THE TRAY RUNTIME IS MODERN. Every script in this build was
 * written in an ES5 style out of caution, which turns out to have been unnecessary — a
 * probe step confirmed arrow functions, template literals, classes, object rest/spread,
 * destructuring, Map, `**`, `padStart` and `flat` all run. So there is no transpilation
 * here, and that matters: a transpiler is another place the two copies could differ. What
 * is emitted is character-for-character what the tests exercise. (`process` is not exposed
 * — the sandbox has no Node globals — so nothing here may touch it.)
 *
 * WHAT THIS DOES NOT DO. It cannot verify what is *currently deployed*. The Tray Build API
 * needs a workspace token this machine does not hold for that workspace, so there
 * is no way to fetch the live scripts and diff them from here. The steps deployed today
 * were hand-transcribed and are verified behaviourally — by the corpus run and the routing
 * it produces — not textually. This closes the hole going forward rather than retroactively,
 * and saying otherwise would be the exact kind of claim this build keeps catching.
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const SOURCE = join(ROOT, 'lib', 'validation.js');
const OUT_DIR = join(ROOT, 'build', 'tray');

/**
 * Which rules each step needs. Only the entry points are listed — anything they call is
 * pulled in automatically, so adding a helper to a rule cannot leave a step short of it.
 *
 * The names are the steps as they exist in the Tray project, so a reader can go from a
 * bundle to the thing that runs it without guessing.
 */
const BUNDLES = {  'FIN-FILES': {
    what: 'The file store: a Graph request made in SharePoint, or the same done in the NetSuite File Cabinet',
    needs: ['fileStorePlan', 'fileStoreDecide', 'fileStoreWritten', 'fileStoreGot'],
  },
  'FIN-0.claim': {
    what: 'Which files to pick up from New Invoices, from the drive and folders in the Configuration data',
    needs: ['sharepointPlaces'],
  },
  'FIN-BACKFILL.parent': {
    what: 'Is the file looked up in the Processed folder named in the Configuration data',
    needs: ['sharepointPlaces'],
  },
  'WF-I.script-1': {
    what: 'Validate and route a vendor invoice — arithmetic, checksums, payable or not',
    needs: ['shapeInvoiceRecord', 'needsAmountsRetry', 'amountsGapHint', 'AMOUNT_FIELDS', 'withTextLayer', 'applyLearnedFixes'],
  },
  'WF-I.script-retry': {
    what: 'Keep a second, amounts-only read of an invoice when it reconciles',
    needs: ['mergeAmountsRetry', 'shapeInvoiceRecord', 'withTextLayer'],
  },
  'FIN-P.recheck': {
    what: 'After writing, hold this invoice if a copy was written first',
    needs: ['sharepointPlaces', 'recheckAfterWrite'],
  },
  'FIN-BACKFILL': {
    what: 'Re-check invoices already on file, as if the prior check and the approval limits had always existed',
    needs: ['sharepointPlaces', 'backfillPriorFindings', 'backfillApprovalLimits'],
  },
  'FIN-P.prior-findings': {
    what: 'Check an extracted invoice against what is already on file — duplicates, paid, bank change',
    needs: ['applyPriorFindings', 'applyNetsuiteFindings', 'applySeveralDocumentsFinding'],
  },
  'FIN-NSPAY': {
    what: 'Bring each NetSuite bill\'s status (and payment) back to its invoice',
    needs: ['netsuitePaymentUpdates', 'NETSUITE_PAYMENT_SQL'],
  },
  'FIN-NSIN': {
    what: 'Which NetSuite ticket PDFs to take into New Invoices, and the intake row for each',
    needs: ['netsuiteIntakeSql', 'netsuiteIntakePlan', 'netsuiteIntakeRow', 'suiteqlRows', 'netsuiteFileContent', 'NETSUITE_RESTLET_VERSION'],
  },
  'FIN-MAIL': {
    what: 'Which emails in the AP mailbox are new, what the model says each is, and where it and its PDFs go',
    needs: ['mailIntakeColumns', 'mailIntakePlan', 'mailClassifyBrief', 'mailClassifyResult', 'mailFilesToTake', 'mailIntakeRow', 'mailOutcome', 'mailFolderIn',
      'mailFolderLookup', 'mailWatchedFolder', 'mailFolderIds', 'graphBody'],
  },
  'FIN-API.files': {
    what: "The review app's files through FIN-FILES (SharePoint or the NetSuite File Cabinet)",
    needs: ['appFileFirst', 'appFileAfter', 'appFileReply'],
  },
  'FIN-API.emails': {
    what: 'The emails FIN-MAIL handled, for the review app',
    needs: ['mailIntakeColumns', 'mailIntakeList'],
  },
  'FIN-RETAIN': {
    what: 'Which settled invoice rows to archive after 90 days, and which archived rows are past seven years',
    needs: ['archivePlan', 'ARCHIVE_AFTER_DAYS'],
  },
  'FIN-REJECT.brief': {
    what: 'The brief for drafting a rejected invoice\'s follow-up (never bank details)',
    needs: ['invoiceRowFor', 'rejectionBrief'],
  },
  'FIN-REJECT.check': {
    what: 'Take the model\'s draft of a rejection follow-up apart, or say why there is none',
    needs: ['rejectionDraftCheck'],
  },
  'FIN-NS.queries': {
    what: 'What to ask NetSuite about an invoice: its purchase order and its vendor',
    needs: ['netsuiteQueries'],
  },
  'FIN-NSB.plan': {
    what: 'Find the approved invoice and work out the NetSuite vendor bill to post for it',
    needs: ['invoiceRowFor', 'netsuiteBillPlan'],
  },
  'FIN-NSB.outcome': {
    what: 'Record the NetSuite vendor bill made for an invoice, or why none was',
    needs: ['netsuiteBillOutcome', 'netsuiteAttachPlan'],
  },
  'FIN-NSB.attach': {
    what: 'Record attaching the invoice PDF to its NetSuite vendor bill',
    needs: ['netsuiteAttachEvent', 'NETSUITE_RESTLET_VERSION', 'netsuiteErrorText'],
  },
  'FIN-P.field-boxes': {
    what: 'Shape the extraction for the table, with where each field was printed',
    needs: ['sharepointPlaces', 'invoiceFieldBoxes', 'pageWords', 'fitFieldsToCell', 'evidenceRecord'],
  },
  'FIN-BOXES-ONE': {
    what: 'Add field boxes and page words to an invoice read before they were kept',
    needs: ['backfillFieldBoxes'],
  },
  'FIN-API.decide-plan': {
    what: 'Plan the write-back of a reviewer\'s decision, with the summary its corrections give',
    needs: ['sharepointPlaces', 'reviseAfterReview', 'fitFieldsToCell', 'readApprovalPolicy', 'readApprovalLimits', 'limitsWithRules', 'RULE_SOFTENABLE', 'roleOf', 'gateFindings', 'decisionGate', 'rejectionRecord', 'mayResolveRejection', 'REJECT_MIN_NOTE'],
  },
  'FIN-API.reread-decide': {
    what: 'Read an invoice again, start a failed file again, or refuse, from the invoice rows and the invoice log',
    needs: ['sharepointPlaces', 'rereadDecide'],
  },
  'FIN-API.read-action': {
    what: 'Read which versions of the approval policy and the field settings are in force, and plan new ones an admin saves',
    needs: ['readPolicyVersions', 'planPolicySave', 'policyView', 'readApprovalLimits',
      'readFieldSettings', 'planFieldSettingsSave', 'fieldSettingsView', 'settingsRules', 'rereadRequest', 'verifySignedRequest', 'withHelixRoles'],
  },
  'WF-I.script-2': {
    what: 'Check the field settings admins saved, and tell the model about their fields',
    needs: ['readFieldSettings', 'fieldsPromptBlock', 'promptSafeName'],
  },
  'FIN-REREAD-ONE.prepare': {
    what: 'The transcript and page words of an invoice on file, from its Evidence',
    needs: ['transcriptFromWords', 'evidenceFromWords'],
  },
  'FIN-REREAD-ONE.merge': {
    what: 'Add what today\'s extraction reads to an invoice on file, without changing what was decided',
    needs: ['invoiceFieldBoxes', 'refreshFromReread', 'fitFieldsToCell', 'rereadReplacePlan'],
  },
  'FIN-REREAD-ONE.netsuite': {
    what: 'After reading an invoice again, check its vendor and PO against NetSuite again',
    needs: ['rereadNetsuite'],
  },
  'FIN-REREAD': {
    what: 'Pick the invoices on file not yet brought up to today\'s fields',
    needs: ['rowsNeedingReread'],
  },
  'FIN-BOXES': {
    what: 'Pick the invoices on file that have no field boxes yet',
    needs: ['rowsNeedingBoxes'],
  },
  'FIN-P.vendor-memory': {
    what: 'What reviewers corrected, per vendor: notes for the prompt, the fixes to apply, and a worked example to show',
    needs: ['vendorMemory', 'learnedFixes', 'workedExampleFor'],
  },
  'FIN-P.worked-example': {
    what: 'The earlier invoice shown to the model as a worked example, as prompt text',
    needs: ['workedExampleText'],
  },
  'FIN-LIST.page-rows': {
    what: 'One page of the invoices on file, trimmed to what the checks and the learning need',
    needs: ['listedRow'],
  },
  'FIN-P.text-layer': {
    what: 'Correct the recogniser\'s words from the PDF\'s own text layer',
    needs: ['correctFromTextLayer', 'textLayerFor', 'firstDocumentOnly'],
  },
};

/* ---- Slicing the source ------------------------------------------------- */

/**
 * Every top-level declaration in the source, as { name, text }, where `text` includes the
 * doc comment above it. Brace-matched rather than regex-terminated, because a regex that
 * stops at the first `}` truncates every function with a nested block in it — which is all
 * of the interesting ones.
 */
function parseDeclarations(src) {
  const lines = src.split('\n');
  const decls = new Map();
  const order = [];

  for (let i = 0; i < lines.length; i++) {
    // `var` and `let` as well as `const`, because the source uses all three — the section
    // heading patterns and the duplicate-page threshold are `var`, and a parser that only
    // knew about `const` silently left them out of every bundle that needed them. Which is
    // exactly what the generated blocks then did: parsed cleanly, threw ReferenceError on
    // the first call. Caught by the behavioural tests rather than by reading the output,
    // which is the whole argument for having them.
    const fn = /^function\s+([A-Za-z_$][\w$]*)\s*\(/.exec(lines[i]);
    const con = /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/.exec(lines[i]);
    if (!fn && !con) continue;

    const name = (fn || con)[1];

    // Walk back over the doc comment and any single-line comments attached to it.
    let start = i;
    while (start > 0) {
      const prev = lines[start - 1].trim();
      if (prev.endsWith('*/')) {
        let j = start - 1;
        while (j > 0 && !lines[j].trim().startsWith('/*')) j--;
        start = j;
        continue;
      }
      if (prev.startsWith('//')) { start -= 1; continue; }
      break;
    }

    // Walk forward to the end of the declaration, ignoring brackets inside strings,
    // template literals, regexes and comments.
    const end = endOfDeclaration(lines, i, !!fn);
    decls.set(name, { name, text: lines.slice(start, end + 1).join('\n') });
    order.push(name);
    i = end;
  }
  return { decls, order };
}

/**
 * The last line of a declaration.
 *
 * A FUNCTION ends where its body's braces balance. AN ASSIGNMENT ends at its semicolon,
 * and those are not the same rule — which cost a bug worth keeping the note for. US_STATES
 * is written as a parenthesised string concatenation followed by `.split(' ')` on the next
 * line, so its brackets balance one line BEFORE the statement ends. Stopping on balance
 * dropped the `.split(' ')` and emitted the states as a string rather than an array. It
 * parsed, and it worked for every input except the empty one: `''.indexOf('')` is 0, so a
 * blank state validated as real. That is the shape of every bad bug in this build — a
 * plausible answer to the input nobody tests.
 */
function endOfDeclaration(lines, startLine, isFunction) {
  let depth = 0, opened = false;
  for (let i = startLine; i < lines.length; i++) {
    const stripped = stripLiterals(lines[i]);
    for (const ch of stripped) {
      if (isFunction) {
        // Only braces matter: a function ends with its body.
        if (ch === '{') { depth++; opened = true; }
        else if (ch === '}') {
          depth--;
          if (opened && depth === 0) return i;
        }
      } else {
        if (ch === '{' || ch === '(' || ch === '[') depth++;
        else if (ch === '}' || ch === ')' || ch === ']') depth--;
        else if (ch === ';' && depth <= 0) return i;
      }
    }
  }
  return lines.length - 1;
}

/** Blank out string/template/regex contents and comments so brace counting is honest. */
function stripLiterals(line) {
  let out = '';
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === '/' && line[i + 1] === '/') break;                 // line comment
    if (ch === '/' && line[i + 1] === '*') {                      // block comment (one line)
      const close = line.indexOf('*/', i + 2);
      if (close === -1) break;
      i = close + 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      i++;
      while (i < line.length && line[i] !== quote) {
        if (line[i] === '\\') i++;
        i++;
      }
      i++;
      out += '""';
      continue;
    }
    if (ch === '/' && /[=(,:[!&|?{;]\s*$/.test(out)) {            // regex literal
      i++;
      while (i < line.length && line[i] !== '/') {
        if (line[i] === '\\') i++;
        if (line[i] === '[') { while (i < line.length && line[i] !== ']') i++; }
        i++;
      }
      i++;
      out += '//';
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * The transitive closure of what a set of names needs, in source order.
 *
 * Dependencies are found by scanning each declaration's own text for the other declared
 * names. Crude, and deliberately biased toward over-inclusion: a name mentioned only in a
 * comment pulls its declaration in too. An unused helper in a step is dead weight; a
 * missing one is a step that throws at runtime on a document nobody tested.
 */
function closure(names, decls, order) {
  const wanted = new Set();
  const queue = [...names];

  while (queue.length) {
    const name = queue.shift();
    if (wanted.has(name)) continue;
    const decl = decls.get(name);
    if (!decl) throw new Error(`lib/validation.js has no declaration named "${name}"`);
    wanted.add(name);
    for (const other of decls.keys()) {
      if (other === name || wanted.has(other)) continue;
      if (new RegExp(`\\b${other.replace(/\$/g, '\\$')}\\b`).test(decl.text)) queue.push(other);
    }
  }
  return order.filter((n) => wanted.has(n));
}

/* ---- Emitting ----------------------------------------------------------- */

function header(id, what, names) {
  return [
    '/* ===================================================================',
    ` * GENERATED — do not edit here. Paste into ${id}.`,
    ' *',
    ` * ${what}`,
    ' *',
    ' * Source: lib/validation.js, where these have tests. Regenerate with',
    ' *   node tools/gen-tray-prelude.mjs',
    ' *',
    ' * Editing this block inside the Tray step is how the two copies drift, which has',
    ' * already happened twice in this build and both times was found by accident. Change',
    ' * the rule in lib/validation.js, run the tests, regenerate, paste.',
    ' *',
    ` * Included: ${names.join(', ')}`,
    ' * =================================================================== */',
    '',
  ].join('\n');
}

export function generate() {
  const src = readFileSync(SOURCE, 'utf8');
  const { decls, order } = parseDeclarations(src);
  const files = {};

  for (const [id, spec] of Object.entries(BUNDLES)) {
    const names = closure(spec.needs, decls, order);
    const body = names.map((n) => decls.get(n).text).join('\n\n');
    files[`${id}.js`] = `${header(id, spec.what, names)}${body}\n`;
  }
  return files;
}

function main() {
  const check = process.argv.includes('--check');
  const files = generate();

  if (!check) mkdirSync(OUT_DIR, { recursive: true });

  let stale = [];
  for (const [name, content] of Object.entries(files)) {
    const path = join(OUT_DIR, name);
    if (check) {
      const current = existsSync(path) ? readFileSync(path, 'utf8') : null;
      if (current !== content) stale.push(name);
    } else {
      writeFileSync(path, content);
      const lines = content.split('\n').length;
      console.log(`  ${name.padEnd(20)} ${String(lines).padStart(4)} lines`);
    }
  }

  if (check) {
    if (stale.length) {
      console.error(`Stale generated blocks: ${stale.join(', ')}`);
      console.error('Run: node tools/gen-tray-prelude.mjs');
      process.exit(1);
    }
    console.log(`${Object.keys(files).length} generated blocks are up to date.`);
    return;
  }
  console.log(`\n${Object.keys(files).length} blocks written to build/tray/`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
