#!/usr/bin/env bash
# Runs the pre-deploy security scan. The same script runs in GitHub Actions and on a
# developer's laptop, so "it passed locally" means the pipeline will agree.
#
#   scripts/security/scan.sh                 # all four scans
#   scripts/security/scan.sh secrets         # one of: secrets | dependencies | code | workflows
#
#   code       the app, and the code stages (script steps) inside exported Tray
#              workflows (workflow.json), with the same rules
#   workflows  how GitHub Actions workflows (zizmor) and exported Tray workflows
#              (scripts/security/tray_workflows.py) are set up
#
# Reports (JSON and SARIF) are written to security-reports/. Exit status is 0 when
# nothing blocks, 1 when something does, 2 when a scanner is missing, is the wrong
# version, or failed (treat 2 as blocked).
#
# Where the secrets scan looks (SECRETS_SCOPE):
#   tree     the files as they are now, including uncommitted changes (default)
#   history  every commit reachable from HEAD (what the deploy pipeline uses)
#   range    only the commits in GITLEAKS_LOG_OPTS, e.g. "origin/main..HEAD" (pull requests)
#
# Run scripts/security/install-tools.sh first. This script only uses the pinned
# scanners it installs in .security-tools/, never another copy found on PATH.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT" || exit 2
# shellcheck source=versions.env
source "$ROOT/scripts/security/versions.env"
TOOLS="$ROOT/.security-tools"
# The Semgrep virtual environment goes first: Semgrep's launcher finds its engine on
# PATH, so another Semgrep installed on the machine would otherwise be used instead.
export PATH="$TOOLS/semgrep-venv/bin:$TOOLS/zizmor-venv/bin:$TOOLS/bin:$PATH"
# Semgrep: no usage metrics and no version check, so a scan makes no calls to
# semgrep.dev and its result depends only on the pinned engine and rules.
export SEMGREP_SEND_METRICS=off SEMGREP_ENABLE_VERSION_CHECK=0
OUT="$ROOT/security-reports"
mkdir -p "$OUT"
GATE=(python3 "$ROOT/scripts/security/gate.py")

# Pinned semgrep-rules security rules, plus this repo's Helix and Tray rules in .semgrep/.
read -r -a SEMGREP_CONFIGS <<<"${SEMGREP_CONFIGS:-.security-tools/semgrep-rules .semgrep}"
TRAY=(python3 "$ROOT/scripts/security/tray_workflows.py")

# require <command> <pinned version> <actual version>
require() {
  if ! command -v "$1" >/dev/null; then
    echo "$1 is not installed. Run scripts/security/install-tools.sh first." >&2
    return 2
  fi
  if [[ "$3" != "$2" ]]; then
    echo "$1 is version '${3:-unknown}' but versions.env pins $2. Run scripts/security/install-tools.sh." >&2
    return 2
  fi
}

scan_secrets() {
  require gitleaks "$GITLEAKS_VERSION" "$(gitleaks version 2>/dev/null)" || return 2
  local scope="${SECRETS_SCOPE:-tree}" args=()
  case "$scope" in
    tree) args=(dir .) ;;
    # Only commits reachable from HEAD, i.e. what is being deployed. Without
    # --log-opts gitleaks scans every ref (git log --all), so a secret on an unmerged
    # branch would block deploys of a clean main; pull requests catch those instead.
    history) args=(git . --log-opts=HEAD) ;;
    range)
      [[ -n "${GITLEAKS_LOG_OPTS:-}" ]] || { echo "SECRETS_SCOPE=range needs GITLEAKS_LOG_OPTS" >&2; return 2; }
      args=(git . "--log-opts=$GITLEAKS_LOG_OPTS") ;;
    *) echo "Unknown SECRETS_SCOPE '$scope'" >&2; return 2 ;;
  esac
  # Findings recorded in the baseline (when adopting the scan on an existing
  # repository) are not reported again; see docs/ADOPTING.md.
  [[ -f .gitleaks-baseline.json ]] && args+=(--baseline-path .gitleaks-baseline.json)
  echo "▶ Secrets: gitleaks $GITLEAKS_VERSION ($scope)"
  # --exit-code 0: gitleaks only writes the report; gate.py makes the decision.
  gitleaks "${args[@]}" --config .gitleaks.toml --redact --no-banner --log-level error \
    --exit-code 0 --report-format json --report-path "$OUT/gitleaks.json" || return 2
  gitleaks "${args[@]}" --config .gitleaks.toml --redact --no-banner --log-level error \
    --exit-code 0 --report-format sarif --report-path "$OUT/gitleaks.sarif" >/dev/null 2>&1
  "${GATE[@]}" secrets "$OUT/gitleaks.json"
}

scan_dependencies() {
  require osv-scanner "$OSV_SCANNER_VERSION" \
    "$(osv-scanner --version 2>/dev/null | sed -n 's/^osv-scanner version: //p')" || return 2
  echo "▶ Dependencies: osv-scanner $OSV_SCANNER_VERSION"
  # Recursive, honouring .gitignore, so node_modules/ is skipped and every
  # package-lock.json in the repo is checked. osv-scanner.toml holds accepted risks; it is
  # passed explicitly so it covers every lockfile (console/ included), not only the root one
  # (osv-scanner otherwise reads a config from each lockfile's own folder).
  # scripts/security/ is excluded: its lockfile is the scanners' own tooling, which is
  # not deployed with the app. selftest.sh reports that tooling's advisories instead.
  local osv_args=(scan source -r . --config osv-scanner.toml --x-exclude scripts/security)
  osv-scanner "${osv_args[@]}" --format json --output-file "$OUT/osv.json" >/dev/null 2>"$OUT/osv.log"
  local rc=$?
  # 0 = clean, 1 = vulnerabilities found; anything else means the scan did not run.
  if [[ $rc -ne 0 && $rc -ne 1 ]]; then
    cat "$OUT/osv.log" >&2
    echo "osv-scanner failed (exit $rc)" >&2
    return 2
  fi
  osv-scanner "${osv_args[@]}" --format sarif --output-file "$OUT/osv.sarif" >/dev/null 2>&1
  "${GATE[@]}" dependencies "$OUT/osv.json"
}

