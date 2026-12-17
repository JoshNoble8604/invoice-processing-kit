"""Tests for upkeep.py, the weekly upkeep report. Run: scripts/security/selftest.sh"""
from __future__ import annotations

import datetime as dt
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from upkeep import expiring, newest_old_enough, outdated, pins, report  # noqa: E402

TODAY = dt.date(2026, 12, 4)
NOW = dt.datetime(2026, 12, 4, 12, tzinfo=dt.timezone.utc)

TOML = """
[[IgnoredVulns]]
id = "GHSA-soon"
ignoreUntil = 2026-12-16
reason = "expires in 12 days"

[[IgnoredVulns]]
id = "GHSA-later"
ignoreUntil = 2027-03-31
reason = "far away"

[[IgnoredVulns]]
id = "GHSA-gone"
ignoreUntil = 2026-12-01
reason = "already expired | with a pipe"

[[IgnoredVulns]]
id = "GHSA-nodate"
reason = "no expiry"
"""


class Expiring(unittest.TestCase):
    def test_lists_soon_expired_and_undated_but_not_later(self):
        ids = [e["id"] for e in expiring(TOML, TODAY, 14)]
        self.assertEqual(ids, ["GHSA-nodate", "GHSA-gone", "GHSA-soon"])

    def test_window_is_inclusive(self):
        self.assertIn("GHSA-soon", [e["id"] for e in expiring(TOML, TODAY, 12)])
        self.assertNotIn("GHSA-soon", [e["id"] for e in expiring(TOML, TODAY, 11)])

    def test_empty_file(self):
        self.assertEqual(expiring("", TODAY, 14), [])


class Releases(unittest.TestCase):
    def test_newest_skips_too_new_and_prereleases(self):
        rel = [("1.2.0", NOW - dt.timedelta(days=30)),
               ("1.3.0", NOW - dt.timedelta(days=8)),
               ("1.4.0", NOW - dt.timedelta(days=2)),   # too new
               ("1.5.0rc1", NOW - dt.timedelta(days=20))]
        self.assertEqual(newest_old_enough(rel, NOW), "1.3.0")

    def test_numeric_not_string_comparison(self):
        rel = [("1.9.0", NOW - dt.timedelta(days=30)), ("1.10.0", NOW - dt.timedelta(days=30))]
        self.assertEqual(newest_old_enough(rel, NOW), "1.10.0")

    def test_outdated_only_when_newer(self):
        p = pins("GITLEAKS_VERSION=8.30.1\nSEMGREP_VERSION=1.184.0\nSEMGREP_RULES_COMMIT=abc\n")
        self.assertEqual(set(p), {"GITLEAKS_VERSION", "SEMGREP_VERSION"})
        rows = outdated(p, {"GITLEAKS_VERSION": "8.31.0", "SEMGREP_VERSION": "1.184.0"})
        self.assertEqual(rows, [("GITLEAKS_VERSION", "8.30.1", "8.31.0")])


class Report(unittest.TestCase):
    def test_nothing_to_do_prints_nothing(self):
        self.assertEqual(report([], [], 14), "")

    def test_report_marks_expired_and_escapes_pipes(self):
        out = report(expiring(TOML, TODAY, 14), [], 14)
        self.assertIn("**expired**", out)
        self.assertIn("already expired \\| with a pipe", out)
        self.assertIn("2026-12-16 (12 days)", out)


if __name__ == "__main__":
    unittest.main()
