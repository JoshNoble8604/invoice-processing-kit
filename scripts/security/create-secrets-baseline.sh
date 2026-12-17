#!/usr/bin/env bash
# Records the secrets already in this repository's git history in
# .gitleaks-baseline.json, so adopting the scan on an existing repository does not
# block every deploy on findings from long ago. New secrets are still caught.
#
# Before running this, rotate every secret it finds: the baseline stops the scan from
# reporting them, it does not make them safe. See docs/ADOPTING.md.
#
# The baseline is written with --redact, so it holds file, line, commit and rule for
# each finding, never the secret itself, and is safe to commit.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
GITLEAKS="$ROOT/.security-tools/bin/gitleaks"
[[ -x "$GITLEAKS" ]] || { echo "Run scripts/security/install-tools.sh gitleaks first." >&2; exit 2; }

"$GITLEAKS" git . --config .gitleaks.toml --redact --no-banner --log-level error \
  --exit-code 0 --report-format json --report-path .gitleaks-baseline.json

count="$(python3 -c 'import json; print(len(json.load(open(".gitleaks-baseline.json"))))')"
echo "Recorded $count finding(s) in .gitleaks-baseline.json:"
python3 - <<'EOF'
import json
for f in json.load(open(".gitleaks-baseline.json")):
    print(f"  {f['RuleID']:<28} {f['File']}:{f['StartLine']}  (commit {f['Commit'][:8]})")
EOF
cat <<'EOF'

Next: confirm each one has been rotated, then commit the baseline in a pull request
that your security owners review (it is listed in .github/CODEOWNERS).
EOF
