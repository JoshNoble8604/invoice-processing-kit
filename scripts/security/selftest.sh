#!/usr/bin/env bash
# Tests the scan itself: the Helix and Tray Semgrep rules (.semgrep/*.yml against the
# annotated examples in .semgrep/*.ts), the pass/block logic in gate.py, and that the
# real scan blocks an unsafe Tray workflow and an unsafe GitHub Actions workflow.
# Runs in CI on every pull request, so a change that weakens the rules or the policy
# fails before it can merge.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
export PATH="$ROOT/.security-tools/semgrep-venv/bin:$PATH"
export SEMGREP_SEND_METRICS=off SEMGREP_ENABLE_VERSION_CHECK=0

command -v semgrep >/dev/null || { echo "Run scripts/security/install-tools.sh semgrep first." >&2; exit 2; }

echo "▶ Helix and Tray Semgrep rules"
for rules in .semgrep/*.yml; do
  tests="${rules%.yml}.ts"
  [[ -f "$tests" ]] || { echo "No tests for $rules (expected $tests)." >&2; exit 1; }
  semgrep --test --metrics=off --config "$rules" "$tests"
done

echo
echo "▶ Gate policy"
python3 -m unittest discover -s scripts/security/tests

# The deploy-time secrets scan must judge what is being deployed (commits reachable
# from HEAD), not every branch in the clone: a secret on an unmerged branch must not
# block a clean main, and must still block when that branch is the one deployed.
echo
echo "▶ Secrets scan scope"
[[ -x .security-tools/bin/gitleaks ]] || { echo "Run scripts/security/install-tools.sh gitleaks first." >&2; exit 2; }
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/repo/scripts" "$tmp/repo/.security-tools"
cp -R scripts/security "$tmp/repo/scripts/"
cp .gitleaks.toml "$tmp/repo/"
ln -s "$ROOT/.security-tools/bin" "$tmp/repo/.security-tools/bin"
(
  cd "$tmp/repo"
  export GIT_AUTHOR_NAME=selftest GIT_AUTHOR_EMAIL=selftest@example.invalid
  export GIT_COMMITTER_NAME=selftest GIT_COMMITTER_EMAIL=selftest@example.invalid
  printf '.security-tools/\nsecurity-reports/\n' > .gitignore
  git init --quiet -b main
  git add -A && git commit --quiet -m clean
  git switch --quiet -c leaky
  # Random each run, in GitHub's token format so gitleaks' github-pat rule always matches.
  # Not a real credential. (A plain random string sometimes spells one of the generic
  # rule's stopwords and is skipped: about 3 runs in 100 failed that way.)
  printf 'export const SELFTEST_API_TOKEN = "ghp_%s";\n' "$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 36 || true)" > leak.ts
  git add leak.ts && git commit --quiet -m leak
  git switch --quiet main
  rc=0; SECRETS_SCOPE=history scripts/security/scan.sh secrets >/dev/null 2>&1 || rc=$?
  [[ $rc -eq 0 ]] || { echo "FAIL: a secret on another branch blocked a clean main (exit $rc)" >&2; exit 1; }
  git switch --quiet leaky
  rc=0; SECRETS_SCOPE=history scripts/security/scan.sh secrets >/dev/null 2>&1 || rc=$?
  [[ $rc -eq 1 ]] || { echo "FAIL: a secret in the deployed history was not blocked (exit $rc)" >&2; exit 1; }
)
echo "ok: other branches ignored, deployed history blocked"

# The code and workflows scans must catch unsafe Tray workflows (a code stage that runs
# its input as code; a step that sends its authentication to an address from the
# trigger) and unsafe GitHub Actions workflows, through the real scan.sh, not just in
# unit tests: a broken extraction would otherwise look like a clean scan.
echo
echo "▶ Workflow scans block unsafe workflows"
for t in semgrep-venv semgrep-rules zizmor-venv; do
  [[ -e .security-tools/$t ]] || { echo "Run scripts/security/install-tools.sh first (.security-tools/$t missing)." >&2; exit 2; }
done
wf="$(mktemp -d)"
trap 'rm -rf "$tmp" "$wf"' EXIT
mkdir -p "$wf/scripts" "$wf/.security-tools" "$wf/.github/workflows"
cp -R scripts/security "$wf/scripts/"
cp -R .semgrep .semgrepignore "$wf/"
for t in bin semgrep-venv semgrep-rules zizmor-venv; do ln -s "$ROOT/.security-tools/$t" "$wf/.security-tools/$t"; done
cat > "$wf/.github/workflows/ok.yml" <<'YML'
name: ok
on: push
permissions: {}
jobs:
  build:
    runs-on: ubuntu-24.04
    steps:
      - run: echo ok
YML
expect() { # expect <exit code> <scan> <what>
  local rc=0
  (cd "$wf" && scripts/security/scan.sh "$2" >"$wf/out.txt" 2>&1) || rc=$?
  if [[ $rc -ne $1 ]]; then cat "$wf/out.txt" >&2; echo "FAIL: $3 (scan $2 exited $rc, expected $1)" >&2; exit 1; fi
  echo "ok: $3"
}
tray_wf() { # tray_wf <folder> <steps JSON>
  mkdir -p "$wf/tray/projects/p/workflows/$1"
  printf '{"id":"w","title":"%s","steps":%s,"steps_structure":[],"settings":{"config":{}}}\n' "$1" "$2" \
    > "$wf/tray/projects/p/workflows/$1/workflow.json"
}
expect 0 code "clean repository passes the code scan"
expect 0 workflows "clean repository passes the workflows scan"

tray_wf x--runs-input '{"script-1":{"title":"Run the rule","connector":{"name":"script","version":"3.4"},"operation":"execute","properties":{"script":{"type":"string","value":"exports.step = function (input) {\n  return eval(input.rule);\n};\n"}}}}'
expect 1 code "a Tray code stage that runs its input as code blocks"
grep -q "runs-input → script-1" "$wf/out.txt" || { cat "$wf/out.txt" >&2; echo "FAIL: the finding does not name the workflow and step" >&2; exit 1; }
rm -rf "$wf/tray"

tray_wf x--open-redirect '{"http-client-1":{"title":"Call back","connector":{"name":"http-client","version":"5.0"},"operation":"get_request","properties":{"url":{"type":"jsonpath","value":"$.steps.trigger.body.callback"}}}}'
expect 1 workflows "a Tray step sending its request to an address from the trigger blocks"
rm -rf "$wf/tray"

cat > "$wf/.github/workflows/bad.yml" <<'YML'
name: bad
on: issues
permissions: {}
jobs:
  greet:
    runs-on: ubuntu-24.04
    steps:
      - run: echo "${{ github.event.issue.title }}"
YML
expect 1 workflows "a GitHub Actions workflow with template injection blocks"

# The scanners' own dependencies are not deployed with the app, so the deploy gate
# skips them. Report their advisories here (informational, never blocking) so they
# stay visible: act on them when a newer Semgrep release relaxes its pins.
echo
echo "▶ Scanner toolchain advisories (informational)"
if [[ -x .security-tools/bin/osv-scanner ]]; then
  mkdir -p security-reports
  .security-tools/bin/osv-scanner scan source -L scripts/security/semgrep-requirements.txt \
    --format json --output-file security-reports/toolchain-osv.json >/dev/null 2>&1 || true
  GATE_INFORMATIONAL=1 python3 scripts/security/gate.py dependencies security-reports/toolchain-osv.json
else
  echo "osv-scanner not installed; skipped."
fi
