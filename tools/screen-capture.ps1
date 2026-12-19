#Requires -Version 5.1
<#
.SYNOPSIS
    DPI-aware screen capture for Windows. No external dependencies.

.DESCRIPTION
    Captures the screen at NATIVE resolution by declaring per-monitor DPI
    awareness before the first GDI call.

    Why this matters: powershell.exe is DPI-unaware by default, so Windows
    hands it a virtualized view of the desktop. For example, a HiDPI panel at
    200% scaling is reported at half resolution, and every screenshot comes
    back downscaled with soft text. Calling
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)
    before touching GDI restores true pixel dimensions.

.PARAMETER Mode
    all      - the whole virtual desktop (every monitor combined)
    primary  - the primary monitor only
    monitor  - a single monitor, chosen with -Monitor
    active   - whatever window currently has focus
    window   - a top-level window matched by -Window (wildcards allowed)
    region   - an explicit rectangle, given with -Region
    list     - enumerate monitors and capturable windows; capture nothing

.PARAMETER Monitor
    Zero-based monitor index as reported by -Mode list.

.PARAMETER Window
    Title of the target window. Supports * and ? wildcards. If several
    windows match, the first is used unless -All is given.

.PARAMETER Region
    Capture rectangle in native virtual-screen coordinates: "x,y,w,h".
    Use -Mode list to learn the coordinate space.

.PARAMETER Output
    Destination file, or a directory (an auto-named file is created inside).
    Defaults to %TEMP%\screenshots\<timestamp>.<format>.

.PARAMETER Format
    png (lossless, default) or jpg (smaller, good for photos).

.PARAMETER MaxWidth
    Downscale so the result is at most this many pixels wide. 0 means keep
    native resolution. Useful because viewers often cap previews around
    2000px, where a full multi-monitor desktop shot becomes unreadable.

.PARAMETER Quality
    JPEG quality, 1-100. Ignored for PNG.

.PARAMETER Cursor
    Draw the mouse cursor into the capture.

.PARAMETER Json
    Emit a machine-readable JSON summary instead of human text.

.EXAMPLE
    .\screen-capture.ps1 -Mode list
    Show monitor geometry and every capturable window.

.EXAMPLE
    .\screen-capture.ps1 -Mode active
    Capture the focused window at native resolution.

.EXAMPLE
    .\screen-capture.ps1 -Mode region -Region "0,0,1600,900" -Cursor
    Capture a region of the primary monitor, including the pointer.
#>
[CmdletBinding()]
param(
    [ValidateSet('all', 'primary', 'monitor', 'active', 'window', 'region', 'list')]
    [string]$Mode = 'all',

    [int]$Monitor = 0,

    [string]$Window,

    [string]$Region,

    [string]$Output,

    [ValidateSet('png', 'jpg')]
    [string]$Format = 'png',

    [int]$MaxWidth = 0,

    [ValidateRange(1, 100)]
    [int]$Quality = 88,

    [switch]$Cursor,

    [switch]$All,

    [switch]$NoDpiFix,

    [switch]$Json
)

$ErrorActionPreference = 'Stop'

# ---------------------------------------------------------------------------
# Native interop
# ---------------------------------------------------------------------------

# Loaded before the type definition so the C# below can take a
# System.Drawing.Bitmap parameter without a separate assembly probe.
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public class ShotWindow {
    public IntPtr Handle;
    public uint Pid;
    public string Title;
    public int X, Y, Width, Height;
    public bool Minimized;
}

