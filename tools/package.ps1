<#
.SYNOPSIS
  Build, audit, and package a clean YuanRelay Windows release archive (.zip + .sha256).
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File tools\package.ps1 -Version v1.1.0
#>
[CmdletBinding()]
param(
  [string]$Version = 'v1.1.0',
  [string]$OutDir = '',
  [switch]$SkipBuild,
  [switch]$ExcludeNode
)

$ErrorActionPreference = 'Stop'
$RootDir = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($OutDir)) {
  $OutDir = Join-Path $RootDir 'releases'
}

Write-Host "=== YuanRelay Release Packager ($Version) ===" -ForegroundColor Cyan

# 1. Stage clean directory under TEMP (ensures Medium integrity & clean tree)
$pkgName = "YuanRelay-$Version-win-x64"
$stageParent = Join-Path ([System.IO.Path]::GetTempPath()) ("yuanrelay-pkg-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
$stageDir = Join-Path $stageParent $pkgName
New-Item -ItemType Directory -Path $stageDir -Force | Out-Null

try {
  # Copy allowlisted top-level files
  $topFiles = @('README.md', 'README_EN.md', 'LICENSE', 'config.example.json', 'setup.bat', 'start.bat', '.gitignore')
  foreach ($f in $topFiles) {
    $src = Join-Path $RootDir $f
    if (Test-Path $src) { Copy-Item -Path $src -Destination (Join-Path $stageDir $f) -Force }
  }
  if (-not $ExcludeNode) {
    $nodeExe = Join-Path $RootDir 'node.exe'
    if (Test-Path $nodeExe) {
      Copy-Item -Path $nodeExe -Destination (Join-Path $stageDir 'node.exe') -Force
    } else {
      Write-Host 'Note: node.exe not found in root; packaging without bundled node.exe.' -ForegroundColor Yellow
    }
  }

  # Copy allowlisted directories (excluding runtime/personal artifacts)
  foreach ($dirName in @('src', 'assets', 'third-party')) {
    $srcDir = Join-Path $RootDir $dirName
    if (Test-Path $srcDir) {
      Copy-Item -Path $srcDir -Destination (Join-Path $stageDir $dirName) -Recurse -Force
    }
  }

  # dispatch/ (only charter.md and persona.example.md — never runtime .agents/ or settings)
  $dispStage = Join-Path $stageDir 'dispatch'
  New-Item -ItemType Directory -Path $dispStage -Force | Out-Null
  foreach ($df in @('charter.md', 'persona.example.md')) {
    $src = Join-Path (Join-Path $RootDir 'dispatch') $df
    if (Test-Path $src) { Copy-Item -Path $src -Destination (Join-Path $dispStage $df) -Force }
  }

  # tools/ (scripts + tray C# sources, strictly excluding avatar.jpg)
  $toolsStage = Join-Path $stageDir 'tools'
  New-Item -ItemType Directory -Path $toolsStage -Force | Out-Null
  foreach ($tf in @('setup.ps1', 'package.ps1', 'screen-capture.ps1')) {
    $src = Join-Path (Join-Path $RootDir 'tools') $tf
    if (Test-Path $src) { Copy-Item -Path $src -Destination (Join-Path $toolsStage $tf) -Force }
  }
  $traySrc = Join-Path (Join-Path $RootDir 'tools') 'tray'
  $trayStage = Join-Path $toolsStage 'tray'
  New-Item -ItemType Directory -Path $trayStage -Force | Out-Null
  Get-ChildItem -Path $traySrc -File | Where-Object {
    $_.Extension -in '.cs', '.ps1', '.manifest', '.ico' -and $_.Name -ne 'MainForm.cs'
  } | ForEach-Object {
    Copy-Item -Path $_.FullName -Destination (Join-Path $trayStage $_.Name) -Force
  }

  # 2. Build or copy YuanRelay.exe (clean build inside TEMP => guaranteed Medium integrity, zero avatar.jpg)
  $stagedExe = Join-Path $stageDir 'YuanRelay.exe'
  if (-not $SkipBuild) {
    $buildScript = Join-Path $trayStage 'build.ps1'
    & powershell -NoProfile -ExecutionPolicy Bypass -File $buildScript -OutFile $stagedExe
    if ($LASTEXITCODE -ne 0) { throw "Launcher build failed with exit code $LASTEXITCODE" }
  } else {
    $existingExe = Join-Path $RootDir 'YuanRelay.exe'
    if (-not (Test-Path $existingExe)) { throw "YuanRelay.exe not found at $existingExe" }
    Copy-Item -Path $existingExe -Destination $stagedExe -Force
  }

  # 3. Hard release gates: required files, integrity level, forbidden files, leak scan
  $required = @(
    'YuanRelay.exe',
    'README.md',
    'README_EN.md',
    'src\i18n.js',
    'LICENSE',
    'config.example.json',
    'assets\logo.svg',
    'src\index.js',
    'dispatch\charter.md',
    'dispatch\persona.example.md',
    'tools\setup.ps1',
    'setup.bat',
    'start.bat'
  )
  foreach ($r in $required) {
    if (-not (Test-Path (Join-Path $stageDir $r))) {
      throw "AUDIT FAIL: missing required release file: $r"
    }
  }

  $aclOut = (& icacls $stagedExe 2>$null) -join "`n"
  if ($aclOut -match 'Low Mandatory Level') {
    throw "AUDIT FAIL: YuanRelay.exe has Low Mandatory Level!"
  }

  $forbiddenPatterns = @('config.json', 'avatar.jpg', 'ProjectYuan.exe', 'control-token', 'state.json', 'memory.json', 'persona.md', 'profile.md')
  $stagedAll = Get-ChildItem -Path $stageDir -Recurse -Force
  foreach ($item in $stagedAll) {
    if ($forbiddenPatterns -contains $item.Name) {
      throw "AUDIT FAIL: forbidden file present in stage: $($item.FullName)"
    }
  }

  $leakRegexes = @(
    'C:\\Users\\[A-Za-z0-9._-]+\\',
    'D:\\ClaudeCLI',
    'D:\\DSH-home',
    'D:\\NapCat',
    'D:\\WorkProject',
    'D:\\Tools\\ai-cli',
    '\bsk-[A-Za-z0-9]{20,}\b',
    '\bcli_[a-f0-9]{16}\b',
    '\bou_[a-f0-9]{32}\b',
    '\b[MN][A-Za-z0-9_-]{23,}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}\b'
  )
  $textExts = @('.js', '.cs', '.ps1', '.md', '.json', '.bat', '.svg', '.txt')
  $leaks = @()
  foreach ($f in ($stagedAll | Where-Object { -not $_.PSIsContainer -and ($textExts -contains $_.Extension.ToLower()) })) {
    # Skip package.ps1 itself because it contains the regex literals above
    if ($f.Name -eq 'package.ps1') { continue }
    $raw = [System.IO.File]::ReadAllText($f.FullName)
    # Also check backslashes escaped in JavaScript, JSON and C# strings.
    $raw = $raw.Replace('\\', '\').Replace('/', '\')
    foreach ($rx in $leakRegexes) {
      if ([System.Text.RegularExpressions.Regex]::IsMatch($raw, $rx, [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)) {
        $leaks += "$($f.FullName) matched /$rx/"
      }
    }
  }
  if ($leaks.Count -gt 0) {
    throw ("AUDIT FAIL: detected potential personal/secret leaks:`n" + ($leaks -join "`n"))
  }
  Write-Host '[AUDIT PASS] Required files OK | Medium integrity OK | 0 forbidden files | 0 personal/secret leaks' -ForegroundColor Green

  # 4. Compress to zip + write SHA-256
  New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
  $zipPath = Join-Path $OutDir "$pkgName.zip"
  $shaPath = "$zipPath.sha256"
  if (Test-Path $zipPath) { Remove-Item -Force $zipPath }
  if (Test-Path $shaPath) { Remove-Item -Force $shaPath }

  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [System.IO.Compression.ZipFile]::CreateFromDirectory($stageDir, $zipPath, [System.IO.Compression.CompressionLevel]::Optimal, $true)

  $hash = (Get-FileHash -Path $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
  [System.IO.File]::WriteAllText($shaPath, "$hash  $pkgName.zip`n")

  $zipInfo = Get-Item $zipPath
  Write-Host ("PACKAGE READY: {0} ({1:N2} MB)" -f $zipInfo.FullName, ($zipInfo.Length / 1MB)) -ForegroundColor Green
  Write-Host ("SHA-256      : {0}" -f $hash) -ForegroundColor Cyan
}
finally {
  if (Test-Path $stageParent) { Remove-Item -Recurse -Force $stageParent -ErrorAction SilentlyContinue }
}
