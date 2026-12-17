"""Tests for gate.py, the pass/block decision. Run: scripts/security/selftest.sh

Each test writes a small report in the shape the scanner produces and checks the
exit status: 0 = pass, 1 = blocked, 2 = report unreadable (also blocks).
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

GATE = Path(__file__).resolve().parents[1] / "gate.py"


def run_gate(kind: str, report, raw: str | None = None, env: dict | None = None) -> tuple[int, str]:
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "report.json"
        path.write_text(raw if raw is not None else json.dumps(report), encoding="utf-8")
        environ = {k: v for k, v in os.environ.items() if k != "GITHUB_STEP_SUMMARY"}
        environ.update(env or {})
        proc = subprocess.run(
            [sys.executable, str(GATE), kind, str(path)],
            capture_output=True, text=True, env=environ, check=False,
        )
        return proc.returncode, proc.stdout


def osv(*groups: tuple[str, str, str | None], dev: bool = False) -> dict:
    """OSV-Scanner JSON with one package and the given (id, max_severity, label) groups."""
    vulns = [
        {
            "id": gid,
            "database_specific": {"severity": lbl} if lbl else {},
            "affected": [{"package": {"name": "pkg"}, "ranges": [{"events": [{"introduced": "0"}, {"fixed": "2.0.0"}]}]}],
        }
        for gid, _, lbl in groups
    ]
    pkg = {
        "package": {"name": "pkg", "version": "1.0.0", "ecosystem": "npm"},
        "vulnerabilities": vulns,
        "groups": [{"ids": [gid], "max_severity": score} for gid, score, _ in groups],
    }
    if dev:
        pkg["dependency_groups"] = ["dev"]
    return {"results": [{"source": {"path": "/repo/package-lock.json"}, "packages": [pkg]}]}


def semgrep(*severities: str) -> dict:
    return {
        "results": [
            {"check_id": f"rules.r{i}", "path": "functions/a.ts", "start": {"line": i + 1},
             "extra": {"severity": sev, "message": "m"}}
            for i, sev in enumerate(severities)
        ],
        "errors": [],
    }


class Secrets(unittest.TestCase):
    def test_no_findings_passes(self):
        self.assertEqual(run_gate("secrets", [])[0], 0)

    def test_empty_report_file_passes(self):
        # gitleaks writes an empty array, but an empty file must not crash the gate.
        self.assertEqual(run_gate("secrets", None, raw="")[0], 0)

    def test_any_finding_blocks(self):
        code, out = run_gate("secrets", [{"RuleID": "generic-api-key", "File": "a.ts", "StartLine": 3,
                                          "Commit": "abc", "Fingerprint": "abc:a.ts:generic-api-key:3"}])
        self.assertEqual(code, 1)
        self.assertIn("rotate it", out)


class Dependencies(unittest.TestCase):
    def test_clean_passes(self):
        self.assertEqual(run_gate("dependencies", {"results": []})[0], 0)

    def test_high_blocks(self):
        self.assertEqual(run_gate("dependencies", osv(("GHSA-high", "7.2", "HIGH")))[0], 1)

    def test_threshold_is_inclusive(self):
        self.assertEqual(run_gate("dependencies", osv(("GHSA-edge", "7.0", None)))[0], 1)

    def test_medium_is_reported_not_blocking(self):
        code, out = run_gate("dependencies", osv(("GHSA-med", "6.9", "MODERATE")))
        self.assertEqual(code, 0)
        self.assertIn("GHSA-med", out)

    def test_dev_dependency_high_still_blocks(self):
        code, out = run_gate("dependencies", osv(("GHSA-dev", "8.1", "HIGH"), dev=True))
        self.assertEqual(code, 1)
        self.assertIn("(dev)", out)

    def test_unscored_high_label_blocks(self):
        code, out = run_gate("dependencies", osv(("GHSA-noscore", "", "HIGH")))
        self.assertEqual(code, 1)
        self.assertIn("advisory label", out)

    def test_unscored_moderate_label_passes(self):
        self.assertEqual(run_gate("dependencies", osv(("GHSA-noscore", "", "MODERATE")))[0], 0)

    def test_no_score_and_no_label_is_reported_not_blocking(self):
        code, out = run_gate("dependencies", osv(("GHSA-unknown", "", None)))
        self.assertEqual(code, 0)
        self.assertIn("Unscored", out)

    def test_threshold_can_be_raised(self):
        report = osv(("GHSA-high", "7.5", "HIGH"))
        self.assertEqual(run_gate("dependencies", report, env={"BLOCK_CVSS": "9.0"})[0], 0)

    def test_fixed_version_is_shown(self):
        self.assertIn("2.0.0", run_gate("dependencies", osv(("GHSA-high", "7.2", "HIGH")))[1])


class Code(unittest.TestCase):
    def test_clean_passes(self):
        self.assertEqual(run_gate("code", semgrep())[0], 0)

    def test_error_blocks(self):
        self.assertEqual(run_gate("code", semgrep("ERROR"))[0], 1)

    def test_new_style_high_and_critical_block(self):
        self.assertEqual(run_gate("code", semgrep("HIGH"))[0], 1)
        self.assertEqual(run_gate("code", semgrep("CRITICAL"))[0], 1)

    def test_warning_and_info_do_not_block(self):
        code, out = run_gate("code", semgrep("WARNING", "INFO"))
        self.assertEqual(code, 0)
        self.assertIn("2 non-blocking", out)


class Actions(unittest.TestCase):
    """zizmor JSON: blocks on High severity only."""

    @staticmethod
    def finding(ident: str, severity: str, row: int = 9) -> dict:
        return {
            "ident": ident, "desc": "d", "url": "u",
            "determinations": {"severity": severity, "confidence": "High"},
            "locations": [{"symbolic": {"key": {"Local": {"verbatim_path": ".github/workflows/x.yml"}}, "kind": "Primary"},
                           "concrete": {"location": {"start_point": {"row": row}}}}],
        }

    def test_high_blocks_and_shows_a_one_based_line(self):
        code, out = run_gate("actions", [self.finding("template-injection", "High", row=9)])
        self.assertEqual(code, 1)
        self.assertIn(".github/workflows/x.yml:10", out)

    def test_medium_and_low_are_reported_only(self):
        code, out = run_gate("actions", [self.finding("a", "Medium"), self.finding("b", "Low")])
        self.assertEqual(code, 0)
        self.assertIn("2 non-blocking", out)

    def test_clean(self):
        self.assertEqual(run_gate("actions", [])[0], 0)


class Tray(unittest.TestCase):
    """tray_workflows.py check output: blocks on ERROR only."""

    @staticmethod
    def report(*severities: str) -> dict:
        return {"workflows": 1, "findings": [
            {"rule": f"r{i}", "severity": s, "file": "tray/p/workflows/abc--route-leads/workflow.json",
             "workflow": "Route leads", "step": "http-client-1", "line": 7, "message": "m"}
            for i, s in enumerate(severities)]}

    def test_error_blocks_and_names_the_workflow_and_step(self):
        code, out = run_gate("tray", self.report("ERROR"))
        self.assertEqual(code, 1)
        self.assertIn("route-leads:7 (http-client-1)", out)

    def test_warning_is_reported_only(self):
        code, out = run_gate("tray", self.report("WARNING"))
        self.assertEqual(code, 0)
        self.assertIn("1 non-blocking", out)


class Informational(unittest.TestCase):
    def test_informational_mode_reports_but_never_blocks(self):
        code, out = run_gate("dependencies", osv(("GHSA-high", "9.8", "CRITICAL")),
                            env={"GATE_INFORMATIONAL": "1"})
        self.assertEqual(code, 0)
        self.assertIn("informational", out)
        self.assertIn("GHSA-high", out)


class Failures(unittest.TestCase):
    """A broken scanner must never look like a clean scan."""

    def test_missing_report_fails(self):
        proc = subprocess.run([sys.executable, str(GATE), "code", "/nonexistent/semgrep.json"],
                              capture_output=True, text=True, check=False)
        self.assertEqual(proc.returncode, 2)

    def test_corrupt_report_fails(self):
        self.assertEqual(run_gate("dependencies", None, raw="{not json")[0], 2)

    def test_unknown_kind_fails(self):
        self.assertEqual(run_gate("bogus", [])[0], 2)


if __name__ == "__main__":
    unittest.main()