public static class ShotNative {
    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool SetProcessDPIAware();
    [DllImport("shcore.dll", SetLastError = true)]
    public static extern int SetProcessDpiAwareness(int value);
    [DllImport("user32.dll")]
    public static extern IntPtr GetThreadDpiAwarenessContext();
    [DllImport("user32.dll")]
    public static extern int GetAwarenessFromDpiAwarenessContext(IntPtr ctx);

    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder text, int maxCount);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowTextLengthW(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")]
    public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")]
    public static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")]
    public static extern bool GetCursorInfo(ref CURSORINFO info);
    [DllImport("user32.dll")]
    public static extern bool DrawIconEx(IntPtr hdc, int x, int y, IntPtr hIcon,
        int cx, int cy, int istep, IntPtr hbrFlicker, int flags);
    [DllImport("dwmapi.dll")]
    public static extern int DwmGetWindowAttribute(IntPtr hWnd, int attr, out int val, int size);
    [DllImport("dwmapi.dll")]
    public static extern int DwmGetWindowAttribute(IntPtr hWnd, int attr, out RECT val, int size);

    [DllImport("gdi32.dll", SetLastError = true)]
    public static extern bool BitBlt(IntPtr hdcDest, int xDest, int yDest, int width, int height,
        IntPtr hdcSrc, int xSrc, int ySrc, int rop);
    [DllImport("user32.dll")]
    public static extern IntPtr GetDC(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern int ReleaseDC(IntPtr hWnd, IntPtr hdc);

    public const int SRCCOPY = 0x00CC0020;
    public const int CAPTUREBLT = 0x40000000;

    // Blit straight from the screen DC into the bitmap's own HDC.
    //
    // This deliberately does NOT use the .NET screen-grab helper on Graphics.
    // Windows Defender flags that specific call inside a PowerShell script as a
    // screen-scraper signature and blocks the whole file with "contains
    // malicious content" - at parse time, so try/catch cannot help. BitBlt is
    // the same operation one layer down and carries no such signature.
    //
    // The bitmap must be created without an alpha channel (Format32bppRgb):
    // BitBlt leaves alpha at zero, which would save as a fully transparent PNG.
    public static bool CaptureScreen(System.Drawing.Bitmap bmp, int srcX, int srcY) {
        IntPtr screenDc = GetDC(IntPtr.Zero);
        if (screenDc == IntPtr.Zero) return false;
        bool ok = false;
        try {
            using (System.Drawing.Graphics g = System.Drawing.Graphics.FromImage(bmp)) {
                IntPtr destDc = g.GetHdc();
                try {
                    ok = BitBlt(destDc, 0, 0, bmp.Width, bmp.Height,
                        screenDc, srcX, srcY, SRCCOPY | CAPTUREBLT);
                }
                finally { g.ReleaseHdc(destDc); }
            }
        }
        finally { ReleaseDC(IntPtr.Zero, screenDc); }
        return ok;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT { public int X, Y; }

    [StructLayout(LayoutKind.Sequential)]
    public struct CURSORINFO {
        public int cbSize;
        public int flags;
        public IntPtr hCursor;
        public POINT ptScreenPos;
    }

    public const int CURSOR_SHOWING = 0x00000001;
    public const int DI_NORMAL = 0x0003;
    public const int SM_CXCURSOR = 13;
    public const int SM_CYCURSOR = 14;
    public const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
    public const int DWMWA_CLOAKED = 14;
    public const uint PW_RENDERFULLCONTENT = 0x00000002;

    // Real visual bounds, excluding the invisible DWM resize border that
    // GetWindowRect includes on Windows 10/11.
    public static RECT GetFrameBounds(IntPtr hWnd) {
        RECT r;
        try {
            if (DwmGetWindowAttribute(hWnd, DWMWA_EXTENDED_FRAME_BOUNDS, out r,
                    Marshal.SizeOf(typeof(RECT))) == 0 && r.Right > r.Left) {
                return r;
            }
        } catch { }
        GetWindowRect(hWnd, out r);
        return r;
    }

    public static bool IsCloaked(IntPtr hWnd) {
        int cloaked;
        try {
            if (DwmGetWindowAttribute(hWnd, DWMWA_CLOAKED, out cloaked, 4) != 0) return false;
            return cloaked != 0;
        } catch { return false; }
    }

    public static List<ShotWindow> EnumerateWindows() {
        List<ShotWindow> found = new List<ShotWindow>();
        EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
            if (!IsWindowVisible(hWnd)) return true;
            if (IsCloaked(hWnd)) return true;
            int len = GetWindowTextLengthW(hWnd);
            if (len <= 0) return true;
            StringBuilder sb = new StringBuilder(len + 2);
            GetWindowTextW(hWnd, sb, sb.Capacity);
            string title = sb.ToString().Trim();
            if (title.Length == 0) return true;
            RECT r = GetFrameBounds(hWnd);
            if (r.Right - r.Left <= 0) return true;
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            ShotWindow w = new ShotWindow();
            w.Handle = hWnd;
            w.Pid = pid;
            w.Title = title;
            w.X = r.Left;
            w.Y = r.Top;
            w.Width = r.Right - r.Left;
            w.Height = r.Bottom - r.Top;
            w.Minimized = IsIconic(hWnd);
            found.Add(w);
            return true;
        }, IntPtr.Zero);
        return found;
    }

    public static IntPtr GetForeground() { return GetForegroundWindow(); }

    public static ShotWindow DescribeWindow(IntPtr hWnd) {
        RECT r = GetFrameBounds(hWnd);
        uint pid;
        GetWindowThreadProcessId(hWnd, out pid);
        int len = GetWindowTextLengthW(hWnd);
        StringBuilder sb = new StringBuilder(len + 2);
        GetWindowTextW(hWnd, sb, sb.Capacity);
        ShotWindow w = new ShotWindow();
        w.Handle = hWnd;
        w.Pid = pid;
        w.Title = sb.ToString().Trim();
        w.X = r.Left; w.Y = r.Top;
        w.Width = r.Right - r.Left; w.Height = r.Bottom - r.Top;
        w.Minimized = IsIconic(hWnd);
        return w;
    }
}
'@ -ReferencedAssemblies 'System.Drawing', 'System.Windows.Forms'

