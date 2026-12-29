import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { cargoIdentity, community, prepareTauriConfig, renderWindowsScripts, resolveAppIdentity } from "./app-identity.mjs";
import test from "node:test";

const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8").replaceAll("\r\n", "\n");

const UPSTREAM_REINSTALL_BLOCK = `; 4. Custom page to ask user if he wants to reinstall/uninstall
;    only if a previous installation was detected
Var ReinstallPageCheck
Page custom PageReinstall PageLeaveReinstall
Function PageReinstall
  ; Uninstall previous WiX installation if exists.
  ;
  ; A WiX installer stores the installation info in registry
  ; using a UUID and so we have to loop through all keys under
  ; \`HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\`
  ; and check if \`DisplayName\` and \`Publisher\` keys match \${PRODUCTNAME} and \${MANUFACTURER}
  ;
  ; This has a potential issue that there maybe another installation that matches
  ; our \${PRODUCTNAME} and \${MANUFACTURER} but wasn't installed by our WiX installer,
  ; however, this should be fine since the user will have to confirm the uninstallation
  ; and they can chose to abort it if doesn't make sense.
  StrCpy $0 0
  wix_loop:
    EnumRegKey $1 HKLM "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall" $0
    StrCmp $1 "" wix_loop_done ; Exit loop if there is no more keys to loop on
    IntOp $0 $0 + 1
    ReadRegStr $R0 HKLM "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\$1" "DisplayName"
    ReadRegStr $R1 HKLM "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\$1" "Publisher"
    StrCmp "$R0$R1" "\${PRODUCTNAME}\${MANUFACTURER}" 0 wix_loop
    ReadRegStr $R0 HKLM "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\$1" "UninstallString"
    \${StrCase} $R1 $R0 "L"
    \${StrLoc} $R0 $R1 "msiexec" ">"
    StrCmp $R0 0 0 wix_loop_done
    StrCpy $WixMode 1
    StrCpy $R6 "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\$1"
    Goto compare_version
  wix_loop_done:

  ; Check if there is an existing installation, if not, abort the reinstall page
  ReadRegStr $R0 SHCTX "\${UNINSTKEY}" ""
  ReadRegStr $R1 SHCTX "\${UNINSTKEY}" "UninstallString"
  \${IfThen} "$R0$R1" == "" \${|} Abort \${|}

  ; Compare this installar version with the existing installation
  ; and modify the messages presented to the user accordingly
  compare_version:
  StrCpy $R4 "$(older)"
  \${If} $WixMode = 1
    ReadRegStr $R0 HKLM "$R6" "DisplayVersion"
  \${Else}
    ReadRegStr $R0 SHCTX "\${UNINSTKEY}" "DisplayVersion"
  \${EndIf}
  \${IfThen} $R0 == "" \${|} StrCpy $R4 "$(unknown)" \${|}

  nsis_tauri_utils::SemverCompare "\${VERSION}" $R0
  Pop $R0
  ; Reinstalling the same version
  \${If} $R0 = 0
    StrCpy $R1 "$(alreadyInstalledLong)"
    StrCpy $R2 "$(addOrReinstall)"
    StrCpy $R3 "$(uninstallApp)"
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$(chooseMaintenanceOption)"
  ; Upgrading
  \${ElseIf} $R0 = 1
    StrCpy $R1 "$(olderOrUnknownVersionInstalled)"
    StrCpy $R2 "$(uninstallBeforeInstalling)"
    StrCpy $R3 "$(dontUninstall)"
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$(choowHowToInstall)"
  ; Downgrading
  \${ElseIf} $R0 = -1
    StrCpy $R1 "$(newerVersionInstalled)"
    StrCpy $R2 "$(uninstallBeforeInstalling)"
    !if "\${ALLOWDOWNGRADES}" == "true"
      StrCpy $R3 "$(dontUninstall)"
    !else
      StrCpy $R3 "$(dontUninstallDowngrade)"
    !endif
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$(choowHowToInstall)"
  \${Else}
    Abort
  \${EndIf}

  ; Skip showing the page if passive
  ;
  ; Note that we don't call this earlier at the begining
  ; of this function because we need to populate some variables
  ; related to current installed version if detected and whether
  ; we are downgrading or not.
  \${If} $PassiveMode = 1
    Call PageLeaveReinstall
  \${Else}
    nsDialogs::Create 1018
    Pop $R4
    \${IfThen} $(^RTL) = 1 \${|} nsDialogs::SetRTL $(^RTL) \${|}

    \${NSD_CreateLabel} 0 0 100% 24u $R1
    Pop $R1

    \${NSD_CreateRadioButton} 30u 50u -30u 8u $R2
    Pop $R2
    \${NSD_OnClick} $R2 PageReinstallUpdateSelection

    \${NSD_CreateRadioButton} 30u 70u -30u 8u $R3
    Pop $R3
    ; Disable this radio button if downgrading and downgrades are disabled
    !if "\${ALLOWDOWNGRADES}" == "false"
      \${IfThen} $R0 = -1 \${|} EnableWindow $R3 0 \${|}
    !endif
    \${NSD_OnClick} $R3 PageReinstallUpdateSelection

    ; Check the first radio button if this the first time
    ; we enter this page or if the second button wasn't
    ; selected the last time we were on this page
    \${If} $ReinstallPageCheck <> 2
      SendMessage $R2 \${BM_SETCHECK} \${BST_CHECKED} 0
    \${Else}
      SendMessage $R3 \${BM_SETCHECK} \${BST_CHECKED} 0
    \${EndIf}

    \${NSD_SetFocus} $R2
    nsDialogs::Show
  \${EndIf}
FunctionEnd
Function PageReinstallUpdateSelection
  \${NSD_GetState} $R2 $R1
  \${If} $R1 == \${BST_CHECKED}
    StrCpy $ReinstallPageCheck 1
  \${Else}
    StrCpy $ReinstallPageCheck 2
  \${EndIf}
FunctionEnd
Function PageLeaveReinstall
  \${NSD_GetState} $R2 $R1

  ; If migrating from Wix, always uninstall
  \${If} $WixMode = 1
    Goto reinst_uninstall
  \${EndIf}

  ; In update mode, always proceeds without uninstalling
  \${If} $UpdateMode = 1
    Goto reinst_done
  \${EndIf}

  ; $R0 holds whether same(0)/upgrading(1)/downgrading(-1) version
  ; $R1 holds the radio buttons state:
  ;   1 => first choice was selected
  ;   0 => second choice was selected
  \${If} $R0 = 0 ; Same version, proceed
    \${If} $R1 = 1              ; User chose to add/reinstall
      Goto reinst_done
    \${Else}                    ; User chose to uninstall
      Goto reinst_uninstall
    \${EndIf}
  \${ElseIf} $R0 = 1 ; Upgrading
    \${If} $R1 = 1              ; User chose to uninstall
      Goto reinst_uninstall
    \${Else}
      Goto reinst_done         ; User chose NOT to uninstall
    \${EndIf}
  \${ElseIf} $R0 = -1 ; Downgrading
    \${If} $R1 = 1              ; User chose to uninstall
      Goto reinst_uninstall
    \${Else}
      Goto reinst_done         ; User chose NOT to uninstall
    \${EndIf}
  \${EndIf}`;

