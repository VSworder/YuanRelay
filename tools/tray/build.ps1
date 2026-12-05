<#
.SYNOPSIS
  Build YuanRelay.exe (WPF + Win32 native tray, zero external SDK) using built-in .NET Framework 4.x csc.exe.
#>
[CmdletBinding()]
param(
  [string]$OutFile = ''
)

$ErrorActionPreference = 'Stop'
$TrayDir = $PSScriptRoot
$RootDir = Split-Path -Parent (Split-Path -Parent $TrayDir)
if ([string]::IsNullOrWhiteSpace($OutFile)) {
  $OutFile = Join-Path $RootDir 'YuanRelay.exe'
}

$fx64 = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319'
$fx32 = 'C:\Windows\Microsoft.NET\Framework\v4.0.30319'
$fxDir = if (Test-Path (Join-Path $fx64 'csc.exe')) { $fx64 } elseif (Test-Path (Join-Path $fx32 'csc.exe')) { $fx32 } else { $null }
if (-not $fxDir) {
  throw 'Cannot find .NET Framework 4.x csc.exe under C:\Windows\Microsoft.NET.'
}
$csc = Join-Path $fxDir 'csc.exe'
$wpfDir = Join-Path $fxDir 'WPF'

# Always regenerate the matching 4-frame (16/32/48/64) mechanical Constructivist YR app.ico (#39C5BB)
$icoPath = Join-Path $TrayDir 'app.ico'
Add-Type -AssemblyName System.Drawing
function New-YrDib([int]$size) {
  $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)

  $s = [float]$size / 256.0
  $smallMode = ($size -le 20)
  $pad = if ($smallMode) { 4.0 * $s } else { 8.0 * $s }
  $w = [float]$size - 2.0 * $pad
  $rx = if ($smallMode) { 48.0 * $s } else { 52.0 * $s }
  $d = $rx * 2.0

  $bgPath = New-Object System.Drawing.Drawing2D.GraphicsPath
  $bgPath.AddArc($pad, $pad, $d, $d, 180, 90)
  $bgPath.AddArc($pad + $w - $d, $pad, $d, $d, 270, 90)
  $bgPath.AddArc($pad + $w - $d, $pad + $w - $d, $d, $d, 0, 90)
  $bgPath.AddArc($pad, $pad + $w - $d, $d, $d, 90, 90)
  $bgPath.CloseFigure()

  $st = $g.Save()
  $g.SetClip($bgPath)

  $brDark = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 25, 29, 36))
  $g.FillRectangle($brDark, 0, 0, $size, $size)
  $brDark.Dispose()

  $brLight = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 37, 43, 52))
  $tri = [System.Drawing.PointF[]]@(
    (New-Object System.Drawing.PointF(0, 0)),
    (New-Object System.Drawing.PointF($size, 0)),
    (New-Object System.Drawing.PointF(0, $size))
  )
  $g.FillPolygon($brLight, $tri)
  $brLight.Dispose()

  if (-not $smallMode) {
    $gridPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(92, 54, 63, 77), [Math]::Max(0.8, 1.0 * $s))
    foreach ($pos in @(38, 68, 98, 128, 158, 188, 218)) {
      $p = $pos * $s
      $g.DrawLine($gridPen, $p, 0, $p, $size)
      $g.DrawLine($gridPen, 0, $p, $size, $p)
    }
    $diagPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(72, 54, 63, 77), [Math]::Max(0.8, 1.0 * $s))
    $g.DrawLine($diagPen, 0, 0, $size, $size)
    $g.DrawLine($diagPen, $size, 0, 0, $size)
    $gridPen.Dispose()
    $diagPen.Dispose()
  }
  $g.Restore($st)

  if (-not $smallMode) {
    $borderPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(140, 62, 72, 86), [Math]::Max(0.8, 1.5 * $s))
    $g.DrawPath($borderPen, $bgPath)
    $borderPen.Dispose()
  }
  $bgPath.Dispose()

  $teal = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 57, 197, 187))
  $pt = { param($x, $y) New-Object System.Drawing.PointF(($x * $s), ($y * $s)) }

  $yPoly = [System.Drawing.PointF[]]@(
    (& $pt 42 64), (& $pt 70 64), (& $pt 85 96), (& $pt 100 64), (& $pt 128 64),
    (& $pt 98 128), (& $pt 98 192), (& $pt 72 192), (& $pt 72 128)
  )
  $g.FillPolygon($teal, $yPoly)

  $rPath = New-Object System.Drawing.Drawing2D.GraphicsPath([System.Drawing.Drawing2D.FillMode]::Alternate)
  $rOuter = [System.Drawing.PointF[]]@(
    (& $pt 139 64), (& $pt 189 64), (& $pt 212 87), (& $pt 212 120), (& $pt 188 144),
    (& $pt 183 144), (& $pt 212 192), (& $pt 182 192), (& $pt 154 144),
    (& $pt 135 144), (& $pt 135 192), (& $pt 109 192), (& $pt 109 128)
  )
  $rPath.AddPolygon($rOuter)
  $rHole = [System.Drawing.PointF[]]@(
    (& $pt 149 88), (& $pt 178 88), (& $pt 187 97), (& $pt 187 111), (& $pt 178 120), (& $pt 136 120)
  )
  $rPath.AddPolygon($rHole)
  $g.FillPath($teal, $rPath)

  $rPath.Dispose(); $teal.Dispose(); $g.Dispose()

  $xorSize = $size * $size * 4
  $andStride = [int]([Math]::Floor(($size + 31) / 32) * 4)
  $andSize = $andStride * $size
  $ms = New-Object System.IO.MemoryStream
  $bw = New-Object System.IO.BinaryWriter($ms)
  $bw.Write([uint32]40); $bw.Write([int32]$size); $bw.Write([int32]($size * 2))
  $bw.Write([uint16]1); $bw.Write([uint16]32); $bw.Write([uint32]0)
  $bw.Write([uint32]($xorSize + $andSize))
  $bw.Write([int32]0); $bw.Write([int32]0); $bw.Write([uint32]0); $bw.Write([uint32]0)
  for ($y = $size - 1; $y -ge 0; $y--) {
    for ($x = 0; $x -lt $size; $x++) {
      $c = $bmp.GetPixel($x, $y)
      $bw.Write($c.B); $bw.Write($c.G); $bw.Write($c.R); $bw.Write($c.A)
    }
  }
  $andRow = New-Object byte[] $andStride
  for ($y = $size - 1; $y -ge 0; $y--) {
    [Array]::Clear($andRow, 0, $andStride)
    for ($x = 0; $x -lt $size; $x++) {
      if ($bmp.GetPixel($x, $y).A -eq 0) {
        $andRow[[int][Math]::Floor($x / 8)] = $andRow[[int][Math]::Floor($x / 8)] -bor (0x80 -shr ($x % 8))
      }
    }
    $bw.Write($andRow)
  }
  $bw.Flush()
  $bytes = $ms.ToArray()
  $bw.Close(); $ms.Close(); $bmp.Dispose()
  return ,$bytes
}

