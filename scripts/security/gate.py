#!/usr/bin/env python3
"""Turn a scanner report into a summary table and a pass/block decision.

    gate.py secrets      security-reports/gitleaks.json
    gate.py dependencies security-reports/osv.json
    gate.py code         security-reports/semgrep.json
    gate.py actions      security-reports/zizmor.json
    gate.py tray         security-reports/tray-workflows.json

Exit status: 0 = nothing blocking, 1 = blocking findings, 2 = the report could not
be read (treated as a failure, so a broken scanner never looks like a clean scan).

The summary goes to stdout and, inside GitHub Actions, to the job summary page.

Policy (change it here or with environment variables):
  secrets       every finding blocks. A false positive is silenced by adding its
                fingerprint to .gitleaksignore, which is reviewed like any code change.
  dependencies  blocks when the CVSS score is at or above BLOCK_CVSS (default 7.0,
                i.e. High and Critical). An advisory without a CVSS score falls back
                to its advisory-database label (High/Critical block). Lower severities
                and advisories with neither are reported but do not block. Accepted
                risks go in osv-scanner.toml with a reason and an expiry date.
  code          blocks on rules with severity ERROR (or CRITICAL/HIGH); WARNING and
                INFO are reported but do not block. Covers the app and the code
                stages (script steps) inside exported Tray workflows.
  actions       GitHub Actions workflows (zizmor): blocks on High severity; Medium,
                Low and informational are reported. Silence a reviewed finding with
                a "# zizmor: ignore[<audit>]" comment on that line, with a reason.
  tray          how each exported Tray workflow is set up (tray_workflows.py):
                blocks on ERROR, reports WARNING. Silence a reviewed finding in
                .tray-scan-ignore.
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

BLOCK_CVSS = float(os.environ.get("BLOCK_CVSS", "7.0"))
BLOCKING_CODE_SEVERITIES = {"ERROR", "CRITICAL", "HIGH"}


def emit(lines: list[str]) -> None:
    text = "\n".join(lines) + "\n"
    sys.stdout.write(text)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as fh:
            fh.write(text + "\n")


def cell(value: object, limit: int = 90) -> str:
    text = " ".join(str(value).split()).replace("|", "\\|")
    return text if len(text) <= limit else text[: limit - 1] + "…"


def load(path: str):
    p = Path(path)
    if not p.is_file():
        raise FileNotFoundError(f"{path} was not written; the scanner did not finish")
    raw = p.read_text(encoding="utf-8").strip()
    return json.loads(raw) if raw else None


INFORMATIONAL = os.environ.get("GATE_INFORMATIONAL") == "1"


def verdict(title: str, blocking: int, reported: int) -> str:
    if INFORMATIONAL:
        return (
            f"### ℹ️ {title} (informational, does not block): {reported} finding(s), "
            f"{blocking} at or above the blocking severity"
        )
    if blocking:
        return f"### ❌ {title}: {blocking} blocking finding(s)" + (
            f", {reported - blocking} more reported" if reported > blocking else ""
        )
    if reported:
        return f"### ⚠️ {title}: passed, {reported} non-blocking finding(s) reported"
    return f"### ✅ {title}: no findings"


# --------------------------------------------------------------------------- secrets
def gate_secrets(report) -> int:
    findings = report or []
    lines = [verdict("Secrets (Gitleaks)", len(findings), len(findings))]
    if findings:
        lines += [
            "",
            "| Rule | File | Line | Commit | Fingerprint |",
            "|---|---|---|---|---|",
        ]
        for f in findings:
            commit = (f.get("Commit") or "working tree")[:8]
            lines.append(
                f"| {cell(f.get('RuleID'))} | {cell(f.get('File'))} | {f.get('StartLine')} "
                f"| {commit} | `{cell(f.get('Fingerprint'), 120)}` |"
            )
        lines += [
            "",
            "A secret that reached git history is exposed even after you delete it: **rotate it**, then "
            "move it into a Helix authentication (`ctx.http.authed(alias)`). If a finding is a false "
            "positive, add its fingerprint to `.gitleaksignore`.",
        ]
    emit(lines)
    return 1 if findings else 0


# ----------------------------------------------------------------------- dependencies
def label(score: float | None) -> str:
    if score is None:
        return "Unscored"
    if score >= 9.0:
        return "Critical"
    if score >= 7.0:
        return "High"
    if score >= 4.0:
        return "Medium"
    if score > 0:
        return "Low"
    return "None"


def fixed_versions(vulns: list[dict], ids: list[str], pkg_name: str) -> list[str]:
    fixed: set[str] = set()
    for v in vulns:
        if v.get("id") not in ids:
            continue
        for aff in v.get("affected", []):
            if aff.get("package", {}).get("name") != pkg_name:
                continue
            for rng in aff.get("ranges", []):
                for ev in rng.get("events", []):
                    if "fixed" in ev:
                        fixed.add(ev["fixed"])
    return sorted(fixed)


LABEL_RANK = {"LOW": 1, "MODERATE": 2, "MEDIUM": 2, "HIGH": 3, "CRITICAL": 4}
LABEL_NAME = {1: "Low", 2: "Medium", 3: "High", 4: "Critical"}


def threshold_rank() -> int:
    """The advisory label that matches BLOCK_CVSS (7.0 -> High)."""
    if BLOCK_CVSS >= 9.0:
        return 4
    if BLOCK_CVSS >= 7.0:
        return 3
    if BLOCK_CVSS >= 4.0:
        return 2
    return 1


def advisory_label_rank(vulns: list[dict], ids: list[str]) -> int | None:
    """Highest severity label (GitHub advisory database) among the group's advisories.

    Used when an advisory has no CVSS score, so a High-rated advisory without a score
    still blocks instead of slipping through as 'unscored'.
    """
    ranks = [
        LABEL_RANK.get(str(v.get("database_specific", {}).get("severity", "")).upper())
        for v in vulns
        if v.get("id") in ids
    ]
    ranks = [r for r in ranks if r]
    return max(ranks) if ranks else None


def gate_dependencies(report) -> int:
    rows = []
    for result in (report or {}).get("results", []):
        source = result.get("source", {}).get("path", "")
        for pkg in result.get("packages", []):
            info = pkg.get("package", {})
            dev = "dev" in (pkg.get("dependency_groups") or [])
            for group in pkg.get("groups", []):
                ids = group.get("ids", [])
                try:
                    score = float(group.get("max_severity") or "")
                except ValueError:
                    score = None
                if score is not None:
                    blocking, sev = score >= BLOCK_CVSS, f"{label(score)} {score:g}"
                else:
                    rank = advisory_label_rank(pkg.get("vulnerabilities", []), ids)
                    blocking = rank is not None and rank >= threshold_rank()
                    sev = f"{LABEL_NAME[rank]} (advisory label)" if rank else "Unscored"
                rows.append(
                    {
                        "score": score,
                        "severity": sev,
                        "blocking": blocking,
                        "package": f"{info.get('name')}@{info.get('version')}" + (" (dev)" if dev else ""),
                        "advisory": ids[0] if ids else "?",
                        "fixed": ", ".join(fixed_versions(pkg.get("vulnerabilities", []), ids, info.get("name"))) or "no fix yet",
                        "source": Path(source).name,
                    }
                )
    rows.sort(key=lambda r: (not r["blocking"], -(r["score"] or 0)))
    blocking = sum(r["blocking"] for r in rows)
    lines = [verdict(f"Dependencies (OSV-Scanner, blocks at CVSS ≥ {BLOCK_CVSS:g})", blocking, len(rows))]
    if rows:
        lines += [
            "",
            "| | Severity | Package | Advisory | Fixed in | Lockfile |",
            "|---|---|---|---|---|---|",
        ]
        for r in rows:
            lines.append(
                f"| {'❌' if r['blocking'] else '⚠️'} | {r['severity']} | {cell(r['package'])} "
                f"| [{r['advisory']}](https://osv.dev/{r['advisory']}) | {cell(r['fixed'])} | {cell(r['source'])} |"
            )
        if blocking:
            lines += [
                "",
                "Upgrade to a fixed version (`npm install <package>@<fixed version>`), or, if the risk is "
                "accepted, add the advisory to `osv-scanner.toml` with a reason and an `ignoreUntil` date.",
            ]
    emit(lines)
    return 1 if blocking else 0


# ------------------------------------------------------------------------------- code
def gate_code(report) -> int:
    report = report or {}
    results = report.get("results", [])
    rows = []
    for r in results:
        extra = r.get("extra", {})
        sev = str(extra.get("severity", "")).upper()
        rows.append(
            {
                "blocking": sev in BLOCKING_CODE_SEVERITIES,
                "severity": sev or "?",
                "rule": r.get("check_id", "").rsplit(".", 1)[-1],
                "where": f"{r.get('path')}:{r.get('start', {}).get('line')}",
                "message": extra.get("message", ""),
            }
        )
    rows.sort(key=lambda x: (not x["blocking"], x["where"]))
    blocking = sum(x["blocking"] for x in rows)
    lines = [verdict("Code (Semgrep)", blocking, len(rows))]
    if rows:
        lines += ["", "| | Severity | Rule | Location | Why |", "|---|---|---|---|---|"]
        for x in rows:
            lines.append(
                f"| {'❌' if x['blocking'] else '⚠️'} | {x['severity']} | {cell(x['rule'], 60)} "
                f"| `{cell(x['where'], 80)}` | {cell(x['message'], 160)} |"
            )
    errors = report.get("errors", [])
    if errors:
        lines += ["", f"Semgrep reported {len(errors)} scan error(s); see the semgrep.json artifact."]
    emit(lines)
    return 1 if blocking else 0


# ---------------------------------------------------------------- GitHub Actions
BLOCKING_ACTIONS_SEVERITIES = {"HIGH"}


def gate_actions(report) -> int:
    rows = []
    for f in report or []:
        det = f.get("determinations", {})
        sev = str(det.get("severity", "")).upper()
        loc = next((l for l in f.get("locations", []) if l.get("symbolic", {}).get("kind") == "Primary"),
                   (f.get("locations") or [{}])[0])
        key = loc.get("symbolic", {}).get("key", {}).get("Local", {})
        path = key.get("verbatim_path") or key.get("given_path") or "?"
        row = loc.get("concrete", {}).get("location", {}).get("start_point", {}).get("row")
        rows.append(
            {
                "blocking": sev in BLOCKING_ACTIONS_SEVERITIES,
                "severity": sev or "?",
                "rule": f.get("ident", "?"),
                "where": f"{path}:{row + 1 if isinstance(row, int) else '?'}",
                "message": f"{f.get('desc', '')} ({f.get('url', '')})",
            }
        )
    rows.sort(key=lambda x: (not x["blocking"], x["where"]))
    blocking = sum(x["blocking"] for x in rows)
    lines = [verdict("GitHub Actions workflows (zizmor)", blocking, len(rows))]
    if rows:
        lines += ["", "| | Severity | Audit | Location | Why |", "|---|---|---|---|---|"]
        for x in rows:
            lines.append(
                f"| {'❌' if x['blocking'] else '⚠️'} | {x['severity']} | {cell(x['rule'], 40)} "
                f"| `{cell(x['where'], 80)}` | {cell(x['message'], 160)} |"
            )
        if blocking:
            lines += [
                "",
                "Fix the workflow as the linked audit documentation describes. If a finding is reviewed and "
                "safe, add `# zizmor: ignore[<audit>]` to that line with a comment saying why.",
            ]
    emit(lines)
    return 1 if blocking else 0


# ---------------------------------------------------------------- Tray workflows
def gate_tray(report) -> int:
    report = report or {}
    rows = [
        {
            "blocking": str(f.get("severity", "")).upper() == "ERROR",
            "severity": str(f.get("severity", "?")).upper(),
            "rule": f.get("rule", "?"),
            "where": f"{Path(str(f.get('file'))).parent.name.split('--', 1)[-1]}:{f.get('line')}"
            + (f" ({f['step']})" if f.get("step") else ""),
            "message": f"{f.get('workflow', '')}: {f.get('message', '')}",
        }
        for f in report.get("findings", [])
    ]
    rows.sort(key=lambda x: (not x["blocking"], x["where"]))
    blocking = sum(x["blocking"] for x in rows)
    lines = [verdict(f"Tray workflow setup ({report.get('workflows', 0)} workflow(s))", blocking, len(rows))]
    if rows:
        lines += ["", "| | Severity | Rule | Location | Why |", "|---|---|---|---|---|"]
        for x in rows:
            lines.append(
                f"| {'❌' if x['blocking'] else '⚠️'} | {x['severity']} | {cell(x['rule'], 40)} "
                f"| `{cell(x['where'], 90)}` | {cell(x['message'], 200)} |"
            )
    emit(lines)
    return 1 if blocking else 0


GATES = {
    "secrets": gate_secrets,
    "dependencies": gate_dependencies,
    "code": gate_code,
    "actions": gate_actions,
    "tray": gate_tray,
}


def main(argv: list[str]) -> int:
    if len(argv) != 3 or argv[1] not in GATES:
        print(__doc__, file=sys.stderr)
        return 2
    try:
        report = load(argv[2])
    except (OSError, json.JSONDecodeError) as exc:
        emit([f"### ❌ {argv[1]}: could not read the scan report ({exc})"])
        return 2
    status = GATES[argv[1]](report)
    return 0 if INFORMATIONAL else status


if __name__ == "__main__":
    sys.exit(main(sys.argv))
