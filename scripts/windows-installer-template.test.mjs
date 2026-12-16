import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8").replaceAll("\r\n", "\n");

test("the customized NSIS template only changes process checks and guards the old uninstaller", () => {
  const config = JSON.parse(read("../tauri.conf.json"));
  assert.equal(config.bundle.windows.nsis.installMode, "currentUser");
  const file = "../" + config.bundle.windows.nsis.template;
  let upstream = read(file);
  for (const operation of ["INSTALL", "UNINSTALL"]) {
    const hook = "NSIS_HOOK_PRE" + operation;
    const block = `  !ifmacrodef ${hook}\n    !insertmacro ${hook}\n  !endif`;
    const writable = operation === "INSTALL" ? "  !insertmacro CheckHermesTargetWritable\n" : "";
    const replacement = '  !insertmacro CheckHermesInstallProcess "$INSTDIR" Abort\n' + writable + "\n" + block;
    assert.ok(upstream.includes(replacement), operation);
    upstream = upstream.replace(replacement, block + '\n\n  !insertmacro CheckIfAppIsRunning "${MAINBINARYNAME}.exe" "${PRODUCTNAME}"');
  }
  const handoff = '      ReadRegStr $R1 SHCTX "${UNINSTKEY}" "UninstallString"\n';
  assert.ok(upstream.includes(handoff + "      !insertmacro GuardHermesUninstallHandoff\n"));
  upstream = upstream.replace(handoff + "      !insertmacro GuardHermesUninstallHandoff\n", handoff);
  // tauri-apps/tauri, tag tauri-cli-v2.11.1, crates/tauri-bundler/src/bundle/windows/nsis/installer.nsi
  const digest = createHash("sha256").update(upstream).digest("hex");
  assert.equal(digest, "ee84148e405adc4d736a46456dd8345a644751bd1f28a335dd7fd833a32d7c3e");
  assert.match(read("../pnpm-lock.yaml"), /'@tauri-apps\/cli':\s+specifier: [^\n]+\s+version: 2\.11\.1\b/);
});

test("an absent legacy digest does not become an ExecWait failure", () => {
  const hooks = read("../installer/nsis/hooks.nsh");
  const guard = hooks.split("!macro GuardHermesUninstallHandoff\n")[1].split("!macroend")[0];
  assert.match(guard, /ReadRegStr .*"HermesScopedUninstallerSHA256"/);
  assert.match(guard.trimEnd(), /ClearErrors$/);
});

test("upgrading through the maintenance page keeps the login item, uninstalling removes it", () => {
  const hooks = read("../installer/nsis/hooks.nsh");
  const guard = hooks.split("!macro GuardHermesUninstallHandoff\n")[1].split("!macroend")[0];
  // After the registers are restored: $R0 is the version comparison, $R1 the command.
  assert.match(guard, /Pop \$R1\n\s+Pop \$R0\n(?:\s+;[^\n]*\n)*\s+\$\{If\} \$R0 <> 0\n\s+StrCpy \$R1 "\$R1 \/KEEPAUTOSTART"\n\s+\$\{EndIf\}/);
  const uninstall = hooks.split("!macro NSIS_HOOK_PREUNINSTALL\n")[1].split("!macroend")[0];
  assert.match(uninstall, /ClearErrors\n\s+\$\{GetOptions\} \$CMDLINE "\/KEEPAUTOSTART" \$R3\n\s+\$\{If\} \$\{Errors\}\n\s+\$\{AndIf\} \$UpdateMode <> 1\n\s+ReadRegStr/);
});

test("quoted uninstall commands are passed directly from the NSIS register", () => {
  const guard = read("../installer/nsis/hooks.nsh").split("!macro GuardHermesUninstallHandoff\n")[1].split("!macroend")[0];
  assert.ok(guard.includes('SetEnvironmentVariableW(w "HERMES_NSIS_REGISTERED_UNINSTALLER", w R1)'));
});

test("a failed maintenance check reports the error and exits the wizard", () => {
  const guard = read("../installer/nsis/hooks.nsh").split("!macro GuardHermesUninstallHandoff\n")[1].split("!macroend")[0];
  const failure = guard.split("${ElseIf} $R0 != 0\n")[1].split("${EndIf}")[0];
  assert.match(failure, /MessageBox MB_OK\|MB_ICONSTOP "[^"]+" \/SD IDOK\s+SetErrorLevel 2\s+Quit\s*$/);
});

