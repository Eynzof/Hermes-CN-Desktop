# Called by the installer and uninstaller under the current user's identity.
param([ValidateSet('Inspect', 'Close', 'CheckResources', 'CheckTarget', 'UninstallerDigest', 'CheckLegacy')][string]$Action)
$ErrorActionPreference = 'Stop'

$path = $env:HERMES_NSIS_TARGET
$root = Split-Path -LiteralPath $path
if ($Action -eq 'UninstallerDigest') {
    $digest = Get-FileHash -LiteralPath (Join-Path $root 'uninstall.exe') -Algorithm SHA256
    Write-Host -NoNewline $digest.Hash
    exit 0
}
if ($Action -eq 'CheckResources') {
    $resourceDirs = foreach ($name in 'bundled-runtime', 'dashboard', 'webapp-dist', 'bundled-skills', 'bundled-plugins') {
        $dir = Join-Path $root $name
        if (Test-Path -LiteralPath $dir -PathType Container) { $dir }
    }
    if (-not $resourceDirs) { exit 0 }
} elseif ($Action -ne 'CheckLegacy' -and -not (Test-Path -LiteralPath $path)) {
    exit 0
}
# Existing installations require native process and file checks.
if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') { exit 13 }

Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class HermesInstallFile {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern uint GetLongPathName(string path, StringBuilder buffer, uint size);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateFile(string name, uint access, uint share,
        IntPtr security, uint disposition, uint flags, IntPtr template);

    public static string LongPath(string path) {
        var buffer = new StringBuilder(32768);
        uint length = GetLongPathName(Path.GetFullPath(path), buffer, (uint)buffer.Capacity);
        if (length == 0 || length >= buffer.Capacity)
            throw new Win32Exception(Marshal.GetLastWin32Error());
        return buffer.ToString();
    }

    public static void CheckDeleteAccess(string path) {
        const uint delete = 0x10000, shareAll = 7, openExisting = 3;
        const uint directory = 0x02000000, openReparsePoint = 0x00200000;
        using (var file = CreateFile(path, delete, shareAll, IntPtr.Zero, openExisting,
                                     directory | openReparsePoint, IntPtr.Zero)) {
            if (file.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
        }
    }
}
'@

function Get-InstallProcess($target, [switch]$OtherDirectory) {
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $name = [IO.Path]::GetFileName($target)
    # WMI supplies 64-bit executable paths even for a 32-bit installer.
    foreach ($item in Get-CimInstance Win32_Process -Filter "Name='$name'") {
        if (-not $item.ExecutablePath) { continue }
        try { $image = [HermesInstallFile]::LongPath($item.ExecutablePath) }
        catch [ComponentModel.Win32Exception] {
            if ($_.Exception.NativeErrorCode -in 2, 3) { continue }
            throw
        }
        $sameImage = [string]::Equals($target, $image, [StringComparison]::OrdinalIgnoreCase)
        if ($sameImage -eq [bool]$OtherDirectory) { continue }
        if ((Invoke-CimMethod -InputObject $item -MethodName GetOwnerSid).Sid -ne $sid) { continue }
        if ($OtherDirectory) { $image; continue }
        $process = Get-Process -Id $item.ProcessId -ErrorAction SilentlyContinue
        if ($null -eq $process) { continue }
        # Keep the handle open until the operation finishes and reject PID reuse.
        $null = $process.Handle
        if ([Math]::Abs(($process.StartTime - $item.CreationDate).TotalMilliseconds) -ge 1) {
            $process.Dispose()
            continue
        }
        $process
    }
}

function Send-GracefulQuitSignal($installRoot) {
    $written = @()
    $candidates = @(
        (Join-Path $installRoot 'data')
    )
    if ($env:APPDATA) {
        $candidates += (Join-Path $env:APPDATA 'cn.org.hermesagent.desktop\runtime')
    }
    $payload = "{`"reason`":`"nsis-installer`",`"pid`":$PID}`n"
    foreach ($dir in ($candidates | Select-Object -Unique)) {
        if (-not (Test-Path -LiteralPath $dir -PathType Container)) { continue }
        # Only signal roots that belong to a live/initialized Hermes desktop runtime.
        $hasMarker = (Test-Path -LiteralPath (Join-Path $dir 'desktop-instance.lock')) -or
            (Test-Path -LiteralPath (Join-Path $dir 'desktop-owner.json')) -or
            (Test-Path -LiteralPath (Join-Path $dir 'hermes-home'))
        if (-not $hasMarker) { continue }
        $signalPath = Join-Path $dir 'quit-request.json'
        $tmpPath = Join-Path $dir ("quit-request.$PID.tmp")
        try {
            [IO.File]::WriteAllText($tmpPath, $payload, [Text.UTF8Encoding]::new($false))
            Move-Item -LiteralPath $tmpPath -Destination $signalPath -Force
            $written += $signalPath
        } catch {
            if (Test-Path -LiteralPath $tmpPath) { Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue }
        }
    }
    return $written
}

try {
    if ($Action -eq 'CheckLegacy') {
        $uninstaller = Join-Path $root 'uninstall.exe'
        if ($env:HERMES_NSIS_SCOPED_DIGEST -and [IO.File]::Exists($uninstaller) -and
            $env:HERMES_NSIS_REGISTERED_UNINSTALLER.Trim('"') -eq $uninstaller -and
            (Get-FileHash -LiteralPath $uninstaller -Algorithm SHA256).Hash -eq $env:HERMES_NSIS_SCOPED_DIGEST) {
            exit 0
        }
        $target = if ([IO.File]::Exists($path)) { [HermesInstallFile]::LongPath($path) } else { [IO.Path]::GetFullPath($path) }
        $other = Get-InstallProcess $target -OtherDirectory | Select-Object -First 1
        if ($other) { [Console]::Out.Write($other); exit 11 }
        exit 12
    }
    if ($Action -eq 'CheckTarget') {
        if ([IO.File]::Exists($path)) {
            $file = [IO.File]::Open($path, 'Open', 'Write', [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete)
            $file.Dispose()
        }
        exit 0
    }
    if ($Action -eq 'CheckResources') {
        foreach ($dir in $resourceDirs) {
            [HermesInstallFile]::CheckDeleteAccess($dir)
            Get-ChildItem -LiteralPath $dir -Force -Recurse -ErrorAction Stop | ForEach-Object {
                [HermesInstallFile]::CheckDeleteAccess($_.FullName)
            }
        }
        exit 0
    }
    $target = [HermesInstallFile]::LongPath($path)
    $items = @(Get-InstallProcess $target)
    if ($Action -eq 'Inspect') {
        if ($items.Count) { exit 10 }
        exit 0
    }
    # Prefer the graceful quit-request.json channel (instance.rs) so tray-resident
    # Hermes instances flush SQLite/gateway/dashboard cleanly instead of intercepting
    # CloseMainWindow (WM_CLOSE) as hide-to-tray and forcing a hard Kill.
    $quitSignals = @(Send-GracefulQuitSignal $root)
    if ($quitSignals.Count -gt 0) {
        $deadline = [DateTime]::UtcNow.AddMilliseconds(6000)
        while ([DateTime]::UtcNow -lt $deadline) {
            $alive = $false
            foreach ($process in $items) {
                if (-not $process.HasExited) { $alive = $true; break }
            }
            if (-not $alive) { break }
            Start-Sleep -Milliseconds 150
        }
    }
    foreach ($process in $items) {
        if (-not $process.HasExited) { $null = $process.CloseMainWindow() }
    }
    try {
        foreach ($process in $items) {
            try {
                if (-not $process.HasExited -and -not $process.WaitForExit(3500)) {
                    $process.Kill()
                    if (-not $process.WaitForExit(5000)) { throw 'Application is still running' }
                }
            } finally { $process.Dispose() }
        }
    } finally {
        foreach ($signalPath in $quitSignals) {
            if (Test-Path -LiteralPath $signalPath) {
                Remove-Item -LiteralPath $signalPath -Force -ErrorAction SilentlyContinue
            }
        }
    }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
exit 0
