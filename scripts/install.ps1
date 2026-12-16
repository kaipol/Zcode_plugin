# zcode-suite one-click installer for Windows (PowerShell).
# usage: powershell -ExecutionPolicy Bypass -File scripts\install.ps1 [-Only modelhub|zcodeplus|sessionrewind] [-ForceClose] [-Resources <dir>]
#        [-Provider <id> -HeaderPreset <name>] [-Header <Name:Value[]>] [-ClearHeaders]
param(
  [string]$Only = "",
  [switch]$ForceClose,
  [string]$Resources = "",
  [string]$Provider = "",
  [string]$HeaderPreset = "",
  [string[]]$Header = @(),
  [switch]$ClearHeaders
)
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")

$node = (Get-Command node -ErrorAction SilentlyContinue)
if (-not $node) { Write-Host "[x] Node.js >= 18 required: https://nodejs.org" -ForegroundColor Red; exit 1 }
# Get-Command's .Version is the file version (System.Version) and is unrelated
# to the node runtime version — ask node itself.
$nodeVersion = (& node --version 2>$null)
if (-not $nodeVersion -or ($nodeVersion -notmatch '^v(\d+)')) {
  Write-Host "[x] 无法运行或解析 node 版本（输出: $nodeVersion）。请确认 Node.js >= 18: https://nodejs.org" -ForegroundColor Red
  exit 1
}
$major = [int]$Matches[1]
if ($major -lt 18) { Write-Host "[x] Node.js >= 18 required (current $nodeVersion)" -ForegroundColor Red; exit 1 }

# $args is a reserved automatic variable in PowerShell — never assign to it.
$cliArgs = @()
if ($Only) { $cliArgs += @("--only", $Only) }
if ($ForceClose) { $cliArgs += "--force-close" }
if ($Resources) { $cliArgs += @("--resources", $Resources) }
$configureHeaders = $HeaderPreset -or $ClearHeaders -or ($Header.Count -gt 0)
if ($configureHeaders) {
  if (-not $Provider) { Write-Host "[x] -Provider is required when setting request headers." -ForegroundColor Red; exit 1 }
  $cliArgs += @("--provider", $Provider)
  if ($HeaderPreset) { $cliArgs += @("--header-preset", $HeaderPreset) }
  if ($ClearHeaders) { $cliArgs += "--clear-headers" }
  foreach ($headerValue in $Header) { $cliArgs += @("--header", $headerValue) }
}

Write-Host "[i] install model-hub + zcode+ + session rewind; refresh builtin model rules (revision = 9999) on every install"
node bin/zcode-suite.mjs install @cliArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host "[i] done. Fully quit and restart ZCode to load all features and model rules."