const UPSTREAM_UNCONFIRM_BLOCK = `; Uninstaller Pages
; 1. Confirm uninstall page
Var DeleteAppDataCheckbox
Var DeleteAppDataCheckboxState
!define /ifndef WS_EX_LAYOUTRTL         0x00400000
!define MUI_PAGE_CUSTOMFUNCTION_SHOW un.ConfirmShow
Function un.ConfirmShow ; Add add a \`Delete app data\` check box
  ; $1 inner dialog HWND
  ; $2 window DPI
  ; $3 style
  ; $4 x
  ; $5 y
  ; $6 width
  ; $7 height
  FindWindow $1 "#32770" "" $HWNDPARENT ; Find inner dialog
  System::Call "user32::GetDpiForWindow(p r1) i .r2"
  \${If} $(^RTL) = 1
    StrCpy $3 "\${__NSD_CheckBox_EXSTYLE} | \${WS_EX_LAYOUTRTL}"
    IntOp $4 50 * $2
  \${Else}
    StrCpy $3 "\${__NSD_CheckBox_EXSTYLE}"
    IntOp $4 0 * $2
  \${EndIf}
  IntOp $5 100 * $2
  IntOp $6 400 * $2
  IntOp $7 25 * $2
  IntOp $4 $4 / 96
  IntOp $5 $5 / 96
  IntOp $6 $6 / 96
  IntOp $7 $7 / 96
  System::Call 'user32::CreateWindowEx(i r3, w "\${__NSD_CheckBox_CLASS}", w "$(deleteAppData)", i \${__NSD_CheckBox_STYLE}, i r4, i r5, i r6, i r7, p r1, i0, i0, i0) i .s'
  Pop $DeleteAppDataCheckbox
  SendMessage $HWNDPARENT \${WM_GETFONT} 0 0 $1
  SendMessage $DeleteAppDataCheckbox \${WM_SETFONT} $1 1
FunctionEnd
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE un.ConfirmLeave
Function un.ConfirmLeave
  SendMessage $DeleteAppDataCheckbox \${BM_GETCHECK} 0 0 $DeleteAppDataCheckboxState
FunctionEnd`;

