; Tauri NSIS installer hooks — Hermes Agent CN Desktop
;
; A fresh Windows install keeps all of its growing data (kernel runtime,
; sessions, config, caches, WebView2) under "$INSTDIR\data" so that choosing a
; non-C: install drive actually keeps data off C: (see runtime_root() in
; src/process/runtime.rs). That folder is created at runtime and is NOT part of
; the installer's file manifest, so upgrades and uninstalls preserve it by
; default. User data is ONLY removed if the user explicitly opts into wiping it
; AND confirms the MB_DEFBUTTON2 secondary warning dialog.

!define HERMES_PROCESS_HELPER "${__FILEDIR__}\install-process.ps1"

!macro HermesProcessAction action directory
  InitPluginsDir
  File "/oname=$PLUGINSDIR\hermes-install-process.ps1" "${HERMES_PROCESS_HELPER}"
  System::Call 'kernel32::SetEnvironmentVariableW(w "HERMES_NSIS_TARGET", w "${directory}\${MAINBINARYNAME}.exe")'
  nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "$PLUGINSDIR\hermes-install-process.ps1" -Action ${action}'
  Pop $R0
  Pop $R1
  ${If} $R0 == 13
    MessageBox MB_OK|MB_ICONSTOP "当前 PowerShell 策略限制了对现有 Hermes 安装的检查。请联系管理员完成更新或卸载。" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend

!macro CheckHermesInstallProcess directory stopCommand
  !insertmacro HermesProcessAction Inspect "${directory}"
  ${If} $R0 != 0
    nsis_tauri_utils::StrReplace "$(failedToKillApp)" "{{product_name}}" "${PRODUCTNAME}"
    Pop $R3
    ${If} $R0 == 10
      ${IfNot} ${Silent}
      ${AndIf} $PassiveMode != 1
        nsis_tauri_utils::StrReplace "$(appRunningOkKill)" "{{product_name}}" "${PRODUCTNAME}"
        Pop $R2
        MessageBox MB_OKCANCEL $R2 IDOK +3
        SetErrorLevel 1
        ${stopCommand}
      ${EndIf}
      !insertmacro HermesProcessAction Close "${directory}"
    ${EndIf}
    ${If} $R0 != 0
      ; The maintenance page is hidden while it hands off to the old uninstaller.
      !if "${stopCommand}" == "Quit"
        MessageBox MB_OK|MB_ICONSTOP "$R3" /SD IDOK
        SetErrorLevel 2
        Quit
      !else
        SetErrorLevel 2
        Abort $R3
      !endif
    ${EndIf}
  ${EndIf}
!macroend

; An older uninstaller can close every same-name app owned by this user.
!macro GuardHermesUninstallHandoff
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R7
  ReadRegStr $R7 SHCTX "${MANUPRODUCTKEY}" "HermesScopedUninstallerSHA256"
  System::Call 'kernel32::SetEnvironmentVariableW(w "HERMES_NSIS_SCOPED_DIGEST", w "$R7")'
  ; UninstallString includes quotes around the executable. Pass the register as data.
  System::Call 'kernel32::SetEnvironmentVariableW(w "HERMES_NSIS_REGISTERED_UNINSTALLER", w R1)'
  !insertmacro HermesProcessAction CheckLegacy "$4"
  ${If} $R0 == 11
    IfSilent +2
    MessageBox MB_OK|MB_ICONEXCLAMATION "旧版卸载程序会关闭另一份正在运行的 Hermes。请先关闭以下程序，然后重试：$\r$\n$R1"
    SetErrorLevel 2
    Quit
  ${ElseIf} $R0 == 12
    !insertmacro CheckHermesInstallProcess "$4" Quit
  ${ElseIf} $R0 != 0
    MessageBox MB_OK|MB_ICONSTOP "无法检查旧版安装目录，请关闭 Hermes 后重试。" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  Pop $R7
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
  ; $R0 is the version comparison of the maintenance page: 0 means the user chose
  ; to uninstall. Otherwise a new version follows, so keep the login item.
  ${If} $R0 <> 0
    StrCpy $R1 "$R1 /KEEPAUTOSTART"
  ${EndIf}
  ; Reading the optional digest of a legacy install sets the NSIS error flag.
  ; ExecWait must report only its own launch failure to the maintenance page.
  ClearErrors
!macroend