scan_code() {
  require semgrep "$SEMGREP_VERSION" "$(semgrep --version 2>/dev/null | tail -1)" || return 2
  local cfg=() c
  for c in "${SEMGREP_CONFIGS[@]}"; do
    [[ -e "$c" || "$c" == p/* || "$c" == r/* ]] || { echo "Semgrep rules not found at $c. Run scripts/security/install-tools.sh." >&2; return 2; }
    cfg+=(--config "$c")
  done
  echo "▶ Code: semgrep $SEMGREP_VERSION (${SEMGREP_CONFIGS[*]})"
  semgrep scan "${cfg[@]}" --metrics=off --disable-version-check --quiet \
    --json-output="$OUT/semgrep.json" --sarif-output="$OUT/semgrep.sarif" . >/dev/null 2>"$OUT/semgrep.log"
  local rc=$?
  # semgrep exits 0 whether or not it found anything (no --error); non-zero = it failed.
  if [[ $rc -ne 0 ]]; then
    cat "$OUT/semgrep.log" >&2
    echo "semgrep failed (exit $rc)" >&2
    return 2
  fi

  # Tray code stages live as text inside workflow.json. Extract them to a folder
  # outside the repository (inside it, .semgrepignore and .gitignore would hide them),
  # scan them with the same rules, then add the findings to the same report, pointed
  # back at the workflow and step.
  local stages; stages="$(mktemp -d)"
  "${TRAY[@]}" extract "$stages" || { rm -rf "$stages"; echo "Could not read the Tray workflow exports" >&2; return 2; }
  if [[ -n "$(find "$stages/code" -name '*.js' -print -quit)" ]]; then
    local abs=() c
    for c in "${cfg[@]}"; do
      if [[ "$c" == --config ]]; then abs+=("$c"); elif [[ -e "$c" ]]; then abs+=("$ROOT/$c"); else abs+=("$c"); fi
    done
    (cd "$stages/code" && semgrep scan "${abs[@]}" --metrics=off --disable-version-check --quiet \
      --json-output="$OUT/semgrep-tray-code.json" . >/dev/null 2>>"$OUT/semgrep.log")
    rc=$?
    if [[ $rc -ne 0 ]]; then
      cat "$OUT/semgrep.log" >&2
      rm -rf "$stages"
      echo "semgrep failed on the Tray code stages (exit $rc)" >&2
      return 2
    fi
    "${TRAY[@]}" merge "$OUT/semgrep.json" "$OUT/semgrep-tray-code.json" "$stages/index.json" || { rm -rf "$stages"; return 2; }
  fi
  rm -rf "$stages"
  "${GATE[@]}" code "$OUT/semgrep.json"
}

scan_workflows() {
  require zizmor "$ZIZMOR_VERSION" "$(zizmor --version 2>/dev/null | sed -n 's/^zizmor //p')" || return 2
  local status=0 rc

  echo "▶ GitHub Actions workflows: zizmor $ZIZMOR_VERSION"
  # --offline: no GitHub API calls, so the result depends only on the files and the
  # pinned zizmor. --no-exit-codes: exit 0 with findings; gate.py makes the decision.
  zizmor --offline --no-exit-codes --format json .github/ >"$OUT/zizmor.json" 2>"$OUT/zizmor.log"
  rc=$?
  if [[ $rc -ne 0 ]]; then
    cat "$OUT/zizmor.log" >&2
    echo "zizmor failed (exit $rc)" >&2
    status=2
  else
    zizmor --offline --no-exit-codes --format sarif .github/ >"$OUT/zizmor.sarif" 2>/dev/null
    "${GATE[@]}" actions "$OUT/zizmor.json"; rc=$?; ((rc > status)) && status=$rc
  fi

  echo
  echo "▶ Tray workflow setup"
  if "${TRAY[@]}" check "$OUT/tray-workflows.json"; then
    "${GATE[@]}" tray "$OUT/tray-workflows.json"; rc=$?; ((rc > status)) && status=$rc
  else
    echo "Could not check the Tray workflow exports" >&2
    status=2
  fi
  return $status
}

which="${1:-all}"
status=0
run() {
  "$1"
  local rc=$?
  ((rc > status)) && status=$rc
  echo
}
case "$which" in
  all) run scan_secrets; run scan_dependencies; run scan_code; run scan_workflows ;;
  secrets) run scan_secrets ;;
  dependencies) run scan_dependencies ;;
  code) run scan_code ;;
  workflows) run scan_workflows ;;
  *) echo "Unknown scan '$which' (use secrets, dependencies, code, workflows or all)" >&2; exit 2 ;;
esac

case $status in
  0) echo "Security scan passed." ;;
  1) echo "Security scan BLOCKED: fix the ❌ findings above before deploying." ;;
  *) echo "Security scan could not complete (a scanner is missing or failed); treat as blocked." ;;
esac
exit $status