test("cancel and close failure terminate a hidden maintenance wizard", () => {
  const hooks = read("../installer/nsis/hooks.nsh");
  const guard = hooks.split("!macro GuardHermesUninstallHandoff\n")[1].split("!macroend")[0];
  assert.match(guard, /\$R0 == 12\s+!insertmacro CheckHermesInstallProcess "\$4" Quit/);
  const check = hooks.split("!macro CheckHermesInstallProcess directory stopCommand\n")[1].split("!macroend")[0];
  assert.match(check, /MessageBox MB_OKCANCEL [^\n]+ IDOK \+3\s+SetErrorLevel 1\s+\$\{stopCommand\}/);
  assert.match(check, /!if "\$\{stopCommand\}" == "Quit"\s+MessageBox MB_OK\|MB_ICONSTOP "\$R3" \/SD IDOK\s+SetErrorLevel 2\s+Quit\s+!else\s+SetErrorLevel 2\s+Abort \$R3/);
});

test("every install replaces the bundled resource directories as a whole", () => {
  // P-092: the template only writes this build's files, so an upgrade kept the
  // plugins an older build shipped and the desktop copied them into the runtime.
  const config = JSON.parse(read("../tauri.conf.json"));
  const declared = Object.values(config.bundle.resources)
    .filter((target) => target.endsWith("/"))
    .map((target) => target.slice(0, -1))
    .sort();
  assert.deepEqual(declared, ["bundled-plugins", "bundled-runtime", "bundled-skills", "dashboard"]);

  const hooks = read("../installer/nsis/hooks.nsh");
  const preinstall = hooks.split("!macro NSIS_HOOK_PREINSTALL\n")[1].split("!macroend")[0];
  const check = preinstall.indexOf('!insertmacro HermesProcessAction CheckResources "$INSTDIR"');
  assert.ok(check >= 0);
  assert.match(preinstall.slice(check), /^[^\n]+\n\s+\$\{If\} \$R0 != 0\n\s+SetErrorLevel 2\n\s+Abort "[^"]+"/);
  const removed = [...preinstall.matchAll(/!insertmacro RemoveHermesBundledResource "([^"]+)"/g)];
  assert.ok(removed.every((match) => match.index > check));
  assert.deepEqual(removed.map((match) => match[1]).sort(), declared);

  const remove = hooks.split("!macro RemoveHermesBundledResource name\n")[1].split("!macroend")[0];
  assert.match(remove, /ClearErrors\n\s+RMDir \/r "\$INSTDIR\\\$\{name\}"\n\s+\$\{If\} \$\{Errors\}\n\s+SetErrorLevel 2\n\s+Abort "[^"]+"/);

  const helper = read("../installer/nsis/install-process.ps1");
  const checked = helper.match(/foreach \(\$name in ([^)]+)\)/)[1].split(",").map((name) => name.trim().replaceAll("'", ""));
  assert.deepEqual(checked.sort(), declared);

  // The hook runs after the running app is closed and before any file is written.
  const template = read("../" + config.bundle.windows.nsis.template);
  const install = template.split("\nSection Install\n")[1].split("\nSectionEnd")[0];
  const hook = install.indexOf("!insertmacro NSIS_HOOK_PREINSTALL");
  assert.ok(install.indexOf("!insertmacro CheckHermesInstallProcess") < hook);
  assert.ok(hook < install.indexOf('File "${MAINBINARYSRCPATH}"'));
  assert.ok(hook < install.indexOf("{{#each resources}}"));
});

test("constrained PowerShell permits a fresh install and protects an existing copy", { skip: process.platform !== "win32" }, (t) => {
  const root = mkdtempSync(join(tmpdir(), "hermes-installer-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const target = join(root, "hermes-agent-cn-desktop.exe");
  // Keep the helper in the runspace whose language mode this test sets.
  const helper = read("../installer/nsis/install-process.ps1");
  const command = "$ExecutionContext.SessionState.LanguageMode = 'ConstrainedLanguage'\n"
    + "& {\n" + helper + "\n} -Action $env:HERMES_TEST_ACTION";
  const encoded = Buffer.from(command, "utf16le").toString("base64");
  function run(action) {
    const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
      env: { ...process.env, HERMES_TEST_ACTION: action, HERMES_NSIS_TARGET: target }, encoding: "utf8",
    });
    if (result.error) throw result.error;
    return result.status;
  }
  assert.equal(run("Inspect"), 0);
  assert.equal(run("CheckResources"), 0);
  writeFileSync(target, "existing");
  assert.equal(run("Inspect"), 13);
  assert.equal(readFileSync(target, "utf8"), "existing");
});
