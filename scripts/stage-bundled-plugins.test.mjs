import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./stage-bundled-plugins.mjs", import.meta.url));
const python = process.platform === "win32" ? "python" : "python3";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "plugin staging "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const core = join(root, "core");
  const bundled = join(core, "plugins", "memory", "builtin");
  const out = join(root, "out");
  const staged = join(out, "_staged_user_plugins");
  const wheels = join(root, "wheels");
  mkdirSync(bundled, { recursive: true });
  mkdirSync(wheels);
  writeFileSync(join(bundled, "plugin.yaml"), "name: builtin\n");
  writeFileSync(join(bundled, "__init__.py"), "original");

  function run(args = [], env = {}) {
    const result = spawnSync(process.execPath, [script, "--source", core, "--out", out, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        PYTHON: python,
        HERMES_EXTRA_PLUGIN_WHEELS: "",
        HERMES_EXTRA_PLUGIN_BOOTSTRAP: "",
        ...env,
      },
    });
    if (result.error) throw result.error;
    return result;
  }
  function stage(...options) {
    const result = run(...options);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    return result.stdout;
  }
  const manifest = () => readFileSync(join(staged, "manifest.json"), "utf8");
  function wheel(id, extra = {}) {
    const archive = join(wheels, id + "-1.0-py3-none-any.whl");
    const info = id + "-1.0.dist-info/";
    const files = {
      [info + "METADATA"]: "Metadata-Version: 2.1\nName: " + id + "\nVersion: 1.0\n",
      [info + "WHEEL"]: "Wheel-Version: 1.0\nRoot-Is-Purelib: true\nTag: py3-none-any\n",
      [id + "/__init__.py"]: "raise AssertionError('never import while staging')",
      [id + "/plugin.yaml"]: "name: " + id + "\n",
      ...extra,
    };
    execFileSync(python, ["-I", "-c", `
import json, stat, sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'w', zipfile.ZIP_DEFLATED) as wheel:
    for name, data in json.loads(sys.argv[2]).items():
        if data is None:
            name = zipfile.ZipInfo(name)
            name.create_system = 3
            name.external_attr = (stat.S_IFLNK | 0o777) << 16
            data = '../../outside'
        wheel.writestr(name, data)
    wheel.writestr(sys.argv[3] + 'RECORD', ''.join(f'{p},,\\n' for p in wheel.namelist()))
`, archive, JSON.stringify(files), info]);
    return archive;
  }
  return { out, staged, wheels, wheel, run, stage, manifest };
}

test("no extra wheels keeps the original tree and output, without requiring Python", (t) => {
  const { out, staged, stage } = fixture(t);
  const stdout = stage([], { PYTHON: join(out, "missing") });
  assert.equal(stdout.trim().split("\n").length, 2);
  assert.deepEqual(readdirSync(out).sort(), ["README.generated.txt", "memory"]);
  assert.equal(readFileSync(join(out, "memory/builtin/__init__.py"), "utf8"), "original");
  assert.ok(!existsSync(staged));
});

test("one wheel can stage multiple isolated packages and declare an installer", (t) => {
  const { out, staged, wheel, stage, manifest } = fixture(t);
  const path = wheel("store", {
    "store/installer.py": "def main(): pass",
    "store-1.0.dist-info/entry_points.txt": "[console_scripts]\nany-name = store.installer:main\n",
    "panel/plugin.yaml": "name: panel",
    "panel/__init__.py": "",
    "panel/dashboard/manifest.json": '{"api":"api.py"}',
    "panel/dashboard/api.py": "API = 1",
    "unused.py": "ignored",
  });
  stage(["--extra-plugin-wheels", path]);
  const parsed = JSON.parse(manifest());
  assert.equal(parsed.schemaVersion, 1);
  assert.deepEqual(parsed.bootstrap, { module: "store.installer", callable: "main", args: ["--ensure-default"] });
  assert.deepEqual(parsed.plugins.map((p) => p.id), ["panel", "store"]);
  assert.deepEqual(readdirSync(join(out, "memory")), ["builtin"]);
  assert.deepEqual(readdirSync(join(staged, "__payload__")).sort(), ["panel", "store"]);
  for (const plugin of parsed.plugins) {
    assert.equal(plugin.version, "1.0");
    assert.match(plugin.sha256, /^[a-f0-9]{64}$/);
    assert.equal(plugin.source, "__payload__/" + plugin.id);
    assert.ok(existsSync(join(staged, plugin.source, "__init__.py")));
  }
  assert.equal(readFileSync(join(staged, parsed.plugins[0].source, "dashboard/api.py"), "utf8"), "API = 1");
  stage();
  assert.ok(!existsSync(staged), "a later ordinary build must discard staged plugins");
});

