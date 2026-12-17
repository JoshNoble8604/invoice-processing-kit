#!/usr/bin/env python3
"""Security checks for Tray workflows exported into this repository (workflow.json).

    tray_workflows.py extract <dir>           write each code stage (script step) to
                                              <dir>/code/<workflow folder>/<step>.js for
                                              Semgrep, and <dir>/index.json to map back
    tray_workflows.py merge <semgrep.json> <code-stages.json> <index.json>
                                              add Semgrep's findings in the extracted
                                              code to the app's report, pointed back at
                                              the workflow and step
    tray_workflows.py check <report.json>     check how each workflow is set up and
                                              write the findings for gate.py tray

A Tray workflow keeps its code stages as JavaScript text inside workflow.json, where
neither Semgrep nor a reviewer reading the diff sees them as code. Extracting them
lets the code scan judge them with the same rules as the app.

Setup checks (severity ERROR blocks; WARNING is reported only):
  tray-request-url-from-trigger  ERROR    a step calls an address taken from the
                                          trigger's data. The step's authentication
                                          goes with the request, so whoever starts the
                                          workflow can send it to their own server.
  tray-credential-in-step        ERROR    a credential (API key, token, password,
                                          Authorization header) typed into a step or the
                                          workflow's config instead of a Tray
                                          authentication. Anyone who can read the
                                          export can read it.
  tray-public-webhook            WARNING  a webhook trigger: anyone with its URL can
                                          start the workflow, so its first step must
                                          check the request.

Silence one finding by adding "<rule> <workflow.json path> <step>" to
.tray-scan-ignore, with a reason in a comment; that file is reviewed like code.
"""
from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

# Folders never searched for exports (generated, vendored, or the scanners' own).
SKIP_DIRS = {"node_modules", ".git", ".security-tools", "security-reports", "dist", ".helix", ".nitro"}
# The demo keeps deliberately vulnerable examples here until a scenario copies them in.
SKIP_PREFIXES = ("demo/scenarios/",)

SECRET_NAME = re.compile(r"(?i)(authorization|api[-_ ]?key|token|secret|password|passwd|client[-_ ]?secret|private[-_ ]?key)")
# Values that are clearly not a credential: empty, placeholders, or references.
NOT_A_SECRET = re.compile(r"^\s*$|^\{\{.*\}\}$|^\$\.|^<.*>$|^(true|false|null|none|bearer|basic|token)$", re.I)
# Names that describe a credential rather than hold one: "token_header_name", "api_key_alias".
NOT_SECRET_NAME = re.compile(r"(?i)[-_ ]?(name|header|alias|url|type|field|id|label)$")
TRIGGER_REF = re.compile(r"\$\.steps\.trigger\b")
URL_KEYS = {"url", "full_url", "fullurl", "endpoint", "base_url", "host"}


def workflow_files(root: Path) -> list[Path]:
    found = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS)
        if "workflow.json" not in filenames:
            continue
        path = Path(dirpath) / "workflow.json"
        rel = path.relative_to(root).as_posix()
        if not rel.startswith(SKIP_PREFIXES):
            found.append(path)
    return found


