# dsh-quicklook helper
# Global hotkey -> capture the foreground window -> write JPEG + metadata JSON.
# Runs with normal user rights. No elevation. No windows.

param(
    [string]$OutDir = "$env:LOCALAPPDATA\dsh-quicklook\shots",
    [string]$LogFile = "$env:LOCALAPPDATA\dsh-quicklook\helper.log",
    [string]$Hotkey = "Ctrl+Shift+Q",
    [string]$Mode = "screen",
    [int]$MaxWidth = 1600,
    [int]$Quality = 80,
    [switch]$TestOnce
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }
$logDir = Split-Path -Parent $LogFile
if ($logDir -and -not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }

function Log([string]$msg) {
    $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss.fff')  $msg"
    Add-Content -Path $LogFile -Value $line -Encoding UTF8
}

# Single-instance guard, two layers:
# 1) a named mutex (fast path)
# 2) a process scan for another helper.ps1 (the mutex can be dropped when the
#    script-scope variable gets collected, observed on 2026-11-30).
$script:mutex = New-Object System.Threading.Mutex($false, 'Global\dsh-quicklook-helper')
if (-not $script:mutex.WaitOne(0)) {
    Log "another helper instance already holds the hotkey, exiting"
    exit 0
}

try {
    $others = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine -match '-File\s+\S*helper\.ps1' -and $_.ProcessId -ne $PID }
    if ($others) {
        Log "another helper process already running (pid $($others[0].ProcessId)), exiting"
        exit 0
    }
} catch { }

Add-Type -ReferencedAssemblies 'System.Drawing','System.Windows.Forms' -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;

public class QLWin {
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int x; public int y; }

    [DllImport("user32.dll", SetLastError = true)] public static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);
    [DllImport("user32.dll", SetLastError = true)] public static extern bool UnregisterHotKey(IntPtr hWnd, int id);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] public static extern bool GetMessage(out MSG m, IntPtr hWnd, uint min, uint max);
    [DllImport("user32.dll")] public static extern bool TranslateMessage(ref MSG m);
    [DllImport("user32.dll")] public static extern IntPtr DispatchMessage(ref MSG m);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);

    public static bool WaitForHotkey(int id) {
        MSG m;
        while (GetMessage(out m, IntPtr.Zero, 0, 0)) {
            if (m.message == 0x0312 && m.wParam.ToInt32() == id) return true;
            TranslateMessage(ref m);
            DispatchMessage(ref m);
        }
        return false;
    }

    public static string Title(IntPtr h) {
        StringBuilder sb = new StringBuilder(1024);
        GetWindowText(h, sb, 1024);
        return sb.ToString();
    }

    public static void Restore(IntPtr h) {
        if (IsIconic(h)) ShowWindow(h, 9);
    }

    public static string CaptureScreen(string path, int maxW, long quality) {
        System.Drawing.Rectangle b = System.Windows.Forms.SystemInformation.VirtualScreen;
        if (b.Width <= 0 || b.Height <= 0) return "bad virtual screen";
        using (Bitmap src = new Bitmap(b.Width, b.Height))
        using (Graphics g = Graphics.FromImage(src)) {
            g.CopyFromScreen(b.Left, b.Top, 0, 0, new Size(b.Width, b.Height), CopyPixelOperation.SourceCopy);
            Bitmap dst = src;
            if (b.Width > maxW) {
                int nh = (int)((double)b.Height * maxW / b.Width);
                dst = new Bitmap(src, new Size(maxW, nh));
            }
            ImageCodecInfo jpg = null;
            foreach (ImageCodecInfo c in ImageCodecInfo.GetImageEncoders())
                if (c.FormatID == ImageFormat.Jpeg.Guid) jpg = c;
            EncoderParameters ep = new EncoderParameters(1);
            ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
            dst.Save(path, jpg, ep);
            ep.Dispose();
            if (!object.ReferenceEquals(dst, src)) dst.Dispose();
        }
        return "ok " + b.Width + "x" + b.Height;
    }

    public static string Capture(IntPtr h, string path, int maxW, long quality) {
        Restore(h);
        System.Threading.Thread.Sleep(120);
        RECT r;
        if (!GetWindowRect(h, out r)) return "GetWindowRect failed";
        int w = r.Right - r.Left;
        int ht = r.Bottom - r.Top;
        if (w <= 0 || ht <= 0) return "bad rect " + w + "x" + ht;
        using (Bitmap src = new Bitmap(w, ht))
        using (Graphics g = Graphics.FromImage(src)) {
            g.CopyFromScreen(r.Left, r.Top, 0, 0, new Size(w, ht), CopyPixelOperation.SourceCopy);
            Bitmap dst = src;
            if (w > maxW) {
                int nh = (int)((double)ht * maxW / w);
                dst = new Bitmap(src, new Size(maxW, nh));
            }
            ImageCodecInfo jpg = null;
            foreach (ImageCodecInfo c in ImageCodecInfo.GetImageEncoders())
                if (c.FormatID == ImageFormat.Jpeg.Guid) jpg = c;
            EncoderParameters ep = new EncoderParameters(1);
            ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
            dst.Save(path, jpg, ep);
            ep.Dispose();
            if (!object.ReferenceEquals(dst, src)) dst.Dispose();
        }
        return "ok " + w + "x" + ht;
    }
}
'@

