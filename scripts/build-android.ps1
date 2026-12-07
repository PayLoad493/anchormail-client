$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$javaCandidates = @(
  $env:JAVA_HOME,
  'C:\Program Files\Android\Android Studio\jbr',
  'C:\Program Files\Java\latest',
  'C:\Program Files\Java\jdk-21',
  'C:\Program Files\Java\jdk-21.0.11',
  'C:\Program Files\Eclipse Adoptium\jdk-21.0.0.0-hotspot',
  'C:\Program Files\Eclipse Adoptium\jdk-17.0.0.0-hotspot'
) | Where-Object { $_ -and (Test-Path -LiteralPath (Join-Path $_ 'bin\java.exe')) }

$javaHome = $javaCandidates | Where-Object {
  $javaExecutable = Join-Path $_ 'bin\java.exe'
  $versionOutput = & cmd.exe /d /c "`"$javaExecutable`" -version 2>&1" | Out-String
  $versionOutput -match 'version "(?:1\.)?(1[7-9]|2[0-9])(?:\.|\")'
} | Select-Object -First 1

if (-not $javaHome) {
  throw 'Android builds require JDK 17 or newer. Install JDK 17/21 or set JAVA_HOME to a compatible JDK.'
}

$env:JAVA_HOME = $javaHome
$env:Path = "$(Join-Path $javaHome 'bin');$env:Path"

Push-Location $projectRoot
try {
  npm run build
  if ($LASTEXITCODE -ne 0) { throw 'Web build failed.' }

  $version = (Get-Content -Raw (Join-Path $projectRoot 'package.json') | ConvertFrom-Json).version

  $capConfig = Join-Path $projectRoot 'capacitor.config.json'
  $capJson = Get-Content -Raw $capConfig | ConvertFrom-Json
  if (-not $capJson.plugins.CapacitorUpdater) { $capJson.plugins | Add-Member -NotePropertyName CapacitorUpdater -NotePropertyValue @{} -Force }
  $capJson.plugins.CapacitorUpdater.version = $version
  [System.IO.File]::WriteAllText($capConfig, ($capJson | ConvertTo-Json -Depth 10), (New-Object System.Text.UTF8Encoding($false)))
  Write-Output "CapacitorUpdater native version synced to $version"

  $buildGradle = Join-Path $projectRoot 'android\app\build.gradle'
  $gradleText = Get-Content -Raw $buildGradle
  $parts = $version -split '\.'
  if ($parts.Count -lt 3) { throw "Invalid app version '$version' - expected x.y.z semver." }
  $numericCode = ([int]$parts[0] * 10000) + ([int]$parts[1] * 100) + [int]$parts[2]
  $gradleText = $gradleText -replace '(versionCode\s+)\d+', ('${1}' + $numericCode)
  $gradleText = $gradleText -replace '(versionName\s+")\d+\.\d+\.\d+(")', ('${1}' + $version + '${2}')
  [System.IO.File]::WriteAllText($buildGradle, $gradleText, (New-Object System.Text.UTF8Encoding($false)))
  Write-Output "build.gradle versionCode/versionName synced to $numericCode / $version"

  npx cap sync android
  if ($LASTEXITCODE -ne 0) { throw 'Capacitor Android sync failed.' }

  # Secrets live outside the (OneDrive-synced) project folder, next to the
  # update signing key. Override with ANCHORMAIL_SECRETS_DIR.
  $secretsDir = if ($env:ANCHORMAIL_SECRETS_DIR) { $env:ANCHORMAIL_SECRETS_DIR } else { Join-Path $env:USERPROFILE '.anchormail' }
  $googleServices = Join-Path $secretsDir 'firebase-private\google-services.json'
  if (-not (Test-Path -LiteralPath $googleServices)) { throw "$googleServices is required for Android push notifications." }
  Copy-Item -LiteralPath $googleServices -Destination (Join-Path $projectRoot 'android\app\google-services.json') -Force

  Push-Location (Join-Path $projectRoot 'android')
  try {
    .\gradlew.bat assembleDebug
    if ($LASTEXITCODE -ne 0) { throw 'Android APK build failed.' }
  } finally {
    Pop-Location
  }

  $apk = Join-Path $projectRoot 'android\app\build\outputs\apk\debug\app-debug.apk'
  if (-not (Test-Path -LiteralPath $apk)) { throw 'Gradle completed without producing an APK.' }
  Copy-Item -LiteralPath $apk -Destination (Join-Path $projectRoot 'release\AnchorMail.apk') -Force

  $version = (Get-Content -Raw (Join-Path $projectRoot 'package.json') | ConvertFrom-Json).version
  $mobileBundle = Join-Path $projectRoot "release\anchor-mail-mobile-$version.zip"
  if (Test-Path -LiteralPath $mobileBundle) { Remove-Item -LiteralPath $mobileBundle -Force }
  node (Join-Path $PSScriptRoot 'zip-mobile-bundle.mjs') (Join-Path $projectRoot 'dist') $mobileBundle
  if ($LASTEXITCODE -ne 0) { throw 'Mobile bundle zip failed.' }
} finally {
  Pop-Location
}
