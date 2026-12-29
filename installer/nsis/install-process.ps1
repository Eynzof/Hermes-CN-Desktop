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
    $resourceDirs = foreach ($name in 'bundled-runtime', 'dashboard', 'webapp-dist', 'bundled-skills', 'bundled-curated-skills', 'bundled-plugins') {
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
using System.IO.Pipes;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Security.Principal;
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

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe, out uint pid);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetNamedPipeServerSessionId(SafePipeHandle pipe, out uint session);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool GetTokenInformation(IntPtr token, int kind, out int value, int size, out int returned);

    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    static string TokenUser(IntPtr process, out bool elevated) {
        IntPtr token;
        if (!OpenProcessToken(process, 8, out token)) // TOKEN_QUERY
            throw new Win32Exception(Marshal.GetLastWin32Error());
        try {
            int value, size;
            if (!GetTokenInformation(token, 20, out value, 4, out size) || size != 4) // TokenElevation
                throw new Win32Exception(Marshal.GetLastWin32Error());
            elevated = value != 0;
            using (var identity = new WindowsIdentity(token)) { return identity.User.Value; }
        } finally { CloseHandle(token); }
    }

    // Match gateway.control_socket.windows_pipe_name. NamedPipeClientStream
    // supplies the local \\.\pipe\ prefix itself.
    public static string GatewayPipeName(string finalHome) {
        string home = finalHome.Replace('/', '\\').ToLowerInvariant();
        if (home.StartsWith(@"\\?\unc\", StringComparison.Ordinal)) home = @"\\" + home.Substring(8);
        else if (home.StartsWith(@"\\?\", StringComparison.Ordinal)) home = home.Substring(4);
        using (var sha = SHA256.Create()) {
            byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes(home));
            return "hermes-gateway-" + BitConverter.ToString(hash, 0, 8).Replace("-", "").ToLowerInvariant();
        }
    }

    // Only an unavailable listener permits the marker fallback. Refusal,
    // identity mismatch and all failures on a connected pipe abort the action.
    public static bool TryPauseGateway(Process gateway, string finalHome, out string reply) {
        reply = null;
        using (var self = Process.GetCurrentProcess())
        using (var pipe = new NamedPipeClientStream(".", GatewayPipeName(finalHome), PipeDirection.InOut,
                PipeOptions.Asynchronous, TokenImpersonationLevel.Identification)) {
            bool ownElevated, serverElevated;
            string user = TokenUser(self.Handle, out ownElevated);
            string serverUser = TokenUser(gateway.Handle, out serverElevated);
            if (user != serverUser || (!ownElevated && serverElevated) || self.SessionId != gateway.SessionId)
                throw new UnauthorizedAccessException("Gateway user, elevation or session mismatch");
            try { pipe.Connect(1500); }
            catch (TimeoutException) { return false; }
            catch (FileNotFoundException) { return false; }
            uint pid, session;
            if (!GetNamedPipeServerProcessId(pipe.SafePipeHandle, out pid) || pid != gateway.Id ||
                !GetNamedPipeServerSessionId(pipe.SafePipeHandle, out session) || session != self.SessionId ||
                gateway.HasExited)
                throw new UnauthorizedAccessException("Unverified gateway pipe server");

            byte[] request = Encoding.UTF8.GetBytes(
                "{\"protocol\":1,\"id\":1,\"verb\":\"pause-for-update\",\"params\":{\"force\":true}}\n");
            if (!pipe.WriteAsync(request, 0, request.Length).Wait(2000))
                throw new TimeoutException("Gateway pipe write timed out");
            // Core's pause handler may wait five seconds for the event loop.
            var timer = Stopwatch.StartNew();
            byte[] buffer = new byte[512 * 1024 + 1];
            int used = 0;
            while (used < buffer.Length) {
                int left = 7000 - (int)timer.ElapsedMilliseconds;
                if (left <= 0) throw new TimeoutException("Gateway pause timed out");
                var read = pipe.ReadAsync(buffer, used, buffer.Length - used);
                if (!read.Wait(left)) throw new TimeoutException("Gateway pause timed out");
                if (read.Result == 0) throw new EndOfStreamException("Incomplete gateway pause reply");
                int newline = Array.IndexOf(buffer, (byte)10, used, read.Result);
                used += read.Result;
                if (newline < 0) continue;
                if (newline != used - 1) throw new InvalidDataException("Multiple gateway replies");
                reply = new UTF8Encoding(false, true).GetString(buffer, 0, newline);
                return true;
            }
            throw new InvalidDataException("Oversized gateway pause reply");
        }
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

function Test-GatewayLocked($gatewayHome) {
    $file = Join-Path $gatewayHome 'gateway.lock'
    if (-not (Test-Path -LiteralPath $file)) { return $false }
    $stream = [IO.File]::Open($file, 'Open', 'ReadWrite', [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete)
    try {
        # Core's msvcrt lock is beyond its JSON record.
        try { $stream.Lock(1048576, 1) } catch [IO.IOException] { return $true }
        $stream.Unlock(1048576, 1)
        return $false
    } finally { $stream.Dispose() }
}

function Read-GatewayRecord($recordPath) {
    # The lock owner's O_RDWR handle remains open throughout shutdown.
    $file = [IO.File]::Open($recordPath, 'Open', 'Read', [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete)
    try {
        if ($file.Length -ge 1048576) { throw 'Invalid gateway record length' }
        $reader = [IO.StreamReader]::new($file, [Text.UTF8Encoding]::new($false, $true))
        try { $record = $reader.ReadToEnd() | ConvertFrom-Json }
        finally { $reader.Dispose() }
    } finally { $file.Dispose() }
    if ($record.kind -cne 'hermes-gateway' -or $record.purpose -or
        ($record.pid -isnot [int] -and $record.pid -isnot [long]) -or $record.pid -le 1 -or
        ($record.start_time -isnot [int] -and $record.start_time -isnot [long]) -or $record.start_time -le 0 -or
        [string]::IsNullOrWhiteSpace($record.hermes_home)) {
        throw 'Missing or invalid gateway identity'
    }
    return $record
}

function Stop-ManagedGateway($dir) {
    $gatewayHome = Join-Path $dir 'hermes-home'
    $runtime = Join-Path $dir 'gateway-runtime'
    $hostState = Join-Path $runtime 'host-state'
    $null = [IO.Directory]::CreateDirectory($hostState)
    $lock = [IO.File]::Open((Join-Path $hostState 'lifecycle.lock'), 'OpenOrCreate', 'ReadWrite', [IO.FileShare]::ReadWrite)
    $gateway = $null
    try {
        # Overlaps Rust's whole-file LockFileEx. A competing lifecycle
        # operation causes installation to abort before any cleanup.
        $lock.Lock(0, 1)
        $pidFile = Join-Path $runtime 'gateway.pid'
        $locked = Test-GatewayLocked $gatewayHome
        try {
            $claim = if ($locked) { Read-GatewayRecord (Join-Path $gatewayHome 'gateway.lock') }
            if (Test-Path -LiteralPath $pidFile) { $record = Read-GatewayRecord $pidFile }
            elseif ($locked) { $record = $claim }
            else {
                if (Test-GatewayLocked $gatewayHome) { throw 'Gateway starting during check' }
                return
            }
            $gateway = [Diagnostics.Process]::GetProcessById([int]$record.pid)
            $handle = $gateway.Handle
            $finalHome = [HermesInstallFile]::FinalPath($gatewayHome)
            $seconds = ($gateway.StartTime.ToUniversalTime().ToFileTimeUtc() - 116444736000000000L) / 10000000.0
            $birth = [Math]::Round($seconds * 100.0)
            if ([Math]::Abs($birth - [long]$record.start_time) -gt 1 -or
                -not [HermesInstallFile]::ImageUnder($handle, $dir) -or
                [HermesInstallFile]::FinalPath($record.hermes_home) -ne $finalHome -or
                $finalHome -ne ([HermesInstallFile]::FinalPath($dir) + '\hermes-home') -or
                ($locked -and ($claim.pid -ne $gateway.Id -or
                    [Math]::Abs($birth - [long]$claim.start_time) -gt 1 -or
                    [HermesInstallFile]::FinalPath($claim.hermes_home) -ne $finalHome))) {
                throw 'Gateway PID, birth, home or image mismatch'
            }
        } catch {
            # An unlocked, stale PID record may contain a recycled PID or
            # invalid JSON. Never let it block an upgrade or signal that PID.
            if ($locked -or (Test-GatewayLocked $gatewayHome)) { throw }
            return
        }

        [string]$line = ''
        if ([HermesInstallFile]::TryPauseGateway($gateway, $finalHome, [ref]$line)) {
            $ack = $line | ConvertFrom-Json
            if ($ack.protocol -ne 1 -or $ack.id -ne 1 -or $ack.ok -ne $true -or
                $ack.result.pid -ne $gateway.Id -or $ack.result.force -ne $true -or
                ($ack.result.pausing -ne $true -and $ack.result.already_stopping -ne $true)) {
                throw 'Unconfirmed gateway pause'
            }
            $waitMs = 35000
        } else {
            # No listener. Allow the marker watcher, cron drain and teardown
            # their full budgets before refusing to touch the installation.
            $waitMs = 50000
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
        }
        if (-not $gateway.WaitForExit($waitMs)) { throw 'Managed gateway drain timed out' }
        if (Test-GatewayLocked $gatewayHome) { throw 'Another gateway is active' }
    } finally {
        if ($null -ne $gateway) { $gateway.Dispose() }
        $lock.Dispose()
    }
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
