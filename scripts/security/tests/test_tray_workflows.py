"""Tests for tray_workflows.py (Tray workflow exports). Run: scripts/security/selftest.sh

Each test writes a small workflow.json in the shape Tray exports and checks what the
scanner extracts or reports.
"""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

TOOL = Path(__file__).resolve().parents[1] / "tray_workflows.py"


def s(value: str) -> dict:
    return {"type": "string", "value": value}


def jp(path: str) -> dict:
    return {"type": "jsonpath", "value": path}


def obj(**kw) -> dict:
    return {"type": "object", "value": kw}


def step(connector: str, operation: str = "execute", title: str = "", **props) -> dict:
    return {"title": title or connector, "connector": {"name": connector, "version": "1.0"},
            "operation": operation, "output_schema": {}, "error_handling": {}, "properties": props}


def workflow(steps: dict, config: dict | None = None, title: str = "Test workflow") -> dict:
    return {"id": "w1", "title": title, "steps": steps, "steps_structure": [],
            "settings": {"config": config or {}, "input_schema": {}, "output_schema": {}}}


def http_step(url: dict, headers: list | None = None) -> dict:
    props = {"url": obj(full_url=url) if url.get("type") != "object" else url, "method": s("GET")}
    if headers is not None:
        props["headers"] = {"type": "array", "value": [obj(key=s(k), value=v) for k, v in headers]}
    return step("http-client", "get_request", "Call the API", **props)


