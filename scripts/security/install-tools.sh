#!/usr/bin/env bash
# Installs the pinned scanners (scripts/security/versions.env) into .security-tools/
# (gitignored). Used by CI and by developers who want to run the same scan locally.
#
#   scripts/security/install-tools.sh            # everything
#   scripts/security/install-tools.sh gitleaks   # just one: gitleaks | osv-scanner | semgrep | zizmor
#
# Integrity:
#   gitleaks, osv-scanner  release binaries, checked against the SHA-256 checksums
#                          published with each release
#   semgrep                installed with pip --require-hashes from
#                          semgrep-requirements.txt (every dependency pinned and hashed)
#   semgrep rules          fetched from github.com/semgrep/semgrep-rules at a pinned
#                          commit; git verifies the content matches that commit
#   zizmor                 installed with pip --require-hashes --only-binary from
#                          zizmor-requirements.txt
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=versions.env
source "$ROOT/scripts/security/versions.env"
TOOLS="$ROOT/.security-tools"
BIN="$TOOLS/bin"
mkdir -p "$BIN"

case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) echo "Unsupported OS: $(uname -s). Use Linux or macOS (on Windows, use WSL)." >&2; exit 1 ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch_go=amd64; arch_gl=x64 ;;
  arm64 | aarch64) arch_go=arm64; arch_gl=arm64 ;;
  *) echo "Unsupported CPU: $(uname -m)" >&2; exit 1 ;;
esac

