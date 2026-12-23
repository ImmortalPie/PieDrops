'use strict';

const fs = require('fs');
const { execFile } = require('child_process');
const { APP_ICON_PATH } = require('./paths');

function escapePsSingle(str) {
  return String(str || '').replace(/'/g, "''");
}

/**
 * Applies the PieDrops .ico and/or WS_EX_NOACTIVATE style to a Chromium worker window
 * on Windows using a lightweight hidden PowerShell/Win32 helper.
 */
function configureWorkerWindow({ pid = 0, profileMarker = '', noActivate = null, setIcon = true } = {}) {
  if (process.platform !== 'win32') return Promise.resolve(false);

  const iconPath = setIcon && fs.existsSync(APP_ICON_PATH) ? APP_ICON_PATH : '';
  const hasNoActivate = typeof noActivate === 'boolean';
  if (!iconPath && !hasNoActivate) return Promise.resolve(false);

  const psScript = `
$ErrorActionPreference = 'SilentlyContinue'
$targetPid = ${Number(pid) || 0}
$marker = '${escapePsSingle(profileMarker)}'
$iconPath = '${escapePsSingle(iconPath)}'
$applyNoActivate = ${hasNoActivate ? (noActivate ? 1 : 0) : -1}

Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class DmWin32 {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

  [DllImport("user32.dll")]
  public static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern IntPtr LoadImage(IntPtr hInst, string lpszName, uint uType, int cxDesired, int cyDesired, uint fuLoad);

  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")]
  public static extern IntPtr GetWindowLongPtr64(IntPtr hWnd, int nIndex);

  [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")]
  public static extern IntPtr SetWindowLongPtr64(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

  [DllImport("user32.dll", EntryPoint = "GetWindowLongW")]
  public static extern int GetWindowLong32(IntPtr hWnd, int nIndex);

  [DllImport("user32.dll", EntryPoint = "SetWindowLongW")]
  public static extern int SetWindowLong32(IntPtr hWnd, int nIndex, int dwNewLong);

  [DllImport("user32.dll")]
  public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

  public static long GetExStyle(IntPtr hWnd) {
    if (IntPtr.Size == 8) return GetWindowLongPtr64(hWnd, -20).ToInt64();
    return GetWindowLong32(hWnd, -20);
  }

  public static void SetExStyle(IntPtr hWnd, long val) {
    if (IntPtr.Size == 8) SetWindowLongPtr64(hWnd, -20, new IntPtr(val));
    else SetWindowLong32(hWnd, -20, (int)val);
  }

  public static List<IntPtr> FindChromeWindows(HashSet<uint> pids) {
    var list = new List<IntPtr>();
    EnumWindows((hWnd, lParam) => {
      uint pid;
      GetWindowThreadProcessId(hWnd, out pid);
      if (pids.Contains(pid)) {
        var sb = new StringBuilder(64);
        GetClassName(hWnd, sb, sb.Capacity);
        if (sb.ToString().StartsWith("Chrome_WidgetWin_")) {
          list.Add(hWnd);
        }
      }
      return true;
    }, IntPtr.Zero);
    return list;
  }
}
"@

$pidSet = New-Object 'System.Collections.Generic.HashSet[uint32]'
if ($targetPid -gt 0) { [void]$pidSet.Add([uint32]$targetPid) }
if ($marker) {
  $escaped = [regex]::Escape($marker)
  $procs = Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe' OR Name='brave.exe' OR Name='vivaldi.exe' OR Name='opera.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine -match $escaped }
  foreach ($p in $procs) { [void]$pidSet.Add([uint32]$p.ProcessId) }
}

if ($pidSet.Count -eq 0) { exit 0 }

$hwnds = [DmWin32]::FindChromeWindows($pidSet)
if ($hwnds.Count -eq 0) { exit 0 }

$hSmall = [IntPtr]::Zero
$hBig = [IntPtr]::Zero
if ($iconPath -and (Test-Path $iconPath)) {
  $hSmall = [DmWin32]::LoadImage([IntPtr]::Zero, $iconPath, 1, 16, 16, 0x10)
  $hBig = [DmWin32]::LoadImage([IntPtr]::Zero, $iconPath, 1, 32, 32, 0x10)
}

foreach ($hWnd in $hwnds) {
  if ($hSmall -ne [IntPtr]::Zero) { [void][DmWin32]::SendMessage($hWnd, 0x0080, [IntPtr]0, $hSmall) }
  if ($hBig -ne [IntPtr]::Zero) { [void][DmWin32]::SendMessage($hWnd, 0x0080, [IntPtr]1, $hBig) }

  if ($applyNoActivate -ge 0) {
    $ex = [DmWin32]::GetExStyle($hWnd)
    $wsExNoActivate = [long]0x08000000
    if ($applyNoActivate -eq 1) {
      $ex = $ex -bor $wsExNoActivate
    } else {
      $ex = $ex -band (-bnot $wsExNoActivate)
    }
    [DmWin32]::SetExStyle($hWnd, $ex)
    [void][DmWin32]::SetWindowPos($hWnd, [IntPtr]::Zero, 0, 0, 0, 0, 0x0001 -bor 0x0002 -bor 0x0004 -bor 0x0010 -bor 0x0020)
  }
}
`;

  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psScript],
      { windowsHide: true, timeout: 8000 },
      (err) => resolve(!err)
    );
  });
}

module.exports = { configureWorkerWindow };