test("the customized NSIS template only changes process checks, uninstaller handoff guard, and data-safe upgrade/uninstall pages", () => {
  const config = JSON.parse(read("../tauri.conf.json"));
  assert.equal(config.bundle.windows.nsis.installMode, "currentUser");
  const file = "../" + config.bundle.windows.nsis.template;
  let upstream = read(file);

  const reinstallStart = upstream.indexOf("; 4. Custom page to ask user whether to preserve user data (default) or clean install");
  const reinstallEnd = upstream.indexOf("\n\n  reinst_uninstall:");
  assert.ok(reinstallStart >= 0 && reinstallEnd > reinstallStart, "customized PageReinstall/PageLeaveReinstall block");
  upstream = upstream.slice(0, reinstallStart) + UPSTREAM_REINSTALL_BLOCK + upstream.slice(reinstallEnd);

  const unconfirmStart = upstream.indexOf("; Uninstaller Pages\n; 1. Confirm uninstall page\nVar DeleteAppDataCheckbox");
  const unconfirmEnd = upstream.indexOf("\n!define MUI_PAGE_CUSTOMFUNCTION_PRE un.SkipIfPassive");
  assert.ok(unconfirmStart >= 0 && unconfirmEnd > unconfirmStart, "customized un.ConfirmShow/un.ConfirmLeave block");
  upstream = upstream.slice(0, unconfirmStart) + UPSTREAM_UNCONFIRM_BLOCK + upstream.slice(unconfirmEnd);

  const onInitPrefix = "Function .onInit\n  StrCpy $WipeUserDataOnInstall 0\n\n";
  assert.ok(upstream.includes(onInitPrefix), ".onInit initializes WipeUserDataOnInstall to 0");
  upstream = upstream.replace(onInitPrefix, "Function .onInit\n");

  const unOnInitPrefix = "Function un.onInit\n  StrCpy $DeleteAppDataCheckboxState 0\n\n";
  assert.ok(upstream.includes(unOnInitPrefix), "un.onInit initializes DeleteAppDataCheckboxState to 0");
  upstream = upstream.replace(unOnInitPrefix, "Function un.onInit\n");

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

test("upgrading and reinstalling default to preserving user data and never pre-select wiping data", () => {
  const nsi = read("../installer/nsis/installer.nsi");
  const lang = read("../installer/nsis/SimpChinese.nsh");
  const pageReinstall = nsi.split("Function PageReinstall\n")[1].split("\nFunctionEnd")[0];
  const pageLeave = nsi.split("Function PageLeaveReinstall\n")[1].split("\nFunctionEnd")[0];

  // Upgrade & reinstall map Radio 1 to preserve data and Radio 2 to destructive clean install.
  assert.match(pageReinstall, /\$\{If\} \$R0 = 0[\s\S]*?StrCpy \$R2 "\$\(keepUserDataReinstall\)"[\s\S]*?StrCpy \$R3 "\$\(cleanInstallWipeData\)"/);
  assert.match(pageReinstall, /\$\{ElseIf\} \$R0 = 1[\s\S]*?StrCpy \$R2 "\$\(keepUserDataUpgrade\)"[\s\S]*?StrCpy \$R3 "\$\(cleanInstallWipeData\)"/);

  // Default state checks ReinstallKeepRadio, explicitly unchecks ReinstallCleanRadio, and hides the red warning.
  assert.match(
    pageReinstall,
    /\$\{If\} \$ReinstallPageCheck <> 2\n\s+StrCpy \$ReinstallPageCheck 1\n\s+StrCpy \$WipeUserDataOnInstall 0\n\s+SendMessage \$ReinstallKeepRadio \$\{BM_SETCHECK\} \$\{BST_CHECKED\} 0\n\s+SendMessage \$ReinstallCleanRadio \$\{BM_SETCHECK\} \$\{BST_UNCHECKED\} 0\n\s+ShowWindow \$ReinstallWipeWarnLabel \$\{SW_HIDE\}\n\s+\$\{NSD_SetFocus\} \$ReinstallKeepRadio/,
  );

  // PageLeaveReinstall defaults to in-place upgrade without uninstalling or wiping data.
  assert.match(pageLeave, /StrCpy \$WipeUserDataOnInstall 0/);
  assert.match(pageLeave, /\$\{If\} \$UpdateMode = 1\n\s+\$\{OrIf\} \$PassiveMode = 1\n\s+Goto reinst_done/);
  assert.match(
    pageLeave,
    /\$\{If\} \$R0 = 0\n\s+\$\{OrIf\} \$R0 = 1\n\s+\$\{If\} \$R1 == \$\{BST_CHECKED\}\n\s+MessageBox MB_ICONEXCLAMATION\|MB_YESNO\|MB_DEFBUTTON2 "\$\(confirmWipeUserData\)" IDYES \+2\n\s+Abort\n\s+StrCpy \$WipeUserDataOnInstall 1\n\s+\$\{EndIf\}\n\s+Goto reinst_done/,
  );

  // Copy clearly explains what is preserved by default and marks clean install as dangerous.
  assert.match(lang, /LangString keepUserDataUpgrade \$\{LANG_SIMPCHINESE\} "保留原有用户数据（推荐）"/);
  assert.match(lang, /LangString keepUserDataDetail \$\{LANG_SIMPCHINESE\} ".*对话记录.*记忆.*模型\/IM 配置.*技能.*工作区.*"/);
  assert.match(lang, /LangString cleanInstallWipeData \$\{LANG_SIMPCHINESE\} "全新安装 \/ 清除原有用户数据（危险）"/);
});

test("selecting clean install shows a red 0xCC0000 warning and requires MB_DEFBUTTON2 secondary confirmation", () => {
  const nsi = read("../installer/nsis/installer.nsi");
  const lang = read("../installer/nsis/SimpChinese.nsh");
  const pageReinstall = nsi.split("Function PageReinstall\n")[1].split("\nFunctionEnd")[0];
  const updateSel = nsi.split("Function PageReinstallUpdateSelection\n")[1].split("\nFunctionEnd")[0];

  assert.match(pageReinstall, /\$\{NSD_CreateLabel\}[^\n]+"\$\(wipeUserDataWarning\)"\n\s+Pop \$ReinstallWipeWarnLabel\n\s+SetCtlColors \$ReinstallWipeWarnLabel 0xCC0000 transparent/);
  assert.match(updateSel, /\$\{NSD_GetState\} \$ReinstallCleanRadio \$R1/);
  assert.match(updateSel, /ShowWindow \$ReinstallWipeWarnLabel \$\{SW_SHOW\}/);
  assert.match(updateSel, /StrCpy \$WipeUserDataOnInstall 0\n\s+ShowWindow \$ReinstallWipeWarnLabel \$\{SW_HIDE\}/);

  assert.match(
    lang,
    /LangString wipeUserDataWarning \$\{LANG_SIMPCHINESE\} "⚠️ 危险操作：此选项将永久删除你原有的全部对话记录、记忆、API 密钥与个人配置，且无法恢复！"/,
  );
  assert.match(lang, /LangString confirmWipeUserData \$\{LANG_SIMPCHINESE\} ".*危险操作二次确认.*永久删除.*无法恢复.*"/);
});

test("uninstaller defaults to keeping user data, renders red warning, requires MB_DEFBUTTON2 confirmation, and removes default-YES data wipe prompt", () => {
  const nsi = read("../installer/nsis/installer.nsi");
  const hooks = read("../installer/nsis/hooks.nsh");
  const unShow = nsi.split("Function un.ConfirmShow")[1].split("\nFunctionEnd")[0];
  const unLeave = nsi.split("Function un.ConfirmLeave\n")[1].split("\nFunctionEnd")[0];
  const preUninstall = hooks.split("!macro NSIS_HOOK_PREUNINSTALL\n")[1].split("!macroend")[0];
  const wipeMacro = hooks.split("!macro WipeHermesUserDataIfConfirmed\n")[1].split("!macroend")[0];

  assert.match(unShow, /SendMessage \$DeleteAppDataCheckbox \$\{BM_SETCHECK\} \$\{BST_UNCHECKED\} 0/);
  assert.match(unShow, /SetCtlColors \$DeleteAppDataWarnLabel 0xCC0000 transparent/);
  assert.match(
    unLeave,
    /SendMessage \$DeleteAppDataCheckbox \$\{BM_GETCHECK\} 0 0 \$DeleteAppDataCheckboxState\n\s+\$\{If\} \$DeleteAppDataCheckboxState == \$\{BST_CHECKED\}\n\s+MessageBox MB_ICONEXCLAMATION\|MB_YESNO\|MB_DEFBUTTON2 "\$\(confirmWipeUserDataUninstall\)" IDYES \+2\n\s+Abort\n\s+\$\{EndIf\}/,
  );

  // Old unsafe MessageBox MB_YESNO (defaulting to YES) must be gone from NSIS_HOOK_PREUNINSTALL.
  assert.doesNotMatch(preUninstall, /MessageBox\s+MB_YESNO/);
  assert.match(
    preUninstall,
    /\$\{IfNot\} \$\{Silent\}\n\s+\$\{AndIf\} \$DeleteAppDataCheckboxState = 1\n\s+\$\{AndIf\} \$UpdateMode <> 1\n\s+\$\{AndIf\} \$PassiveMode <> 1\n\s+IfFileExists "\$INSTDIR\\data\\\*.\*" 0 hermes_keep_userdata\n\s+RMDir \/r "\$INSTDIR\\data"/,
  );

  // Install-time wipe is strictly gated on explicit opt-in and forbidden in silent/passive/update runs.
  assert.match(
    wipeMacro,
    /\$\{IfNot\} \$\{Silent\}\n\s+\$\{AndIf\} \$WipeUserDataOnInstall = 1\n\s+\$\{AndIf\} \$UpdateMode <> 1\n\s+\$\{AndIf\} \$PassiveMode <> 1/,
  );
  assert.match(wipeMacro, /RMDir \/r "\$INSTDIR\\data"/);
  assert.match(wipeMacro, /RMDir \/r "\$APPDATA\\\$\{BUNDLEID\}"/);
  assert.match(wipeMacro, /RMDir \/r "\$LOCALAPPDATA\\\$\{BUNDLEID\}"/);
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
  assert.deepEqual(declared, [
    "bundled-curated-skills", "bundled-plugins", "bundled-runtime", "bundled-skills", "dashboard", "webapp-dist",
  ]);
  assert.equal(config.bundle.resources["static/bundled-curated-skills/"], "bundled-curated-skills/");

  assert.equal(config.bundle.resources["static/webapp-dist/"], "webapp-dist/");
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
  // Uninstall removes the packaged files and empty ancestors via the Tauri manifest.
  const uninstall = template.split("\nSection Uninstall\n")[1].split("\nSectionEnd")[0];
  assert.match(uninstall, /{{#each resources}}\s+Delete "\$INSTDIR\\\\{{this\.\[1\]}}"/);
  assert.match(uninstall, /{{#each resources_ancestors}}\s+RMDir \/REBOOTOK "\$INSTDIR\\\\{{this}}"/);
});

test("install and uninstall always drain both managed roots before resources or wipe", () => {
  const hooks = read("../installer/nsis/hooks.nsh");
  for (const action of ["PREINSTALL", "PREUNINSTALL"]) {
    const body = hooks.split("!macro NSIS_HOOK_" + action + "\n")[1].split("!macroend")[0].trim();
    assert.match(body, /^!insertmacro HermesProcessAction DrainManagedGateway "\$INSTDIR"\n\s+\$\{If\} \$R0 != 0\n\s+SetErrorLevel 2\n\s+Abort "[^"]+"\n\s+\$\{EndIf\}/);
    assert.equal(body.match(/DrainManagedGateway/g).length, 1);
    if (action === "PREINSTALL") {
      assert.ok(body.indexOf("CheckResources") > body.indexOf("DrainManagedGateway"));
      assert.ok(body.indexOf("WipeHermesUserDataIfConfirmed") > body.indexOf("DrainManagedGateway"));
    } else {
      assert.ok(body.indexOf("RMDir /r") > body.indexOf("DrainManagedGateway"));
    }
  }
  const helper = read("../installer/nsis/install-process.ps1");
  const probe = helper.split("if ($Action -eq 'DrainManagedGateway') {")[1].split("} elseif")[0];
  assert.ok(probe.includes("Join-Path $root 'data'"));
  assert.ok(probe.includes("Join-Path $env:APPDATA 'cn.org.hermesagent.desktop\\runtime'"));
  assert.match(helper, /foreach \(\$dir in \$roots\) \{ Stop-ManagedGateway \$dir \}/);
  assert.ok(helper.indexOf("if ($Action -eq 'DrainManagedGateway')") < helper.indexOf("Test-Path -LiteralPath $path"));
  const drain = helper.split("function Stop-ManagedGateway")[1].split("\n}\n")[0];
  for (const literal of ["'gateway-runtime'", "'host-state'", "'lifecycle.lock'", "$lock.Lock(0, 1)",
    "'gateway.pid'", "'hermes-home'", "'.gateway-planned-stop.json'", "$record.start_time",
    "target_start_time", "ImageUnder($handle, $dir)", "WaitForExit($waitMs)", "$lock.Dispose()",
    "Test-GatewayLocked $gatewayHome", "Join-Path $gatewayHome 'gateway.lock'", "TryPauseGateway"]) {
    assert.ok(drain.includes(literal), literal);
  }
  assert.ok(drain.indexOf("TryPauseGateway") < drain.indexOf(".gateway-planned-stop.json"));
  const fallback = drain.slice(drain.indexOf("} else {", drain.indexOf("TryPauseGateway")));
  assert.ok(Number(fallback.match(/\$waitMs = (\d+)/)?.[1]) > 40000);
  assert.match(helper, /Open\(\$recordPath, 'Open', 'Read', \[IO.FileShare\]::ReadWrite -bor \[IO.FileShare\]::Delete\)/);
  assert.match(helper, /function Test-GatewayLocked\(\$gatewayHome\)\s*\{\s*\$file = Join-Path \$gatewayHome 'gateway\.lock'/);
  const pipe = helper.split("public static bool TryPauseGateway")[1].split("public static void CheckDeleteAccess")[0];
  for (const verification of ["GetNamedPipeServerProcessId", "GetNamedPipeServerSessionId", "TokenUser(gateway.Handle", "serverElevated"]) {
    assert.ok(pipe.includes(verification) && pipe.indexOf(verification) < pipe.indexOf("pipe.WriteAsync"), verification);
  }
  assert.doesNotMatch(drain, /Start-Process|\.Kill\(|\.exe|&\s*\$/i);
});

test("PowerShell compiles the installer helper and derives the same canonical pipe names as Core", (t) => {
  const shell = process.platform === "win32" ? "powershell.exe" : "pwsh";
  if (process.platform !== "win32" && spawnSync(shell, ["-Version"]).error?.code === "ENOENT") {
    t.skip("PowerShell is unavailable");
    return;
  }
  const root = mkdtempSync(join(tmpdir(), "hermes-pipe-name-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const script = join(root, "check.ps1");
  const source = read("../installer/nsis/install-process.ps1");
  const native = source.slice(source.indexOf("Add-Type -TypeDefinition"), source.indexOf("function Get-InstallProcess"));
  const paths = ["\\\\?\\C:\\USERS\\ENZO\\.hermes", "D:/Desktop Data/Hermes-Home", "C:\\用户\\Alice\\档案", "\\\\?\\UNC\\Server\\Share\\Hermes"];
  writeFileSync(script, "\uFEFF$ErrorActionPreference = 'Stop'\n" + native
    + paths.map((path) => "[HermesInstallFile]::GatewayPipeName('" + path + "')").join("\n"));
  const result = spawnSync(shell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "RemoteSigned", "-File", script], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split(/\r?\n/), [
    "hermes-gateway-8301298e08ac6e34", "hermes-gateway-1906558f9e5942e0",
    "hermes-gateway-d3ad1fa702a94318", "hermes-gateway-f29e3e981115eabe",
  ]);
});

function drainFixture(t) {
  const root = mkdtempSync(join(tmpdir(), "hermes-nsis-drain-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const script = join(root, "install-process.ps1");
  writeFileSync(script, read("../installer/nsis/install-process.ps1"));
  const data = join(root, "data");
  const roaming = join(root, "roaming", "cn.org.hermesagent.desktop", "runtime");
  for (const runtime of [data, roaming]) mkdirSync(join(runtime, "hermes-home"), { recursive: true });
  function run(claimPath) {
    const env = { ...process.env, APPDATA: join(root, "roaming"), HERMES_NSIS_TARGET: join(root, "hermes-agent-cn-desktop.exe") };
    let args = ["-File", script, "-Action", "DrainManagedGateway"];
    if (claimPath) {
      // Match ProfileOwnership.reserve: an open O_RDWR file with msvcrt's
      // byte-range lock while another process runs the real installer script.
      const hold = [
        "$ErrorActionPreference = 'Stop'",
        "$file = [IO.File]::Open($env:CLAIM_FILE, 'Open', 'ReadWrite', [IO.FileShare]::ReadWrite)",
        "try {",
        "  $file.Lock(1048576, 1)",
        "  & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File $env:HELPER -Action DrainManagedGateway",
        "  exit $LASTEXITCODE",
        "} finally { $file.Dispose() }",
      ].join("\n");
      env.CLAIM_FILE = claimPath;
      env.HELPER = script;
      args = ["-EncodedCommand", Buffer.from(hold, "utf16le").toString("base64")];
    }
    const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "RemoteSigned", ...args],
      { env, encoding: "utf8", timeout: 20000 });
    if (result.error) throw result.error;
    return result;
  }
  return { data, roaming, run };
}

test("a missing desktop exe ignores stale PID files but refuses a mismatched locked owner in either root", { skip: process.platform !== "win32" }, (t) => {
  const { data, roaming, run } = drainFixture(t);
  const clean = run();
  assert.equal(clean.status, 0, clean.stderr);
  for (const runtime of [data, roaming]) {
    const state = join(runtime, "gateway-runtime");
    const home = join(runtime, "hermes-home");
    const claim = join(home, "gateway.lock");
    const pidFile = join(state, "gateway.pid");
    assert.equal(readFileSync(join(state, "host-state", "lifecycle.lock")).length, 0);
    const stale = JSON.stringify({ kind: "hermes-gateway", pid: process.pid, start_time: 1, hermes_home: home });
    writeFileSync(claim, stale);
    writeFileSync(pidFile, stale);
    assert.equal(run().status, 0);
    const mismatch = run(claim);
    assert.equal(mismatch.status, 1);
    assert.match(mismatch.stderr, /Gateway PID, birth, home or image mismatch/);
    writeFileSync(pidFile, "{");
    assert.equal(run().status, 0);
    assert.equal(run(claim).status, 1);
    rmSync(pidFile);
    assert.equal(run(claim).status, 1, "use the home lock record before gateway.pid is published");
    assert.throws(() => readFileSync(join(home, ".gateway-planned-stop.json")), { code: "ENOENT" });
  }
});

test("installer sends force only to the pinned pipe peer and falls back to a marker when absent", { skip: process.platform !== "win32" }, async (t) => {
  const { data, run } = drainFixture(t);
  const home = realpathSync.native(join(data, "hermes-home"));
  const marker = join(home, ".gateway-planned-stop.json");
  const record = join(data, "gateway-runtime", "gateway.pid");
  mkdirSync(join(data, "gateway-runtime"));
  const executable = join(data, "node.exe");
  copyFileSync(process.execPath, executable);
  const name = "\\\\.\\pipe\\hermes-gateway-" + createHash("sha256").update(home.toLowerCase()).digest("hex").slice(0, 16);
  const fixture = [
    "const fs = require('node:fs');",
    "const ready = () => console.log('ready');",
    "if (process.env.LISTEN === 'yes') {",
    "  const server = require('node:net').createServer((socket) => {",
    "    let line = '';",
    "    socket.on('data', bytes => {",
    "      line += bytes.toString();",
    "      if (!line.includes('\\n')) return;",
    "      fs.writeFileSync('received.json', line);",
    "      const reply = {protocol:1, id:1, ok:true, result:{pid:process.pid, force:true, pausing:true}};",
    "      socket.end(JSON.stringify(reply) + '\\n');",
    "      server.close();",
    "    });",
    "  }).listen(process.env.PIPE_NAME, ready);",
    "} else {",
    "  const timer = setInterval(() => { if (fs.existsSync(process.env.MARKER)) clearInterval(timer); }, 50);",
    "  ready();",
    "}",
  ].join("\n");
  for (const listen of ["yes", "wrong-peer", "no"]) {
    const child = spawn(executable, ["-e", fixture], { cwd: data, env: { ...process.env, LISTEN: listen, PIPE_NAME: name, MARKER: marker } });
    const exited = once(child, "exit");
    try {
      await once(child.stdout, "data", { signal: AbortSignal.timeout(10000) });
      const time = spawnSync("powershell.exe", ["-NoProfile", "-Command",
        "$t = (Get-Process -Id " + child.pid + ").StartTime.ToUniversalTime().ToFileTimeUtc(); [Math]::Round((($t - 116444736000000000L) / 10000000.0) * 100.0)"],
      { encoding: "utf8" });
      assert.equal(time.status, 0, time.stderr);
      const start = Number(time.stdout.trim()) + 1; // Python/Win32 centisecond rounding tolerance
      writeFileSync(record, JSON.stringify({ kind: "hermes-gateway", pid: child.pid, start_time: start, hermes_home: home }));
      if (listen === "wrong-peer") {
        // The verified process is alive, but a different same-user process
        // created the pipe. No request or marker may reach either process.
        let received = false;
        const other = createServer((socket) => {
          socket.on("data", () => { received = true; });
          socket.on("error", () => socket.destroy());
        });
        other.listen(name);
        await once(other, "listening");
        try {
          const refused = run();
          assert.equal(refused.status, 1, refused.stderr);
          assert.match(refused.stderr, /Unverified gateway pipe server/);
          assert.throws(() => readFileSync(marker), { code: "ENOENT" });
        } finally {
          await new Promise((resolve) => other.close(resolve));
        }
        assert.equal(received, false);
        continue;
      }
      const result = run();
      assert.equal(result.status, 0, result.stderr);
      // WaitForExit must already have completed before success.
      assert.equal((await Promise.race([exited, once(AbortSignal.timeout(2000), "abort")]))[0], 0);
      if (listen === "yes") {
        assert.deepEqual(JSON.parse(readFileSync(join(data, "received.json"), "utf8")),
          { protocol: 1, id: 1, verb: "pause-for-update", params: { force: true } });
        assert.throws(() => readFileSync(marker), { code: "ENOENT" });
      } else {
        const stop = JSON.parse(readFileSync(marker, "utf8"));
        assert.equal(stop.target_pid, child.pid);
        assert.equal(stop.target_start_time, start);
      }
    } finally {
      if (child.exitCode === null) child.kill();
      await exited;
    }
  }
});

test("constrained PowerShell permits a fresh install and protects an existing copy", (t) => {
  const shell = process.platform === "win32" ? "powershell.exe" : "pwsh";
  if (process.platform !== "win32" && spawnSync(shell, ["-Version"]).error?.code === "ENOENT") {
    t.skip("PowerShell is unavailable");
    return;
  }
  const root = mkdtempSync(join(tmpdir(), "hermes-installer-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const target = join(root, "hermes-agent-cn-desktop.exe");
  // Keep the helper in the runspace whose language mode this test sets.
  const helper = read("../installer/nsis/install-process.ps1");
  const script = join(root, "install-process.ps1");
  writeFileSync(script, helper);
  const command = "$ExecutionContext.SessionState.LanguageMode = 'ConstrainedLanguage'\n"
    + "& $env:HERMES_TEST_SCRIPT -Action $env:HERMES_TEST_ACTION\nexit $LASTEXITCODE";
  const encoded = Buffer.from(command, "utf16le").toString("base64");
  function run(action) {
    const result = spawnSync(shell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "RemoteSigned", "-EncodedCommand", encoded], {
      env: { ...process.env, APPDATA: root, HERMES_TEST_SCRIPT: script, HERMES_TEST_ACTION: action, HERMES_NSIS_TARGET: target }, encoding: "utf8",
    });
    if (result.error) throw result.error;
    return result.status;
  }
  assert.equal(run("Inspect"), 0);
  assert.equal(run("DrainManagedGateway"), 0);
  mkdirSync(join(root, "data", "hermes-home"), { recursive: true });
  assert.equal(run("DrainManagedGateway"), 13);
  assert.equal(run("CheckResources"), 0);
  mkdirSync(join(root, "webapp-dist"));
  assert.equal(run("CheckResources"), 13);
  writeFileSync(target, "existing");
  assert.equal(run("Inspect"), 13);
  assert.equal(readFileSync(target, "utf8"), "existing");
});

const customBuild = {
  HERMES_DESKTOP_APP_IDENTIFIER: "org.example.reader",
  HERMES_DESKTOP_PRODUCT_NAME: "Example Reader",
  HERMES_DESKTOP_RUNTIME_DIR_NAME: "org.example.reader.state",
  HERMES_DESKTOP_RUNTIME_ROOT_ENV: "EXAMPLE_READER_ROOT",
  HERMES_DESKTOP_INSTALL_DATA_DIR: "reader-data",
  HERMES_DESKTOP_WINDOWS_RUN_VALUE: "ExampleReader",
  HERMES_DESKTOP_UI_SCHEME: "readerui",
  HERMES_DESKTOP_UPDATER_PUBKEY: "test-public-key",
};

test("Community uses the original Tauri config and byte-identical installer scripts", () => {
  assert.deepEqual(prepareTauriConfig({}), []);
  const config = JSON.parse(read("../tauri.conf.json"));
  assert.equal(config.identifier, community.app_identifier);
  assert.equal(config.productName, community.product_name);
  assert.equal(config.plugins.updater.pubkey, community.updater_pubkey);
  assert.deepEqual(config.plugins.updater.endpoints, []);
  assert.equal(config.bundle.windows.nsis.installerHooks, "installer/nsis/hooks.nsh");
  const scripts = renderWindowsScripts(resolveAppIdentity({}));
  for (const [file, source] of Object.entries(scripts)) {
    const folder = file.startsWith("windows-") ? "./templates/" : "../installer/nsis/";
    assert.deepEqual(Buffer.from(source), readFileSync(new URL(folder + file, import.meta.url)));
  }
});

test("the bundle uses only its own hooks, process helper, Run key and launch environment", (t) => {
  const root = mkdtempSync(join(tmpdir(), "identity build "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [flag, path] = prepareTauriConfig(customBuild, root);
  assert.equal(flag, "--config");
  const config = JSON.parse(readFileSync(path, "utf8"));
  const build = { ...customBuild, TAURI_ENV_PLATFORM: "windows", TAURI_CONFIG: JSON.stringify(config) };
  assert.deepEqual(cargoIdentity(build).config, config);
  assert.throws(() => cargoIdentity({ ...build, TAURI_CONFIG: "{}" }), /--config/);
  assert.throws(() => cargoIdentity({ ...build, HERMES_DESKTOP_WINDOWS_RUN_VALUE: "Other" }), /installer hooks/);
  assert.equal(config.identifier, "org.example.reader");
  assert.equal(config.mainBinaryName, "org.example.reader");
  assert.equal(config.productName, "Example Reader");
  assert.equal(config.plugins.updater.pubkey, "test-public-key");
  assert.match(config.app.security.csp, /readerui: http:\/\/readerui\.localhost/);
  assert.doesNotMatch(config.app.security.csp, /hermesui/);
  const hooksPath = config.bundle.windows.nsis.installerHooks;
  const hooks = readFileSync(hooksPath, "utf8");
  const helper = readFileSync(join(dirname(hooksPath), "install-process.ps1"), "utf8");
  const launch = readFileSync(join(dirname(hooksPath), "windows-hot-update-launch.ps1"), "utf8");
  for (const text of [hooks, helper, launch, JSON.stringify(config)]) {
    assert.doesNotMatch(text, /cn\.org\.hermesagent\.desktop|HermesAgentCNDesktop|HERMES_DESKTOP_RUNTIME_ROOT/i);
  }
  assert.ok(hooks.includes('"${__FILEDIR__}\\install-process.ps1"'));
  assert.equal(hooks.match(/"ExampleReader"/g)?.length, 3);
  assert.equal(hooks.match(/\$INSTDIR\\reader-data/g)?.length, 6);
  const cleanupLine = 'RMDir /r "$APPDATA\\org.example.reader.state\\runtime"';
  assert.equal(hooks.match(/RMDir \/r "\$APPDATA\\org\.example\.reader\.state\\runtime"/g)?.length, 2);
  // Both custom AppData cleanups must run under SetShellVarContext current.
  const wipeMacro = hooks.slice(
    hooks.indexOf("!macro WipeHermesUserDataIfConfirmed"),
    hooks.indexOf("!macro NSIS_HOOK_PREINSTALL"),
  );
  assert.ok(
    wipeMacro.indexOf("SetShellVarContext current") !== -1 &&
      wipeMacro.indexOf("SetShellVarContext current") < wipeMacro.indexOf(cleanupLine) &&
      wipeMacro.indexOf(cleanupLine) < wipeMacro.indexOf("!insertmacro SetContext"),
  );
  const preuninstallMacro = hooks.slice(hooks.indexOf("!macro NSIS_HOOK_PREUNINSTALL"));
  assert.ok(
    preuninstallMacro.indexOf("SetShellVarContext current") !== -1 &&
      preuninstallMacro.indexOf("SetShellVarContext current") < preuninstallMacro.indexOf(cleanupLine) &&
      preuninstallMacro.indexOf(cleanupLine) < preuninstallMacro.indexOf("!insertmacro SetContext"),
  );
  assert.equal(helper.match(/'org\.example\.reader\.state\\runtime'/g)?.length, 2);
  assert.equal(helper.match(/'reader-data'/g)?.length, 2);
  assert.doesNotMatch(helper, /'data'/);
  assert.ok(launch.includes("$env:EXAMPLE_READER_ROOT = $runtime"));
  assert.ok(launch.includes("StartsWith($runtime.TrimEnd('\\') + '\\',"));
  // A custom product name mentioning the legacy Run value must not break template counts.
  const tricky = renderWindowsScripts(resolveAppIdentity({
    ...customBuild,
    HERMES_DESKTOP_PRODUCT_NAME: "Example HermesAgentCNDesktop",
  }));
  assert.equal(tricky["hooks.nsh"].match(/"ExampleReader"/g)?.length, 3);
});

test("a custom drain and quit leave initialized sibling roots untouched", (t) => {
  const shell = process.platform === "win32" ? "powershell.exe" : "pwsh";
  if (process.platform !== "win32" && spawnSync(shell, ["-Version"]).error?.code === "ENOENT") {
    t.skip("PowerShell is unavailable");
    return;
  }
  const root = mkdtempSync(join(tmpdir(), "isolated-installer-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const appdata = join(root, "roaming");
  const identity = resolveAppIdentity(customBuild);
  const scripts = renderWindowsScripts(identity);
  const helper = scripts["install-process.ps1"];
  const env = { ...process.env, APPDATA: appdata, HERMES_NSIS_TARGET: join(root, "reader.exe") };
  function run(source, ...args) {
    const path = join(root, "check.ps1");
    writeFileSync(path, source);
    const result = spawnSync(shell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "RemoteSigned", "-File", path, ...args],
      { env, encoding: "utf8", timeout: 20000 });
    assert.equal(result.status, 0, result.stderr);
  }
  const dirs = (app) => [join(root, app.install_data_dir), join(appdata, app.runtime_dir_name, "runtime")];
  for (const path of dirs(community)) mkdirSync(join(path, "hermes-home"), { recursive: true });
  // With only sibling roots, this must exit before native process inspection.
  run(helper, "-Action", "DrainManagedGateway");
  for (const path of dirs(identity)) mkdirSync(join(path, "hermes-home"), { recursive: true });
  const quit = helper.slice(helper.indexOf("function Send-GracefulQuitSignal"), helper.indexOf("function Test-GatewayLocked"));
  run("$ErrorActionPreference = 'Stop'\n" + quit + "\nSend-GracefulQuitSignal (Split-Path -LiteralPath $env:HERMES_NSIS_TARGET)");
  for (const path of dirs(identity)) assert.match(readFileSync(join(path, "quit-request.json"), "utf8"), /nsis-installer/);
  for (const path of dirs(community)) {
    for (const file of ["quit-request.json", "gateway-runtime/host-state/lifecycle.lock"]) {
      assert.throws(() => readFileSync(join(path, file)), { code: "ENOENT" });
    }
  }
});

test("the checkout launcher selects both explicit and derived keys before touching any process", (t) => {
  const shell = process.platform === "win32" ? "powershell.exe" : "pwsh";
  if (process.platform !== "win32" && spawnSync(shell, ["-Version"]).error?.code === "ENOENT") {
    t.skip("PowerShell is unavailable");
    return;
  }
  const root = mkdtempSync(join(tmpdir(), "launcher-check-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of ["scripts/app-identity.mjs", "scripts/windows-hot-update-launch.ps1",
    "scripts/templates/windows-hot-update-launch.ps1", "installer/nsis/hooks.nsh",
    "installer/nsis/install-process.ps1", "src/identity/defaults.json", "tauri.conf.json"]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    copyFileSync(new URL("../" + file, import.meta.url), join(root, file));
  }
  for (const input of [
    { HERMES_DESKTOP_RUNTIME_ROOT_ENV: "EXAMPLE_SMOKE_ROOT" },
    { HERMES_DESKTOP_APP_IDENTIFIER: "org.example.smoke" },
  ]) {
    // The standalone script rejects an empty token before any process access.
    const result = spawnSync(shell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "RemoteSigned",
      "-File", join(root, "scripts/windows-hot-update-launch.ps1"), "-AppExe", join(root, "unused.exe"),
      "-RuntimeRoot", join(root, "unused"), "-Endpoint", "https://example.test", "-DeviceId", "unused"],
      { encoding: "utf8", timeout: 20000, env: {
        ...process.env, ...input, HERMES_SHELL_UPDATE_TOKEN: "",
        PATH: dirname(process.execPath) + delimiter + process.env.PATH,
      } });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /HERMES_SHELL_UPDATE_TOKEN is required/);
    const out = join(root, "target/desktop-identity");
    const [subdir] = readdirSync(out);
    const contents = readFileSync(join(out, subdir, "windows-hot-update-launch.ps1"), "utf8");
    assert.ok(contents.includes("$env:" + resolveAppIdentity(input).runtime_root_env + " = $runtime"));
    assert.doesNotMatch(contents, /HERMES_DESKTOP_RUNTIME_ROOT/);
    rmSync(out, { recursive: true });
  }
});
