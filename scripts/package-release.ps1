param(
  [string]$SourceDir = (Split-Path -Parent $PSScriptRoot),
  [string]$OutputZip = "",
  [string]$NodeExe = "",
  [switch]$OnlyLauncher,
  [string]$SignedLauncherExe = ""
)

$ErrorActionPreference = "Stop"

if (-not $OutputZip) {
  $OutputZip = Join-Path $SourceDir "dist\PieDrops-Portable.zip"
}

if (-not $NodeExe) {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd -and (Test-Path $cmd.Source)) {
    $NodeExe = $cmd.Source
  } elseif (Test-Path "C:\Program Files\nodejs\node.exe") {
    $NodeExe = "C:\Program Files\nodejs\node.exe"
  }
}

if (-not $NodeExe -or -not (Test-Path $NodeExe)) {
  throw "Could not locate node.exe. Pass -NodeExe <path>."
}

$distDir = Split-Path -Parent $OutputZip
New-Item -ItemType Directory -Path $distDir -Force | Out-Null

$stagingRoot = Join-Path $env:TEMP ("piedrops-pkg-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
$staging = Join-Path $stagingRoot "PieDrops"
New-Item -ItemType Directory -Path $staging -Force | Out-Null

try {
  # Strict allowlist: never copy data/, .env, .git/, node_modules/, dist/, logs, or temp files
  $allowDirs = @("assets", "src", "public")
  foreach ($dir in $allowDirs) {
    $srcPath = Join-Path $SourceDir $dir
    if (-not (Test-Path $srcPath)) {
      throw "Missing required directory: $srcPath"
    }
    Copy-Item -Path $srcPath -Destination (Join-Path $staging $dir) -Recurse -Force
  }

  New-Item -ItemType Directory -Path (Join-Path $staging "config") -Force | Out-Null
  Copy-Item -Path (Join-Path $SourceDir "config\providers.json") -Destination (Join-Path $staging "config\providers.json") -Force

  New-Item -ItemType Directory -Path (Join-Path $staging "scripts") -Force | Out-Null
  Copy-Item -Path (Join-Path $SourceDir "scripts\tray.ps1") -Destination (Join-Path $staging "scripts\tray.ps1") -Force

  $allowFiles = @(
    "package.json",
    "README.md",
    "LICENSE",
    "Start PieDrops.bat",
    "Start PieDrops (Silent).vbs",
    "Open Dashboard.bat"
  )
  foreach ($file in $allowFiles) {
    $srcFile = Join-Path $SourceDir $file
    if (Test-Path $srcFile) {
      Copy-Item -Path $srcFile -Destination (Join-Path $staging $file) -Force
    }
  }

  # Bundle official signed Node.js binary
  $runtimeDir = Join-Path $staging "runtime"
  New-Item -ItemType Directory -Path $runtimeDir -Force | Out-Null
  Copy-Item -Path $NodeExe -Destination (Join-Path $runtimeDir "node.exe") -Force

  # Compile silent native Windows launcher (PieDrops.exe) if csc.exe is available
  $pkgMeta = Get-Content -Path (Join-Path $SourceDir "package.json") -Raw | ConvertFrom-Json
  $appVer = if ($pkgMeta.version) { [string]$pkgMeta.version } else { "1.0.0" }
  $asmVer = if ($appVer -match '^\d+\.\d+\.\d+$') { "$appVer.0" } else { "1.0.0.0" }

  $launcherAsmInfo = Join-Path $stagingRoot "LauncherAssemblyInfo.cs"
  @"
using System.Reflection;
[assembly: AssemblyTitle("PieDrops")]
[assembly: AssemblyProduct("PieDrops")]
[assembly: AssemblyVersion("$asmVer")]
[assembly: AssemblyFileVersion("$asmVer")]
[assembly: AssemblyInformationalVersion("$appVer")]
"@ | Set-Content -Path $launcherAsmInfo -Encoding UTF8

  $setupAsmInfo = Join-Path $stagingRoot "SetupAssemblyInfo.cs"
  @"
using System.Reflection;
[assembly: AssemblyTitle("PieDrops Setup")]
[assembly: AssemblyProduct("PieDrops")]
[assembly: AssemblyVersion("$asmVer")]
[assembly: AssemblyFileVersion("$asmVer")]
[assembly: AssemblyInformationalVersion("$appVer")]
"@ | Set-Content -Path $setupAsmInfo -Encoding UTF8

  $launcherCs = Join-Path $SourceDir "scripts\launcher.cs"
  $iconFile = Join-Path $SourceDir "assets\piedrops.ico"
  $cscCandidates = @(
    "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe",
    "$env:WINDIR\Microsoft.NET\Framework\v4.0.30319\csc.exe"
  )
  $csc = $cscCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($SignedLauncherExe) {
    if (-not (Test-Path $SignedLauncherExe)) {
      throw "SignedLauncherExe not found: $SignedLauncherExe"
    }
    Copy-Item -Path $SignedLauncherExe -Destination (Join-Path $staging "PieDrops.exe") -Force
  } elseif ($csc -and (Test-Path $launcherCs)) {
    $outExe = if ($OnlyLauncher) { Join-Path $distDir "PieDrops.exe" } else { Join-Path $staging "PieDrops.exe" }
    $cscArgs = @("/nologo", "/target:winexe", "/optimize+", "/reference:System.Windows.Forms.dll", "/out:$outExe")
    if (Test-Path $iconFile) {
      $cscArgs += "/win32icon:$iconFile"
    }
    $cscArgs += $launcherCs
    $cscArgs += $launcherAsmInfo
    & $csc @cscArgs
    if ($LASTEXITCODE -ne 0) {
      throw "csc.exe failed to compile PieDrops.exe"
    }
    if ($OnlyLauncher) {
      $launcherInfo = Get-Item $outExe
      Write-Host ("Built launcher: {0} ({1:N2} KB)" -f $launcherInfo.FullName, ($launcherInfo.Length / 1KB))
      return
    }
  } elseif ($OnlyLauncher) {
    throw "csc.exe not found; cannot build PieDrops.exe"
  }

  # Sanity check: ensure no personal data folders or secrets slipped in
  foreach ($forbidden in @("data", ".env", ".git", "node_modules", "dist")) {
    if (Test-Path (Join-Path $staging $forbidden)) {
      throw "Forbidden path found in staging: $forbidden"
    }
  }

  if (Test-Path $OutputZip) {
    Remove-Item $OutputZip -Force
  }
  Compress-Archive -Path $staging -DestinationPath $OutputZip -CompressionLevel Optimal -Force
  $zipInfo = Get-Item $OutputZip
  Write-Host ("Packaged: {0} ({1:N2} MB)" -f $zipInfo.FullName, ($zipInfo.Length / 1MB))

  # Remove standalone stub from dist/ if present; dist/ should ship PieDrops-Portable.zip + PieDrops-Setup.exe
  $staleStub = Join-Path $distDir "PieDrops.exe"
  if (Test-Path $staleStub) {
    Remove-Item $staleStub -Force -ErrorAction SilentlyContinue
  }

  # Compile self-contained PieDrops-Setup.exe installer embedding PieDrops-Portable.zip
  $installerCs = Join-Path $SourceDir "scripts\installer.cs"
  $setupExe = Join-Path $distDir "PieDrops-Setup.exe"
  if ($csc -and (Test-Path $installerCs)) {
    $setupArgs = @(
      "/nologo",
      "/target:winexe",
      "/optimize+",
      "/reference:System.Windows.Forms.dll",
      "/reference:System.Drawing.dll",
      "/reference:System.IO.Compression.dll",
      "/reference:System.IO.Compression.FileSystem.dll",
      "/resource:$OutputZip,PieDrops-Portable.zip",
      "/out:$setupExe"
    )
    if (Test-Path $iconFile) {
      $setupArgs += "/win32icon:$iconFile"
    }
    $setupArgs += $installerCs
    $setupArgs += $setupAsmInfo
    & $csc @setupArgs
    if ($LASTEXITCODE -ne 0) {
      throw "csc.exe failed to compile PieDrops-Setup.exe"
    }
    $setupInfo = Get-Item $setupExe
    Write-Host ("Packaged: {0} ({1:N2} MB)" -f $setupInfo.FullName, ($setupInfo.Length / 1MB))
  }
} finally {
  if (Test-Path $stagingRoot) {
    Remove-Item $stagingRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}