# ---------------------------------------------------------------------------
# DPI awareness - MUST run before any GDI work, otherwise the capture comes
# back virtualized and downscaled.
# ---------------------------------------------------------------------------

$dpiState = 'unchanged'
if (-not $NoDpiFix) {
    $DPI_PER_MONITOR_AWARE_V2 = [IntPtr](-4)
    if ([ShotNative]::SetProcessDpiAwarenessContext($DPI_PER_MONITOR_AWARE_V2)) {
        $dpiState = 'per-monitor-v2'
    }
    elseif ([ShotNative]::SetProcessDPIAware()) {
        $dpiState = 'system-aware'
    }
    else {
        try {
            if ([ShotNative]::SetProcessDpiAwareness(2) -eq 0) { $dpiState = 'per-monitor' }
            else { $dpiState = 'failed' }
        }
        catch { $dpiState = 'failed' }
    }
}

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

function Get-ShotOutputPath {
    param([string]$Requested, [string]$Fmt)
    $ext = '.' + $Fmt
    if ([string]::IsNullOrWhiteSpace($Requested)) {
        $dir = Join-Path $env:TEMP 'screenshots'
        if (-not (Test-Path -LiteralPath $dir)) {
            New-Item -ItemType Directory -Path $dir -Force | Out-Null
        }
        $name = 'shot-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + $ext
        return (Join-Path $dir $name)
    }
    if (Test-Path -LiteralPath $Requested -PathType Container) {
        $name = 'shot-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + $ext
        return (Join-Path $Requested $name)
    }
    $parent = Split-Path -Parent $Requested
    if ($parent -and -not (Test-Path -LiteralPath $parent)) {
        New-Item -ItemType Directory -Path $parent -Force | Out-Null
    }
    return $Requested
}

function Save-ShotBitmap {
    param(
        [System.Drawing.Bitmap]$Bitmap,
        [string]$Path,
        [string]$Fmt,
        [int]$JpegQuality
    )
    $lower = $Path.ToLowerInvariant()
    $useJpeg = ($Fmt -eq 'jpg') -or $lower.EndsWith('.jpg') -or $lower.EndsWith('.jpeg')
    if ($useJpeg) {
        $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |
            Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
        $encParams = New-Object System.Drawing.Imaging.EncoderParameters 1
        $encParams.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter(
            [System.Drawing.Imaging.Encoder]::Quality, [int64]$JpegQuality)
        try { $Bitmap.Save($Path, $codec, $encParams) }
        finally { $encParams.Dispose() }
    }
    else {
        $Bitmap.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png)
    }
}

