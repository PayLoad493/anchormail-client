$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$makensis = Get-ChildItem -Path (Join-Path $env:LOCALAPPDATA 'electron-builder\Cache') -Recurse -Filter 'makensis.exe' -ErrorAction SilentlyContinue |
  Where-Object { $_.VersionInfo.FileDescription -or $_.FullName -match 'nsis' } |
  Sort-Object LastWriteTimeUtc -Descending |
  Select-Object -First 1 -ExpandProperty FullName
if (-not $makensis) {
  $makensis = Join-Path $env:LOCALAPPDATA 'electron-builder\Cache\nsis-3.0.4.1\nsis-3.0.4.1-1mx3n\makensis.exe'
}
$installerScript = Join-Path $projectRoot 'installer\AnchorMailBootstrapper.nsi'
$outputDir = Join-Path $projectRoot 'release\nsis-web'
$outputFile = Join-Path $outputDir 'AnchorMail-Bootstrapper-next.exe'
$version = (Get-Content -Raw (Join-Path $projectRoot 'package.json') | ConvertFrom-Json).version

if (-not (Test-Path -LiteralPath $outputDir)) {
  New-Item -ItemType Directory -Path $outputDir | Out-Null
}

if (-not (Test-Path -LiteralPath $makensis)) {
  throw "NSIS compiler was not found at $makensis. Run npm run dist:bootstrapper once first."
}

Push-Location (Split-Path -Parent $installerScript)
try {
  & $makensis "/DOUTPUT_FILE=$outputFile" "/DRELEASE_VERSION=$version" $installerScript
  if ($LASTEXITCODE -ne 0) { throw 'AnchorMail setup manager build failed.' }
} finally {
  Pop-Location
}