$sizes = @(16, 32, 48, 64)
$payloads = @()
foreach ($sz in $sizes) { $payloads += ,(New-YrDib $sz) }
$fs = [System.IO.File]::Create($icoPath)
$bw = New-Object System.IO.BinaryWriter($fs)
$bw.Write([uint16]0); $bw.Write([uint16]1); $bw.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $sz = $sizes[$i]
  $bw.Write([byte]$sz); $bw.Write([byte]$sz); $bw.Write([byte]0); $bw.Write([byte]0)
  $bw.Write([uint16]1); $bw.Write([uint16]32)
  $bw.Write([uint32]$payloads[$i].Length); $bw.Write([uint32]$offset)
  $offset += $payloads[$i].Length
}
for ($i = 0; $i -lt $payloads.Count; $i++) { $bw.Write($payloads[$i]) }
$bw.Close(); $fs.Close()

$sources = Get-ChildItem -Path $TrayDir -Filter '*.cs' | Where-Object { $_.Name -ne 'MainForm.cs' } | Sort-Object Name | ForEach-Object { $_.FullName }
if (-not $sources -or $sources.Count -eq 0) {
  throw "No .cs files found in $TrayDir"
}

$manifest = Join-Path $TrayDir 'app.manifest'
$avatar = Join-Path $TrayDir 'avatar.jpg'
$argsList = @(
  '/nologo',
  '/target:winexe',
  '/optimize+',
  '/utf8output',
  '/warn:4',
  '/reference:System.dll',
  '/reference:System.Core.dll',
  '/reference:System.Drawing.dll',
  '/reference:System.Windows.Forms.dll',
  '/reference:System.Web.Extensions.dll',
  '/reference:System.Xaml.dll',
  ("/reference:$wpfDir\WindowsBase.dll"),
  ("/reference:$wpfDir\PresentationCore.dll"),
  ("/reference:$wpfDir\PresentationFramework.dll"),
  ("/out:$OutFile")
)
if (Test-Path $icoPath) {
  $argsList += ("/win32icon:$icoPath")
}
if (Test-Path $manifest) {
  $argsList += ("/win32manifest:$manifest")
}
if (Test-Path $avatar) {
  $argsList += ("/resource:$avatar,avatar.jpg")
}
$argsList += $sources

Write-Host "Building $OutFile using $csc ..." -ForegroundColor Cyan
& $csc @argsList
if ($LASTEXITCODE -ne 0) {
  throw "csc.exe failed with exit code $LASTEXITCODE"
}

$fi = Get-Item $OutFile
Write-Host ("Build succeeded: {0} ({1:N1} KB)" -f $fi.FullName, ($fi.Length / 1024)) -ForegroundColor Green
$aclOut = (& icacls $fi.FullName 2>$null) -join "`n"
if ($aclOut -match 'Low Mandatory Level') {
  Write-Host 'WARNING: Output EXE inherited Low Mandatory Level from target directory.' -ForegroundColor Yellow
}