test("directory, comma and OS path lists produce byte-identical manifests", (t) => {
  const { wheel, wheels, stage, manifest } = fixture(t);
  const a = wheel("alpha", {
    "alpha/bootstrap.py": "pass",
    "alpha-1.0.dist-info/hermes_bootstrap.json": '{"module":"alpha.bootstrap"}',
  });
  const b = wheel("beta", { "beta/other.py": "pass" });
  stage([], { HERMES_EXTRA_PLUGIN_WHEELS: wheels });
  const first = manifest();
  assert.equal(JSON.parse(first).bootstrap.module, "alpha.bootstrap");
  for (const separator of [",", delimiter]) {
    stage(["--extra-plugin-wheels", [b, a].join(separator)]);
    assert.equal(manifest(), first);
  }
  stage([], { HERMES_EXTRA_PLUGIN_WHEELS: wheels, HERMES_EXTRA_PLUGIN_BOOTSTRAP: "beta.other" });
  assert.equal(JSON.parse(manifest()).bootstrap.module, "beta.other");
  stage(["--extra-plugin-wheels", a, "--extra-plugin-bootstrap", "alpha.bootstrap"], {
    HERMES_EXTRA_PLUGIN_WHEELS: b, HERMES_EXTRA_PLUGIN_BOOTSTRAP: "invalid-override",
  });
  assert.deepEqual(JSON.parse(manifest()).plugins.map((p) => p.id), ["alpha"]);
});

test("ambiguous installers require an explicit selection and duplicate plugin ids fail", (t) => {
  const { wheel, run, stage, manifest, wheels } = fixture(t);
  for (const id of ["alpha", "beta"]) {
    wheel(id, {
      [id + "/installer.py"]: "pass",
      [id + "-1.0.dist-info/entry_points.txt"]: "[console_scripts]\nrun = " + id + ".installer:main\n",
    });
  }
  assert.match(run(["--extra-plugin-wheels", wheels]).stderr, /multiple installers/);
  stage(["--extra-plugin-wheels", wheels, "--extra-plugin-bootstrap", "alpha.installer"]);
  assert.equal(JSON.parse(manifest()).bootstrap.module, "alpha.installer");
  wheel("gamma", { "alpha/plugin.yaml": "name: alpha", "alpha/__init__.py": "" });
  assert.match(run(["--extra-plugin-wheels", wheels]).stderr, /duplicate plugin id/);
});

test("ordinary console scripts are never inferred as bootstrap commands", (t) => {
  const { wheel, stage, manifest } = fixture(t);
  stage(["--extra-plugin-wheels", wheel("demo", {
    "demo-1.0.dist-info/entry_points.txt": "[console_scripts]\nserver = demo.server:main\n",
  })]);
  assert.equal(JSON.parse(manifest()).bootstrap, undefined);
});

test("reject case collisions in ancestor directories before extraction", (t) => {
  const { wheel, run, staged } = fixture(t);
  const archive = wheel("demo", { "demo/Sub/a.py": "", "demo/sub/b.py": "" });
  const result = run(["--extra-plugin-wheels", archive]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /unsafe or duplicate wheel member/);
  assert.ok(!existsSync(staged));
});

test("reject managed stamps at any depth", (t) => {
  const { wheel, run } = fixture(t);
  const path = wheel("demo", { "demo/sub/.hermes-managed-plugin.json": "{}" });
  assert.notEqual(run(["--extra-plugin-wheels", path]).status, 0);
});

test("reject Windows devices, control characters and invalid filename characters", (t) => {
  const { wheel, run } = fixture(t);
  for (const name of ["CON", "nul.py", "Prn.txt", "AUX/sub", "com1.bin", "COM9", "LPT1.py", "lpt9",
    ...Array.from('<>"|?*\x01\x1f', (c) => "a" + c + "b.py")]) {
    const path = wheel("demo", { ["demo/" + name]: "" });
    const result = run(["--extra-plugin-wheels", path]);
    assert.notEqual(result.status, 0, name);
    assert.match(result.stderr, /unsafe or duplicate wheel member/);
  }
});

test("whitespace bootstrap override still discovers the wheel entry point", (t) => {
  const { wheel, stage, manifest } = fixture(t);
  const archive = wheel("demo", {
    "demo/installer.py": "def main(): pass",
    "demo-1.0.dist-info/entry_points.txt": "[console_scripts]\nrun = demo.installer:main\n",
  });
  stage(["--extra-plugin-wheels", archive], { HERMES_EXTRA_PLUGIN_BOOTSTRAP: "   " });
  assert.equal(JSON.parse(manifest()).bootstrap.callable, "main");
  stage(["--extra-plugin-wheels", archive, "--extra-plugin-bootstrap", " demo.installer:setup "]);
  assert.deepEqual(JSON.parse(manifest()).bootstrap, {
    module: "demo.installer", callable: "setup", args: ["--ensure-default"],
  });
});

test("reject unsafe ZIP members, including links and paths outside any plugin", (t) => {
  const { staged, wheel, run } = fixture(t);
  for (const name of ["demo/../escape", "../other", "/absolute", "C:/absolute", "demo\\..\\escape", "demo/link"]) {
    const path = wheel("demo", { [name]: name === "demo/link" ? null : "x" });
    const result = run(["--extra-plugin-wheels", path]);
    assert.notEqual(result.status, 0, name);
    assert.match(result.stderr, /unsafe or duplicate wheel member/);
    assert.ok(!existsSync(staged));
  }
});

test("reject unowned or malformed bootstrap modules and invalid plugin directories", (t) => {
  const { wheel, run, staged } = fixture(t);
  const path = wheel("demo");
  for (const name of ["demo..oops", "demo.bad-name", "demo.missing", "other.module",
    "demo:", "demo:-cmd", "demo:func.demo", "demo:entry()", "demo:func:extra"]) {
    const result = run(["--extra-plugin-wheels", path, "--extra-plugin-bootstrap", name]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /bootstrap module/);
    assert.ok(!existsSync(staged));
  }
  assert.notEqual(run(["--extra-plugin-wheels", wheel("Bad")]).status, 0);
});
