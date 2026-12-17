#!/usr/bin/env python3
"""Weekly upkeep report for the security pipeline.

    upkeep.py [--days 14] [--offline]

Prints a Markdown report of what needs a person's attention, or nothing at all:

  * dependency exceptions in osv-scanner.toml that expire within --days (or already
    have). An expired exception makes the scan block every pull request and deploy,
    so this gives the owner time to upgrade the package or renew the entry.
  * scanners in scripts/security/versions.env with a newer release at least 7 days
    old (the same minimum age Helix applies to npm packages).

security-upkeep.yml runs this every week and keeps one GitHub issue up to date with
the report. --offline skips the release lookups (used by the tests).
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sys
import tomllib
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIN_AGE_DAYS = 7


def expiring(toml_text: str, today: dt.date, days: int) -> list[dict]:
    """Exceptions whose ignoreUntil is on or before today + days, soonest first."""
    data = tomllib.loads(toml_text)
    out = []
    for v in data.get("IgnoredVulns", []):
        until = v.get("ignoreUntil")
        if isinstance(until, dt.datetime):
            until = until.date()
        if not isinstance(until, dt.date):
            out.append({"id": v.get("id", "?"), "until": None, "left": None, "reason": v.get("reason", "")})
            continue
        left = (until - today).days
        if left <= days:
            out.append({"id": v.get("id", "?"), "until": until, "left": left, "reason": v.get("reason", "")})
    return sorted(out, key=lambda e: (e["left"] is not None, e["left"] if e["left"] is not None else 0))


def pins(env_text: str) -> dict[str, str]:
    return dict(re.findall(r"^([A-Z_]+_VERSION)=(\S+)", env_text, re.M))


def version_key(v: str) -> tuple:
    return tuple(int(p) for p in re.findall(r"\d+", v)[:3])


def newest_old_enough(releases: list[tuple[str, dt.datetime]], now: dt.datetime) -> str | None:
    """Highest stable version released at least MIN_AGE_DAYS before now."""
    ok = [v for v, t in releases
          if re.fullmatch(r"\d+\.\d+\.\d+", v) and (now - t).days >= MIN_AGE_DAYS]
    return max(ok, key=version_key) if ok else None


def outdated(pinned: dict[str, str], latest: dict[str, str | None]) -> list[tuple[str, str, str]]:
    rows = []
    for key, current in pinned.items():
        new = latest.get(key)
        if new and version_key(new) > version_key(current):
            rows.append((key, current, new))
    return rows


def _get(url: str):
    req = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": "security-upkeep"})
    token = os.environ.get("GITHUB_TOKEN")
    if token and url.startswith("https://api.github.com/"):
        req.add_header("Authorization", f"Bearer {token}")
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def _ts(s: str) -> dt.datetime:
    return dt.datetime.fromisoformat(s.replace("Z", "+00:00"))


def fetch_latest(now: dt.datetime) -> dict[str, str | None]:
    latest: dict[str, str | None] = {}
    for key, repo in (("GITLEAKS_VERSION", "gitleaks/gitleaks"), ("OSV_SCANNER_VERSION", "google/osv-scanner")):
        try:
            rel = _get(f"https://api.github.com/repos/{repo}/releases?per_page=30")
            latest[key] = newest_old_enough(
                [(r["tag_name"].lstrip("v"), _ts(r["published_at"])) for r in rel
                 if not r.get("draft") and not r.get("prerelease") and r.get("published_at")], now)
        except Exception as e:  # report, don't fail the job
            print(f"warning: could not read {repo} releases: {e}", file=sys.stderr)
    for key, pkg in (("SEMGREP_VERSION", "semgrep"), ("ZIZMOR_VERSION", "zizmor")):
        try:
            files = _get(f"https://pypi.org/pypi/{pkg}/json")["releases"]
            latest[key] = newest_old_enough(
                [(v, _ts(fs[0]["upload_time_iso_8601"])) for v, fs in files.items() if fs], now)
        except Exception as e:
            print(f"warning: could not read {pkg} releases: {e}", file=sys.stderr)
    return latest


def report(exp: list[dict], old: list[tuple[str, str, str]], days: int) -> str:
    parts = []
    if exp:
        parts.append(f"### Dependency exceptions expiring within {days} days\n")
        parts.append("When one expires, the scan blocks every pull request and production deploy "
                     "until the package is upgraded or the entry in `osv-scanner.toml` is renewed "
                     "with a new reason and date.\n")
        parts.append("| Advisory | Expires | Reason |\n|---|---|---|")
        for e in exp:
            when = "no valid `ignoreUntil`" if e["until"] is None else (
                f"{e['until']} (**expired**)" if e["left"] < 0 else f"{e['until']} ({e['left']} days)")
            reason = " ".join(e["reason"].split()).replace("|", "\\|")
            parts.append(f"| [{e['id']}](https://osv.dev/{e['id']}) | {when} | {reason} |")
        parts.append("")
    if old:
        parts.append(f"### Scanner upgrades available (released at least {MIN_AGE_DAYS} days ago)\n")
        parts.append("| Pin in `scripts/security/versions.env` | Current | Available |\n|---|---|---|")
        for key, cur, new in old:
            parts.append(f"| `{key}` | {cur} | {new} |")
        parts.append("\nSee \"Upgrading a scanner\" in `docs/MAINTAINING.md`.\n")
    return "\n".join(parts)


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--days", type=int, default=14)
    p.add_argument("--offline", action="store_true")
    a = p.parse_args()
    now = dt.datetime.now(dt.timezone.utc)
    toml_path = ROOT / "osv-scanner.toml"
    exp = expiring(toml_path.read_text(encoding="utf-8"), now.date(), a.days) if toml_path.exists() else []
    old = [] if a.offline else outdated(
        pins((ROOT / "scripts/security/versions.env").read_text(encoding="utf-8")), fetch_latest(now))
    out = report(exp, old, a.days)
    if out:
        print(out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