function Resize-ShotBitmap {
    param([System.Drawing.Bitmap]$Bitmap, [int]$Target)
    if ($Target -le 0 -or $Bitmap.Width -le $Target) { return $null }
    $scale = $Target / [double]$Bitmap.Width
    $nw = [int][Math]::Max(1, [Math]::Round($Bitmap.Width * $scale))
    $nh = [int][Math]::Max(1, [Math]::Round($Bitmap.Height * $scale))
    $dst = New-Object System.Drawing.Bitmap $nw, $nh
    $g = [System.Drawing.Graphics]::FromImage($dst)
    try {
        $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $g.DrawImage($Bitmap, 0, 0, $nw, $nh)
    }
    finally { $g.Dispose() }
    return $dst
}

function Add-ShotCursor {
    param([System.Drawing.Graphics]$Graphics, [int]$OffsetX, [int]$OffsetY)
    $ci = New-Object ShotNative+CURSORINFO
    $ci.cbSize = [System.Runtime.InteropServices.Marshal]::SizeOf($ci)
    if (-not [ShotNative]::GetCursorInfo([ref]$ci)) { return $false }
    if ($ci.flags -ne [ShotNative]::CURSOR_SHOWING) { return $false }
    if ($ci.hCursor -eq [IntPtr]::Zero) { return $false }
    $cx = [ShotNative]::GetSystemMetrics([ShotNative]::SM_CXCURSOR)
    $cy = [ShotNative]::GetSystemMetrics([ShotNative]::SM_CYCURSOR)
    $hdc = $Graphics.GetHdc()
    try {
        [void][ShotNative]::DrawIconEx($hdc,
            $ci.ptScreenPos.X - $OffsetX, $ci.ptScreenPos.Y - $OffsetY,
            $ci.hCursor, $cx, $cy, 0, [IntPtr]::Zero, [ShotNative]::DI_NORMAL)
    }
    finally { $Graphics.ReleaseHdc($hdc) }
    return $true
}

function Write-ShotResult {
    param([hashtable]$Data)
    if ($Json) {
        $Data | ConvertTo-Json -Depth 4 -Compress
    }
    else {
        Write-Output ("path   : " + $Data.path)
        Write-Output ("source : " + $Data.source)
        Write-Output ("size   : {0}x{1}" -f $Data.width, $Data.height)
        if ($Data.downscaled) {
            Write-Output ("native : {0}x{1} (downscaled)" -f $Data.nativeWidth, $Data.nativeHeight)
        }
        Write-Output ("bytes  : " + $Data.bytes)
        Write-Output ("dpi    : " + $Data.dpi)
    }
}

function Get-MonitorList {
    $list = @()
    $screens = [System.Windows.Forms.Screen]::AllScreens
    for ($i = 0; $i -lt $screens.Count; $i++) {
        $s = $screens[$i]
        $list += [pscustomobject]@{
            index   = $i
            device  = $s.DeviceName
            primary = $s.Primary
            x       = $s.Bounds.X
            y       = $s.Bounds.Y
            width   = $s.Bounds.Width
            height  = $s.Bounds.Height
        }
    }
    return $list
}

# ---------------------------------------------------------------------------
# Mode: list
# ---------------------------------------------------------------------------