class Repo:
    def __init__(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def add(self, rel: str, wf: dict) -> str:
        path = self.root / rel / "workflow.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(wf, indent=2), encoding="utf-8")
        return f"{rel}/workflow.json"

    def run(self, *args: str) -> subprocess.CompletedProcess:
        return subprocess.run([sys.executable, str(TOOL), *args], cwd=self.root,
                              capture_output=True, text=True, check=False)

    def check(self) -> list[dict]:
        proc = self.run("check", "report.json")
        assert proc.returncode == 0, proc.stderr
        return json.loads((self.root / "report.json").read_text())["findings"]

    def close(self):
        self.tmp.cleanup()


class TrayWorkflowTests(unittest.TestCase):
    def setUp(self):
        self.repo = Repo()

    def tearDown(self):
        self.repo.close()

    def rules(self) -> list[tuple[str, str, str]]:
        return sorted((f["rule"], f["severity"], f["step"]) for f in self.repo.check())

    # ------------------------------------------------------------------ extract
    def test_extracts_each_code_stage_with_its_location(self):
        code = "exports.step = function (input) {\n  return eval(input.rule);\n};\n"
        rel = self.repo.add("tray/p/workflows/abc--route-leads", workflow({
            "trigger": step("webhook", "webhook"),
            "script-1": step("script", title="Score the lead", script=s(code), variables={"type": "array", "value": []}),
            "script-2": step("script", script=s("   ")),  # empty: nothing to scan
        }))
        out = self.repo.root / "out"
        self.assertEqual(self.repo.run("extract", str(out)).returncode, 0)
        self.assertEqual((out / "code/abc--route-leads/script-1.js").read_text(), code)
        self.assertFalse((out / "code/abc--route-leads/script-2.js").exists())
        index = json.loads((out / "index.json").read_text())
        entry = index["abc--route-leads/script-1.js"]
        self.assertEqual(entry["file"], rel)
        self.assertEqual(entry["step_title"], "Score the lead")
        self.assertGreater(entry["line"], 1)

    def test_skips_dependencies_and_demo_scenarios(self):
        wf = workflow({"script-1": step("script", script=s("exports.step = () => 1;"))})
        self.repo.add("node_modules/pkg/w", wf)
        self.repo.add("demo/scenarios/bad/w", wf)
        out = self.repo.root / "out"
        self.repo.run("extract", str(out))
        self.assertEqual(json.loads((out / "index.json").read_text()), {})

    def test_merge_points_findings_back_at_the_workflow_and_step(self):
        self.repo.add("tray/p/workflows/abc--route-leads", workflow(
            {"script-1": step("script", title="Score the lead", script=s("x"))}, title="Route leads"))
        out = self.repo.root / "out"
        self.repo.run("extract", str(out))
        app = self.repo.root / "semgrep.json"
        app.write_text(json.dumps({"results": [{"path": "functions/a.ts"}], "errors": []}))
        stages = self.repo.root / "stages.json"
        stages.write_text(json.dumps({"results": [{"path": "abc--route-leads/script-1.js", "start": {"line": 2},
                                                   "extra": {"severity": "ERROR", "message": "eval"}}], "errors": []}))
        self.assertEqual(self.repo.run("merge", str(app), str(stages), str(out / "index.json")).returncode, 0)
        merged = json.loads(app.read_text())["results"]
        self.assertEqual(len(merged), 2)
        self.assertEqual(merged[1]["path"], "route-leads → script-1")
        self.assertIn('"Route leads"', merged[1]["extra"]["message"])
        self.assertIn("Score the lead", merged[1]["extra"]["message"])

    # -------------------------------------------------------------------- check
    def test_request_to_an_address_from_the_trigger_blocks(self):
        self.repo.add("w/a", workflow({"http-client-1": http_step(jp("$.steps.trigger.body.callback"))}))
        self.assertEqual(self.rules(), [("tray-request-url-from-trigger", "ERROR", "http-client-1")])

    def test_address_built_from_trigger_text_blocks(self):
        self.repo.add("w/a", workflow({"http-client-1": http_step(s("https://{$.steps.trigger.body.host}/v1"))}))
        self.assertEqual(self.rules(), [("tray-request-url-from-trigger", "ERROR", "http-client-1")])

    def test_address_from_a_checked_script_step_passes(self):
        url = obj(endpoint=jp("$.steps.script-1.result.endpoint"))
        self.repo.add("w/a", workflow({"github-1": step("github", "raw_http_request", url=url)}))
        self.assertEqual(self.rules(), [])

    def test_credential_typed_into_a_header_blocks(self):
        self.repo.add("w/a", workflow({"http-client-1": http_step(
            s("https://api.example.com"),
            headers=[("Authorization", s("Bearer abcdef0123456789")), ("Content-Type", s("application/json"))])}))
        self.assertEqual(self.rules(), [("tray-credential-in-step", "ERROR", "http-client-1")])

    def test_credential_in_a_plain_field_and_in_config_blocks(self):
        self.repo.add("w/a", workflow(
            {"http-client-1": step("http-client", "get_request", api_key=s("a1a1a1a1a1a1a1a1"))},  # low entropy, not a real key
            config={"client_secret": "b2b2b2b2b2b2b2b2", "repo": "org/repo"}))
        self.assertEqual(self.rules(), [("tray-credential-in-step", "ERROR", ""),
                                        ("tray-credential-in-step", "ERROR", "http-client-1")])

    def test_references_and_labels_are_not_credentials(self):
        self.repo.add("w/a", workflow({"http-client-1": http_step(
            s("https://api.example.com"),
            headers=[("Authorization", jp("$.config.token")), ("X-Token-Type", s("bearer")),
                     ("Api-Key-Header", s("{{api_key}}"))])},
            config={"token_header_name": "Authorization"}))
        self.assertEqual(self.rules(), [])

    def test_webhook_trigger_is_reported_not_blocked(self):
        self.repo.add("w/a", workflow({"trigger": step("webhook", "webhook")}))
        self.assertEqual(self.rules(), [("tray-public-webhook", "WARNING", "trigger")])

    def test_ignore_file_silences_one_reviewed_finding(self):
        rel = self.repo.add("w/a", workflow({"trigger": step("webhook", "webhook")}))
        self.repo.add("w/b", workflow({"trigger": step("webhook", "webhook")}))
        (self.repo.root / ".tray-scan-ignore").write_text(f"# reviewed\ntray-public-webhook {rel} trigger  # safe\n")
        self.assertEqual([f["file"] for f in self.repo.check()], ["w/b/workflow.json"])

    def test_unreadable_export_blocks(self):
        path = self.repo.root / "w/a/workflow.json"
        path.parent.mkdir(parents=True)
        path.write_text("{not json")
        self.assertEqual(self.rules(), [("tray-unreadable-export", "ERROR", "")])


if __name__ == "__main__":
    unittest.main()