# Without this the process is DPI-virtualized: VirtualScreen reports logical
# pixels while CopyFromScreen reads physical pixels, so a scaled display only
# captures the top-left corner.
[void][QLWin]::SetProcessDPIAware()

function Parse-Hotkey([string]$spec) {
    $mods = 0
    $vk = 0
    foreach ($p in ($spec -split '\+')) {
        $t = $p.Trim()
        switch ($t.ToLower()) {
            'ctrl'  { $mods = $mods -bor 0x0002 }
            'alt'   { $mods = $mods -bor 0x0001 }
            'shift' { $mods = $mods -bor 0x0004 }
            'win'   { $mods = $mods -bor 0x0008 }
            default {
                $u = $t.ToUpper()
                if ($u -match '^[A-Z]$') { $vk = [int][char]$u }
                elseif ($u -match '^\d$') { $vk = [int][char]$u }
                elseif ($u -match '^F(\d{1,2})$') { $vk = 0x70 + [int]$Matches[1] - 1 }
                else { throw "unsupported key: $t" }
            }
        }
    }
    if ($vk -eq 0) { throw "no key in hotkey spec: $spec" }
    return @{ Mods = $mods; Vk = $vk }
}

function Write-Shot([IntPtr]$hwnd, [string]$tag) {
    $title = [QLWin]::Title($hwnd)
    $procId = 0
    [void][QLWin]::GetWindowThreadProcessId($hwnd, [ref]$procId)
    $procName = ''
    $procPath = ''
    try {
        $pr = Get-Process -Id $procId -ErrorAction Stop
        $procName = $pr.ProcessName + '.exe'
        $procPath = $pr.Path
    } catch { }

    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
    $img = Join-Path $OutDir ("shot-$stamp.jpg")
    if ($Mode -eq 'screen') {
        $res = [QLWin]::CaptureScreen($img, $MaxWidth, [long]$Quality)
    } else {
        $res = [QLWin]::Capture($hwnd, $img, $MaxWidth, [long]$Quality)
    }
    if ($res -notlike 'ok*') {
        Log "capture failed: $res (hwnd=$hwnd)"
        return $null
    }

    $bytes = (Get-Item $img).Length
    # Oversized frames get rejected downstream; retry at a lower quality.
    if ($bytes -gt 300KB) {
        Log "frame $([math]::Round($bytes/1KB))KB too large, retrying at quality 60"
        $res2 = if ($Mode -eq 'screen') { [QLWin]::CaptureScreen($img, $MaxWidth, [long]60) } else { [QLWin]::Capture($hwnd, $img, $MaxWidth, [long]60) }
        if ($res2 -like 'ok*') { $bytes = (Get-Item $img).Length }
    }
    $meta = [ordered]@{
        file      = "shot-$stamp.jpg"
        title     = $title
        process   = $procName
        processPath = $procPath
        pid       = $procId
        tag       = $tag
        bytes     = $bytes
        time      = (Get-Date).ToString('o')
    }
    $jsonPath = Join-Path $OutDir 'shot.json'
    $json = $meta | ConvertTo-Json -Compress
    [System.IO.File]::WriteAllText($jsonPath, $json, (New-Object System.Text.UTF8Encoding($false)))

    Log "captured: $($meta.file)  ${bytes}b  title=$title  proc=$procName"
    return $meta
}

if ($TestOnce) {
    Log "test-once start"
    $h = [QLWin]::GetForegroundWindow()
    $m = Write-Shot $h 'test'
    if ($m) { Log "test-once ok" } else { Log "test-once failed" }
    exit 0
}

$parsed = Parse-Hotkey $Hotkey
$id = 1
if (-not [QLWin]::RegisterHotKey([IntPtr]::Zero, $id, [uint32]$parsed.Mods, [uint32]$parsed.Vk)) {
    Log "RegisterHotKey failed for $Hotkey (err=$([System.Runtime.InteropServices.Marshal]::GetLastWin32Error()))"
    exit 2
}
Log "helper started, hotkey=$Hotkey registered, outdir=$OutDir"

try {
    while ($true) {
        if (-not [QLWin]::WaitForHotkey($id)) { Log "message loop ended"; break }
        Log "hotkey pressed"
        $h = [QLWin]::GetForegroundWindow()
        $m = Write-Shot $h 'hotkey'
        if (-not $m) { Log "nothing captured" }
    }
} finally {
    [void][QLWin]::UnregisterHotKey([IntPtr]::Zero, $id)
    Log "helper stopped"
}