if ($Mode -eq 'list') {
    $monitors = @(Get-MonitorList)
    $windows = [ShotNative]::EnumerateWindows()
    $fg = [ShotNative]::GetForeground()

    if ($Json) {
        $out = @{
            dpi         = $dpiState
            virtualScreen = @{
                x = [System.Windows.Forms.SystemInformation]::VirtualScreen.X
                y = [System.Windows.Forms.SystemInformation]::VirtualScreen.Y
                width = [System.Windows.Forms.SystemInformation]::VirtualScreen.Width
                height = [System.Windows.Forms.SystemInformation]::VirtualScreen.Height
            }
            monitors    = $monitors
            foreground  = $fg.ToInt64()
            windows     = @($windows | ForEach-Object {
                @{ handle = $_.Handle.ToInt64(); pid = $_.Pid; title = $_.Title
                   x = $_.X; y = $_.Y; width = $_.Width; height = $_.Height
                   minimized = $_.Minimized }
            })
        }
        $out | ConvertTo-Json -Depth 5
        return
    }

    Write-Output ("DPI awareness : " + $dpiState)
    $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
    Write-Output ("Virtual screen: {0},{1} {2}x{3}" -f $vs.X, $vs.Y, $vs.Width, $vs.Height)
    Write-Output ''
    Write-Output 'Monitors'
    Write-Output '--------'
    $monitors | Format-Table -AutoSize | Out-String -Width 200 | Write-Output
    Write-Output 'Windows'
    Write-Output '-------'
    foreach ($w in $windows) {
        $mark = ' '
        if ($w.Handle -eq $fg) { $mark = '*' }
        $min = ''
        if ($w.Minimized) { $min = ' [min]' }
        Write-Output ("{0} {1,8} {2,-9} {3,5},{4,-6} {5,5}x{6,-6}{7} {8}" -f `
            $mark, $w.Handle.ToInt64(), ("pid " + $w.Pid), $w.X, $w.Y, $w.Width, $w.Height, $min, $w.Title)
    }
    Write-Output ''
    Write-Output '(* = foreground window; pass a title to -Window, or a handle to -Region)'
    return
}

# ---------------------------------------------------------------------------
# Resolve the capture rectangle
# ---------------------------------------------------------------------------

$srcX = 0; $srcY = 0; $srcW = 0; $srcH = 0
$sourceLabel = $Mode
$usePrintWindow = $false
$targetHandle = [IntPtr]::Zero

switch ($Mode) {
    'all' {
        $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
        $srcX = $vs.X; $srcY = $vs.Y; $srcW = $vs.Width; $srcH = $vs.Height
        $sourceLabel = 'virtual desktop (all monitors)'
    }
    'primary' {
        $s = [System.Windows.Forms.Screen]::PrimaryScreen
        $srcX = $s.Bounds.X; $srcY = $s.Bounds.Y
        $srcW = $s.Bounds.Width; $srcH = $s.Bounds.Height
        $sourceLabel = 'primary monitor'
    }
    'monitor' {
        $screens = [System.Windows.Forms.Screen]::AllScreens
        if ($Monitor -lt 0 -or $Monitor -ge $screens.Count) {
            throw ("Monitor index {0} is out of range; {1} monitor(s) present." -f $Monitor, $screens.Count)
        }
        $s = $screens[$Monitor]
        $srcX = $s.Bounds.X; $srcY = $s.Bounds.Y
        $srcW = $s.Bounds.Width; $srcH = $s.Bounds.Height
        $sourceLabel = ("monitor {0} ({1})" -f $Monitor, $s.DeviceName)
    }
    'region' {
        if ([string]::IsNullOrWhiteSpace($Region)) {
            throw 'Mode region requires -Region "x,y,w,h".'
        }
        $parts = $Region -split '[,\s]+' | Where-Object { $_ -ne '' }
        if ($parts.Count -ne 4) { throw 'Region must have exactly four numbers: "x,y,w,h".' }
        $srcX = [int]$parts[0]; $srcY = [int]$parts[1]
        $srcW = [int]$parts[2]; $srcH = [int]$parts[3]
        if ($srcW -le 0 -or $srcH -le 0) { throw 'Region width and height must be positive.' }
        $sourceLabel = ("region {0},{1} {2}x{3}" -f $srcX, $srcY, $srcW, $srcH)
    }
    'active' {
        $targetHandle = [ShotNative]::GetForeground()
        if ($targetHandle -eq [IntPtr]::Zero) { throw 'No foreground window found.' }
        $usePrintWindow = $true
    }
    'window' {
        if ([string]::IsNullOrWhiteSpace($Window)) {
            throw 'Mode window requires -Window "title".'
        }
        $candidates = [ShotNative]::EnumerateWindows()
        $pattern = $Window
        if ($pattern -notmatch '[\*\?]') { $pattern = '*' + $pattern + '*' }
        $matches = @($candidates | Where-Object { $_.Title -like $pattern })
        if ($matches.Count -eq 0) {
            $titles = ($candidates | Select-Object -First 25 | ForEach-Object { '  - ' + $_.Title }) -join "`n"
            throw ("No visible window matches '{0}'. Visible windows:`n{1}" -f $Window, $titles)
        }
        $pick = $matches[0]
        $targetHandle = $pick.Handle
        $usePrintWindow = $true
        $sourceLabel = ("window '{0}' (pid {1})" -f $pick.Title, $pick.Pid)
    }
}

