# Called by the installer and uninstaller under the current user's identity.
param([ValidateSet('Inspect', 'Close', 'DrainManagedGateway', 'CheckResources', 'CheckTarget', 'UninstallerDigest', 'CheckLegacy')][string]$Action)
$ErrorActionPreference = 'Stop'

$path = $env:HERMES_NSIS_TARGET
$root = Split-Path -LiteralPath $path
if ($Action -eq 'UninstallerDigest') {
    $digest = Get-FileHash -LiteralPath (Join-Path $root 'uninstall.exe') -Algorithm SHA256
    Write-Host -NoNewline $digest.Hash
    exit 0
}
if ($Action -eq 'DrainManagedGateway') {
    # The UI may have exited, or its executable may already be gone.
    $roots = @((Join-Path $root 'data'))
    if (-not $env:APPDATA) { exit 1 }
    $roots += Join-Path $env:APPDATA 'cn.org.hermesagent.desktop\runtime'
    $roots = @($roots | Select-Object -Unique | Where-Object {
        (Test-Path -LiteralPath (Join-Path $_ 'hermes-home')) -or
        (Test-Path -LiteralPath (Join-Path $_ 'gateway-runtime'))
    })
    if (-not $roots.Count) { exit 0 }
} elseif ($Action -eq 'CheckResources') {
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

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern uint GetFinalPathNameByHandle(SafeFileHandle handle, StringBuilder path, uint size, uint flags);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder path, ref int length);

    public static string FinalPath(string path) {
        using (var file = CreateFile(path, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero)) {
            if (file.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
            var buffer = new StringBuilder(32768);
            uint n = GetFinalPathNameByHandle(file, buffer, (uint)buffer.Capacity, 0);
            if (n == 0 || n >= buffer.Capacity) throw new Win32Exception(Marshal.GetLastWin32Error());
            return buffer.ToString().TrimEnd('\\');
        }
    }

    // Query the same pinned process handle used for the creation time and wait.
    public static bool ImageUnder(IntPtr process, string root) {
        var buffer = new StringBuilder(32768);
        int n = buffer.Capacity;
        if (!QueryFullProcessImageName(process, 0, buffer, ref n))
            throw new Win32Exception(Marshal.GetLastWin32Error());
        return FinalPath(buffer.ToString()).StartsWith(FinalPath(root) + "\\", StringComparison.OrdinalIgnoreCase);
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

function Test-GatewayLocked($runtime) {
    $file = Join-Path $runtime 'gateway.lock'
    if (-not (Test-Path -LiteralPath $file)) { return $false }
    $stream = [IO.File]::Open($file, 'Open', 'ReadWrite', [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete)
    try {
        # Core's msvcrt lock is beyond its JSON record.
        try { $stream.Lock(1048576, 1) } catch [IO.IOException] { return $true }
        $stream.Unlock(1048576, 1)
        return $false
    } finally { $stream.Dispose() }
}

function Stop-ManagedGateway($dir) {
    $gatewayHome = Join-Path $dir 'hermes-home'
    $runtime = Join-Path $dir 'gateway-runtime'
    $hostState = Join-Path $runtime 'host-state'
    $null = [IO.Directory]::CreateDirectory($hostState)
    $lock = [IO.File]::Open((Join-Path $hostState 'lifecycle.lock'), 'OpenOrCreate', 'ReadWrite', [IO.FileShare]::ReadWrite)
    try {
        # Overlaps Rust's whole-file LockFileEx. A competing lifecycle
        # operation causes installation to abort before any cleanup.
        $lock.Lock(0, 1)
        $pidFile = Join-Path $runtime 'gateway.pid'
        $locked = Test-GatewayLocked $runtime
        if (-not (Test-Path -LiteralPath $pidFile)) {
            if (-not $locked) { return }
            $pidFile = Join-Path $runtime 'gateway.lock'
        }
        $record = [IO.File]::ReadAllText($pidFile) | ConvertFrom-Json
        if ($record.kind -ne 'hermes-gateway' -or [long]$record.pid -le 1 -or [long]$record.start_time -le 0) {
            throw 'Missing or invalid gateway identity'
        }
        try { $gateway = [Diagnostics.Process]::GetProcessById([int]$record.pid) }
        catch [ArgumentException] {
            if (Test-GatewayLocked $runtime) { throw 'Unknown gateway lock owner' }
            return
        }
        try {
            $handle = $gateway.Handle
            $birth = [Math]::Round(($gateway.StartTime.ToUniversalTime().ToFileTimeUtc() - 116444736000000000L) / 100000.0)
            if ($birth -ne [long]$record.start_time -or -not [HermesInstallFile]::ImageUnder($handle, $dir) -or
                [HermesInstallFile]::FinalPath($record.hermes_home) -ne [HermesInstallFile]::FinalPath($gatewayHome) -or
                [HermesInstallFile]::FinalPath($gatewayHome) -ne ([HermesInstallFile]::FinalPath($dir) + '\hermes-home')) {
                throw 'Gateway PID, birth, home or image mismatch'
            }
            $marker = Join-Path $gatewayHome '.gateway-planned-stop.json'
            $payload = @{
                target_pid = $gateway.Id
                target_start_time = [long]$record.start_time
                stopper_pid = $PID
                written_at = [DateTime]::UtcNow.ToString('o')
            } | ConvertTo-Json -Compress
            $tmp = Join-Path $gatewayHome ([IO.Path]::GetRandomFileName())
            try {
                [IO.File]::WriteAllText($tmp, $payload, [Text.UTF8Encoding]::new($false))
                if ([IO.File]::Exists($marker)) { [IO.File]::Replace($tmp, $marker, $null) }
                else { [IO.File]::Move($tmp, $marker) }
            } finally { [IO.File]::Delete($tmp) }
            if (-not $gateway.WaitForExit(35000)) { throw 'Managed gateway drain timed out' }
        } finally { $gateway.Dispose() }
        if (Test-GatewayLocked $runtime) { throw 'Another gateway is active' }
    } finally { $lock.Dispose() }
}

try {
    if ($Action -eq 'DrainManagedGateway') {
        foreach ($dir in $roots) { Stop-ManagedGateway $dir }
        exit 0
    }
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