; Bundled resources are replaced as a whole. The installer only writes the
; files of this build, so files that an older build shipped and this one
; dropped stayed behind, and the desktop copies each directory into the
; runtime: plugins of a 0.23 test build broke cn.25's WeChat, QQ and Signal
; adapters on Windows (Hermes-CN-Core FORK_NOTES P-092). Keep the list equal
; to the directory resources in tauri.conf.json and to CheckResources.
!macro RemoveHermesBundledResource name
  ${If} ${FileExists} "$INSTDIR\${name}\*.*"
    ClearErrors
    RMDir /r "$INSTDIR\${name}"
    ${If} ${Errors}
      SetErrorLevel 2
      Abort "无法替换旧版内置资源，请关闭 Hermes 后重试安装。"
    ${EndIf}
  ${EndIf}
!macroend

!macro WipeHermesUserDataIfConfirmed
  ${IfNot} ${Silent}
  ${AndIf} $WipeUserDataOnInstall = 1
  ${AndIf} $UpdateMode <> 1
  ${AndIf} $PassiveMode <> 1
    IfFileExists "$INSTDIR\data\*.*" 0 +2
      RMDir /r "$INSTDIR\data"
    SetShellVarContext current
    RMDir /r "$APPDATA\${BUNDLEID}"
    RMDir /r "$LOCALAPPDATA\${BUNDLEID}"
    !insertmacro SetContext
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro HermesProcessAction DrainManagedGateway "$INSTDIR"
  ${If} $R0 != 0
    SetErrorLevel 2
    Abort "无法确认后台内核已经退出。请停止后台内核后重试。"
  ${EndIf}
  ; Check every file first so a locked one cannot leave a half-removed copy.
  !insertmacro HermesProcessAction CheckResources "$INSTDIR"
  ${If} $R0 != 0
    SetErrorLevel 2
    Abort "无法替换旧版内置资源，请关闭 Hermes 后重试安装。"
  ${EndIf}
  !insertmacro RemoveHermesBundledResource "bundled-runtime"
  !insertmacro RemoveHermesBundledResource "dashboard"
  !insertmacro RemoveHermesBundledResource "webapp-dist"
  !insertmacro RemoveHermesBundledResource "bundled-skills"
  !insertmacro RemoveHermesBundledResource "bundled-curated-skills"
  !insertmacro RemoveHermesBundledResource "bundled-plugins"
  !insertmacro WipeHermesUserDataIfConfirmed
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro HermesProcessAction UninstallerDigest "$INSTDIR"
  ${If} $R0 == 0
    WriteRegStr SHCTX "${MANUPRODUCTKEY}" "HermesScopedUninstallerSHA256" "$R1"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegValue SHCTX "${MANUPRODUCTKEY}" "HermesScopedUninstallerSHA256"
  DeleteRegKey /ifempty SHCTX "${MANUPRODUCTKEY}"
!macroend

!macro CheckHermesTargetWritable
  !insertmacro HermesProcessAction CheckTarget "$INSTDIR"
  ${If} $R0 != 0
    SetErrorLevel 2
    Abort "无法替换旧版内置资源，请关闭 Hermes 后重试安装。"
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro HermesProcessAction DrainManagedGateway "$INSTDIR"
  ${If} $R0 != 0
    SetErrorLevel 2
    Abort "无法确认后台内核已经退出。请停止后台内核后重试。"
  ${EndIf}
  ; Only remove "$INSTDIR\data" when the user explicitly checked the wipe
  ; checkbox on the confirm page AND confirmed the secondary MB_DEFBUTTON2
  ; warning dialog. Default uninstall, upgrades, passive, and silent runs
  ; always preserve user data.
  ${IfNot} ${Silent}
  ${AndIf} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
  ${AndIf} $PassiveMode <> 1
    IfFileExists "$INSTDIR\data\*.*" 0 hermes_keep_userdata
      RMDir /r "$INSTDIR\data"
    hermes_keep_userdata:
  ${EndIf}
  ; 真正卸载时才删掉指向这里的开机自启记录（src/autostart.rs）。应用内更新带 /UPDATE，
  ; 手动运行新安装包、先卸载再安装时带 /KEEPAUTOSTART（GuardHermesUninstallHandoff）。
  ClearErrors
  ${GetOptions} $CMDLINE "/KEEPAUTOSTART" $R3
  ${If} ${Errors}
  ${AndIf} $UpdateMode <> 1
    ReadRegStr $R0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "HermesAgentCNDesktop"
    StrCpy $R1 '"$INSTDIR\'
    StrLen $R2 $R1
    StrCpy $R0 $R0 $R2
    ${If} $R0 == $R1
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "HermesAgentCNDesktop"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "HermesAgentCNDesktop"
    ${EndIf}
  ${EndIf}
!macroend