sha256() {
  if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

# verify <file> <checksums file> <asset name>
verify() {
  local expected actual
  expected="$(awk -v n="$3" '$2 == n || $2 == "*"n {print $1}' "$2")"
  actual="$(sha256 "$1")"
  if [[ -z "$expected" || "$expected" != "$actual" ]]; then
    echo "Checksum mismatch for $3 (expected '${expected:-none listed}', got '$actual'). Not installing." >&2
    exit 1
  fi
}

install_gitleaks() {
  if [[ -x "$BIN/gitleaks" ]] && [[ "$("$BIN/gitleaks" version 2>/dev/null)" == "$GITLEAKS_VERSION" ]]; then return; fi
  local base="https://github.com/gitleaks/gitleaks/releases/download/v$GITLEAKS_VERSION"
  local asset="gitleaks_${GITLEAKS_VERSION}_${os}_${arch_gl}.tar.gz"
  local tmp; tmp="$(mktemp -d)"
  curl -fsSL -o "$tmp/$asset" "$base/$asset"
  curl -fsSL -o "$tmp/sums.txt" "$base/gitleaks_${GITLEAKS_VERSION}_checksums.txt"
  verify "$tmp/$asset" "$tmp/sums.txt" "$asset"
  tar -xzf "$tmp/$asset" -C "$tmp" gitleaks
  install -m 0755 "$tmp/gitleaks" "$BIN/gitleaks"
  rm -rf "$tmp"
  echo "Installed gitleaks $GITLEAKS_VERSION"
}

install_osv() {
  if [[ -x "$BIN/osv-scanner" ]] && "$BIN/osv-scanner" --version 2>/dev/null | grep -q "version: $OSV_SCANNER_VERSION\$"; then return; fi
  local base="https://github.com/google/osv-scanner/releases/download/v$OSV_SCANNER_VERSION"
  local asset="osv-scanner_${os}_${arch_go}"
  local tmp; tmp="$(mktemp -d)"
  curl -fsSL -o "$tmp/$asset" "$base/$asset"
  curl -fsSL -o "$tmp/sums.txt" "$base/osv-scanner_SHA256SUMS"
  verify "$tmp/$asset" "$tmp/sums.txt" "$asset"
  install -m 0755 "$tmp/$asset" "$BIN/osv-scanner"
  rm -rf "$tmp"
  echo "Installed osv-scanner $OSV_SCANNER_VERSION"
}

# Prints the version the installed Semgrep reports when it actually runs (its launcher
# needs the semgrep-core engine, so package metadata alone is not proof it works).
semgrep_runs_as() {
  local venv="$TOOLS/semgrep-venv"
  [[ -x "$venv/bin/semgrep" ]] || return 0
  PATH="$venv/bin:$PATH" SEMGREP_ENABLE_VERSION_CHECK=0 SEMGREP_SEND_METRICS=off \
    "$venv/bin/semgrep" --version 2>/dev/null | tail -1
}

install_semgrep() {
  local venv="$TOOLS/semgrep-venv"
  local reqs="$ROOT/scripts/security/semgrep-requirements.txt" want_sum
  want_sum="$(sha256 "$reqs")"
  # Reinstall when the version or any pinned dependency changed, not only the version.
  if [[ "$(semgrep_runs_as)" == "$SEMGREP_VERSION" && "$(cat "$venv/.requirements-sha256" 2>/dev/null)" == "$want_sum" ]]; then
    :
  else
    local py
    py="$(command -v python3 || true)"
    [[ -n "$py" ]] || { echo "Semgrep needs Python 3.11 or newer (python3 not found)." >&2; exit 1; }
    "$py" -c 'import sys; sys.exit(sys.version_info < (3, 11))' || { echo "Semgrep needs Python 3.11 or newer ($("$py" --version))." >&2; exit 1; }
    rm -rf "$venv"
    "$py" -m venv "$venv"
    # --require-hashes: every package must match a hash in the file, or nothing installs.
    "$venv/bin/python" -m pip install --quiet --disable-pip-version-check --no-deps \
      --require-hashes -r "$reqs"
    local got
    got="$(semgrep_runs_as)"
    if [[ "$got" != "$SEMGREP_VERSION" ]]; then
      echo "Semgrep installed but runs as '${got:-nothing}', not $SEMGREP_VERSION." >&2
      echo "Check that semgrep-requirements.txt pins semgrep==$SEMGREP_VERSION (docs/MAINTAINING.md)." >&2
      rm -rf "$venv"
      exit 1
    fi
    echo "$want_sum" > "$venv/.requirements-sha256"
    echo "Installed semgrep $SEMGREP_VERSION"
  fi
  install_semgrep_rules
}

install_semgrep_rules() {
  local dest="$TOOLS/semgrep-rules"
  if [[ -f "$dest/COMMIT" && "$(cat "$dest/COMMIT")" == "$SEMGREP_RULES_COMMIT" ]]; then return; fi
  local tmp; tmp="$(mktemp -d)"
  (
    cd "$tmp"
    git init --quiet
    git remote add origin https://github.com/semgrep/semgrep-rules.git
    git sparse-checkout set --no-cone '/javascript/' '/typescript/' '/LICENSE' >/dev/null
    git fetch --quiet --depth 1 --filter=blob:none origin "$SEMGREP_RULES_COMMIT"
    git -c advice.detachedHead=false checkout --quiet FETCH_HEAD
    [[ "$(git rev-parse HEAD)" == "$SEMGREP_RULES_COMMIT" ]]
  ) || { echo "Could not fetch semgrep-rules at $SEMGREP_RULES_COMMIT" >&2; rm -rf "$tmp"; exit 1; }
  rm -rf "$dest"
  mkdir -p "$dest"
  # Security rules only: style, performance and i18n rules would add noise to a deploy gate.
  (
    cd "$tmp"
    find javascript typescript -path '*/security/*' \( -name '*.yaml' -o -name '*.yml' \) ! -name '*.test.*' |
      while IFS= read -r f; do
        mkdir -p "$dest/$(dirname "$f")"
        cp "$f" "$dest/$f"
      done
  )
  cp "$tmp/LICENSE" "$dest/LICENSE"
  echo "$SEMGREP_RULES_COMMIT" > "$dest/COMMIT"
  rm -rf "$tmp"
  echo "Installed semgrep-rules @ ${SEMGREP_RULES_COMMIT:0:12} ($(find "$dest" -name '*.y*ml' | wc -l | tr -d ' ') security rule files)"
}

# Prints the version the installed zizmor reports when it runs.
zizmor_runs_as() {
  local venv="$TOOLS/zizmor-venv"
  [[ -x "$venv/bin/zizmor" ]] || return 0
  "$venv/bin/zizmor" --version 2>/dev/null | sed -n 's/^zizmor //p'
}

install_zizmor() {
  local venv="$TOOLS/zizmor-venv"
  if [[ "$(zizmor_runs_as)" == "$ZIZMOR_VERSION" ]]; then return; fi
  local py
  py="$(command -v python3 || true)"
  [[ -n "$py" ]] || { echo "zizmor needs Python 3 (python3 not found)." >&2; exit 1; }
  rm -rf "$venv"
  "$py" -m venv "$venv"
  # --require-hashes: the wheel must match a hash in the file, or nothing installs.
  # --only-binary: never build from source (the wheel is a prebuilt binary).
  "$venv/bin/python" -m pip install --quiet --disable-pip-version-check --no-deps \
    --require-hashes --only-binary=:all: -r "$ROOT/scripts/security/zizmor-requirements.txt"
  local got
  got="$(zizmor_runs_as)"
  if [[ "$got" != "$ZIZMOR_VERSION" ]]; then
    echo "zizmor installed but runs as '${got:-nothing}', not $ZIZMOR_VERSION." >&2
    echo "Check that zizmor-requirements.txt pins zizmor==$ZIZMOR_VERSION (docs/MAINTAINING.md)." >&2
    rm -rf "$venv"
    exit 1
  fi
  echo "Installed zizmor $ZIZMOR_VERSION"
}

want="${1:-all}"
case "$want" in
  all) install_gitleaks; install_osv; install_semgrep; install_zizmor ;;
  gitleaks) install_gitleaks ;;
  osv-scanner) install_osv ;;
  semgrep) install_semgrep ;;
  zizmor) install_zizmor ;;
  *) echo "Unknown tool '$want' (use gitleaks, osv-scanner, semgrep, zizmor or all)" >&2; exit 2 ;;
esac