def load_workflow(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    return data if isinstance(data, dict) and isinstance(data.get("steps"), dict) else None


def steps(wf: dict):
    for name, step in wf["steps"].items():
        if isinstance(step, dict) and isinstance(step.get("connector"), dict):
            yield name, step


def plain(prop) -> object:
    """Unwrap Tray's {"type": ..., "value": ...} property format, recursively."""
    if isinstance(prop, dict) and "type" in prop and "value" in prop and len(prop) <= 3:
        if prop["type"] == "jsonpath":
            return {"$jsonpath": prop["value"]}
        return plain(prop["value"])
    if isinstance(prop, dict):
        return {k: plain(v) for k, v in prop.items()}
    if isinstance(prop, list):
        return [plain(v) for v in prop]
    return prop


def short(rel: str) -> str:
    """The workflow's folder name without its ID: "<id>--approval-request" → "approval-request"."""
    return Path(rel).parent.name.split("--", 1)[-1]


def line_of(text: str, needle: str) -> int:
    i = text.find(needle)
    return text.count("\n", 0, i) + 1 if i >= 0 else 1


# --------------------------------------------------------------------------- extract
def safe(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "_", name)[:120] or "_"


def extract(root: Path, dest: Path) -> int:
    code_dir = dest / "code"
    code_dir.mkdir(parents=True, exist_ok=True)
    index = {}
    for path in workflow_files(root):
        wf = load_workflow(path)
        if not wf:
            continue
        rel = path.relative_to(root).as_posix()
        text = path.read_text(encoding="utf-8")
        for name, step in steps(wf):
            if step["connector"].get("name") != "script":
                continue
            script = (step.get("properties") or {}).get("script") or {}
            code = script.get("value") if script.get("type") == "string" else None
            if not isinstance(code, str) or not code.strip():
                continue
            out = Path(safe(path.parent.name)) / f"{safe(name)}.js"
            (code_dir / out).parent.mkdir(parents=True, exist_ok=True)
            (code_dir / out).write_text(code, encoding="utf-8")
            index[out.as_posix()] = {
                "file": rel,
                "line": line_of(text, f'"{name}": {{'),
                "workflow": wf.get("title") or path.parent.name,
                "step": name,
                "step_title": step.get("title") or name,
            }
    (dest / "index.json").write_text(json.dumps(index, indent=2), encoding="utf-8")
    print(f"Extracted {len(index)} code stage(s) from Tray workflows")
    return 0


def merge(main_path: Path, stages_path: Path, index_path: Path) -> int:
    main_report = json.loads(main_path.read_text(encoding="utf-8") or "{}")
    report = json.loads(stages_path.read_text(encoding="utf-8") or "{}")
    index = json.loads(index_path.read_text(encoding="utf-8"))
    for r in report.get("results", []):
        src = index.get(r.get("path", "").removeprefix("./"))
        if not src:
            continue
        line = r.get("start", {}).get("line")
        r["path"] = f"{short(src['file'])} → {src['step']}"
        r.setdefault("extra", {})["tray_workflow_file"] = src["file"]
        r.setdefault("extra", {})["message"] = (
            f"[Tray workflow \"{src['workflow']}\", code stage \"{src['step_title']}\" ({src['step']}), "
            f"line {line} of its script] " + r.get("extra", {}).get("message", "")
        )
    for key in ("results", "errors"):
        main_report.setdefault(key, []).extend(report.get(key, []))
    main_path.write_text(json.dumps(main_report), encoding="utf-8")
    return 0


# ----------------------------------------------------------------------------- check
def walk(value, path=()):
    yield path, value
    if isinstance(value, dict):
        for k, v in value.items():
            yield from walk(v, path + (str(k),))
    elif isinstance(value, list):
        for i, v in enumerate(value):
            yield from walk(v, path + (str(i),))


def refs_trigger(value) -> bool:
    for _, v in walk(value):
        if isinstance(v, dict) and isinstance(v.get("$jsonpath"), str) and TRIGGER_REF.search(v["$jsonpath"]):
            return True
        if isinstance(v, str) and TRIGGER_REF.search(v):
            return True
    return False


def literal_secret(name: str, value) -> bool:
    if not isinstance(value, str) or not SECRET_NAME.search(name or "") or NOT_SECRET_NAME.search(name):
        return False
    v = value.strip()
    if NOT_A_SECRET.match(v):
        return False
    if re.match(r"(?i)^(bearer|basic|token)\s+\S{8,}", v):
        return True
    # A long opaque value with letters and digits; words and header names are labels.
    return len(v) >= 12 and " " not in v and bool(re.search(r"[A-Za-z]", v)) and bool(re.search(r"[0-9]", v))


def secrets_in(props) -> list[str]:
    """Names of fields holding a literal credential, in key/value lists or plain fields."""
    hits = []
    for path, v in walk(props):
        if isinstance(v, dict) and "key" in v and "value" in v and literal_secret(str(v["key"]), v["value"]):
            hits.append(str(v["key"]))
        elif isinstance(v, str) and path and literal_secret(path[-1], v):
            hits.append(path[-1])
    return hits


def check_workflow(rel: str, wf: dict, text: str) -> list[dict]:
    out = []
    title = wf.get("title") or rel

    def add(rule, severity, step, message):
        out.append({"rule": rule, "severity": severity, "file": rel, "workflow": title,
                    "step": step, "line": line_of(text, f'"{step}": {{') if step else 1, "message": message})

    config = plain((wf.get("settings") or {}).get("config") or {})
    for name in secrets_in(config):
        add("tray-credential-in-step", "ERROR", "", f'Workflow config "{name}" holds a credential. '
            "Store it as a Tray authentication and select it on the step instead.")

    for name, step in steps(wf):
        connector = step["connector"].get("name", "")
        props = plain(step.get("properties") or {})
        if name == "trigger" and connector == "webhook":
            add("tray-public-webhook", "WARNING", name,
                "Webhook trigger: anyone with its URL can start this workflow. Check the request in the "
                "first step (take only the fields you need, and re-read the rest from the source system), "
                "or use an API Management trigger, which needs a token.")
        for key, value in (props.items() if isinstance(props, dict) else []):
            if key.lower() in URL_KEYS and refs_trigger(value):
                add("tray-request-url-from-trigger", "ERROR", name,
                    f'"{step.get("title") or name}" sends its request to an address taken from the trigger. '
                    "Whoever starts the workflow chooses where the step's authentication is sent. Fix the "
                    "host in the step and take only an ID or path segment from the trigger, checked in a "
                    "script step first.")
        for field in sorted(set(secrets_in(props))):
            add("tray-credential-in-step", "ERROR", name,
                f'"{step.get("title") or name}" has a credential typed into "{field}". Store it as a Tray '
                "authentication and select it on the step instead, then rotate it: it is in git history.")
    return out


def ignored(root: Path) -> set[tuple[str, str, str]]:
    p = root / ".tray-scan-ignore"
    rules = set()
    if p.is_file():
        for raw in p.read_text(encoding="utf-8").splitlines():
            parts = raw.split("#", 1)[0].split()
            if len(parts) in (2, 3):
                rules.add((parts[0], parts[1], parts[2] if len(parts) == 3 else ""))
    return rules


def check(root: Path, report: Path) -> int:
    findings, skip = [], ignored(root)
    files = workflow_files(root)
    for path in files:
        rel = path.relative_to(root).as_posix()
        wf = load_workflow(path)
        if wf is None:
            findings.append({"rule": "tray-unreadable-export", "severity": "ERROR", "file": rel, "workflow": rel,
                             "step": "", "line": 1, "message": "workflow.json is not a readable Tray workflow export, "
                             "so it could not be checked."})
            continue
        findings += [f for f in check_workflow(rel, wf, path.read_text(encoding="utf-8"))
                     if (f["rule"], f["file"], f["step"]) not in skip]
    report.write_text(json.dumps({"workflows": len(files), "findings": findings}, indent=2), encoding="utf-8")
    return 0


def main(argv: list[str]) -> int:
    root = Path.cwd()
    if len(argv) == 3 and argv[1] == "extract":
        return extract(root, Path(argv[2]))
    if len(argv) == 5 and argv[1] == "merge":
        return merge(Path(argv[2]), Path(argv[3]), Path(argv[4]))
    if len(argv) == 3 and argv[1] == "check":
        return check(root, Path(argv[2]))
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
