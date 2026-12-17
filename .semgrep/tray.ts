// Tests for the rules in tray.yml. Run: scripts/security/selftest.sh
//
// Each block is a Tray code stage (script step) as it appears once
// scripts/security/tray_workflows.py extracts it. "ruleid: <rule>" means the next
// line must match; "ok: <rule>" means it must not. Excluded from the normal scan
// (.semgrepignore) because it is deliberately full of bad patterns.
declare const exports: any;
declare const vm: any;

exports.step = function (input) {
  // ruleid: tray-code-stage-runs-input-as-code
  return eval(input.rule);
};

exports.step = function (input, fileInput) {
  var expression = "return " + input.body.formula;
  // ruleid: tray-code-stage-runs-input-as-code
  var calc = new Function(expression);
  return calc();
};

exports.step = async (data) => {
  // ruleid: tray-code-stage-runs-input-as-code
  setTimeout(data.callback, 10);
  // ruleid: tray-code-stage-runs-input-as-code
  return vm.runInNewContext(data.code, {});
};

exports.step = function (input) {
  // Parsed as data, not run as code.
  // ok: tray-code-stage-runs-input-as-code
  var rule = eval(JSON.parse(input.rule));
  // ok: tray-code-stage-runs-input-as-code
  setTimeout(function () { return input.value; }, 10);
  // ok: tray-code-stage-runs-input-as-code
  return eval("1 + 1");
};