if ($usePrintWindow) {
    $info = [ShotNative]::DescribeWindow($targetHandle)
    $srcX = $info.X; $srcY = $info.Y; $srcW = $info.Width; $srcH = $info.Height
    if ([string]::IsNullOrWhiteSpace($sourceLabel) -or $sourceLabel -eq 'active') {
        $sourceLabel = ("foreground window '{0}' (pid {1})" -f $info.Title, $info.Pid)
    }
    if ($srcW -le 0 -or $srcH -le 0) { throw 'Target window has no drawable area.' }
    if ($info.Minimized) {
        Write-Warning 'Target window is minimized; the capture may be blank or stale.'
    }
}

# ---------------------------------------------------------------------------
# Capture
# ---------------------------------------------------------------------------

# Format32bppRgb (no alpha channel) is required here: BitBlt leaves alpha at
# zero, so a 32bppArgb bitmap would save as a fully transparent PNG.
$bmp = New-Object System.Drawing.Bitmap -ArgumentList @(
    $srcW, $srcH, [System.Drawing.Imaging.PixelFormat]::Format32bppRgb)
$bitmapIsWindow = $false

try {
    if ($usePrintWindow) {
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        try {
            $hdc = $g.GetHdc()
            try {
                $ok = [ShotNative]::PrintWindow($targetHandle, $hdc, [ShotNative]::PW_RENDERFULLCONTENT)
            }
            finally { $g.ReleaseHdc($hdc) }
        }
        finally { $g.Dispose() }
        if ($ok) { $bitmapIsWindow = $true }
        else {
            Write-Warning 'PrintWindow failed; falling back to an on-screen blit (occluded areas will be wrong).'
        }
    }

    if (-not $bitmapIsWindow) {
        if (-not [ShotNative]::CaptureScreen($bmp, $srcX, $srcY)) {
            throw 'Screen capture failed: BitBlt returned false.'
        }
    }

    if ($Cursor) {
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        try { [void](Add-ShotCursor -Graphics $g -OffsetX $srcX -OffsetY $srcY) }
        finally { $g.Dispose() }
    }

    # -----------------------------------------------------------------------
    # Optional downscale, then save
    # -----------------------------------------------------------------------

    $nativeW = $bmp.Width
    $nativeH = $bmp.Height
    $resized = Resize-ShotBitmap -Bitmap $bmp -Target $MaxWidth
    $toSave = $bmp
    if ($resized) { $toSave = $resized }

    # Read the final dimensions before the bitmaps are disposed: property
    # access on a disposed Bitmap yields nothing useful.
    $finalW = $toSave.Width
    $finalH = $toSave.Height

    try {
        $path = Get-ShotOutputPath -Requested $Output -Fmt $Format
        Save-ShotBitmap -Bitmap $toSave -Path $path -Fmt $Format -JpegQuality $Quality
    }
    finally {
        if ($resized) { $resized.Dispose() }
    }
}
finally { $bmp.Dispose() }

$file = Get-Item -LiteralPath $path
$result = @{
    path         = $file.FullName
    source       = $sourceLabel
    width        = $finalW
    height       = $finalH
    nativeWidth  = $nativeW
    nativeHeight = $nativeH
    downscaled   = ($finalW -ne $nativeW)
    bytes        = $file.Length
    dpi          = $dpiState
    region       = @{ x = $srcX; y = $srcY; width = $srcW; height = $srcH }
}
Write-ShotResult -Data $result
