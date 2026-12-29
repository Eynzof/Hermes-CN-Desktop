[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$AppExe,
  [Parameter(Mandatory = $true)][string]$RuntimeRoot,
  [Parameter(Mandatory = $true)][string]$Endpoint,
  [Parameter(Mandatory = $true)][string]$DeviceId,
  [string]$Channel = "prototype",
  [int]$CdpPort = 9222
)

$ErrorActionPreference = "Stop"
# A checkout can launch the same standalone script emitted by a custom build.
# The Community launcher needs no Node installation.
$launcher = Join-Path $PSScriptRoot 'templates/windows-hot-update-launch.ps1'
if ($env:HERMES_DESKTOP_APP_IDENTIFIER -or $env:HERMES_DESKTOP_RUNTIME_ROOT_ENV) {
  $launcher = & node (Join-Path $PSScriptRoot 'app-identity.mjs') --windows-launcher
  if ($LASTEXITCODE -ne 0 -or -not $launcher) { throw "Cannot resolve the desktop runtime root variable" }
}
& $launcher @PSBoundParameters
