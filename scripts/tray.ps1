param(
  [int]$Port = 47821,
  [string]$Pm2Name = ""
)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$baseUrl = "http://127.0.0.1:$Port"
$rootDir = Split-Path -Parent $PSScriptRoot
$iconFile = Join-Path $rootDir "assets\piedrops.ico"

if (Test-Path $iconFile) {
  $trayIconGraphic = New-Object System.Drawing.Icon($iconFile)
} else {
  # Fallback: create a crisp 32x32 purple drop icon in memory
  $bmp = New-Object System.Drawing.Bitmap 32, 32
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear([System.Drawing.Color]::Transparent)

  $bgBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 145, 70, 255))
  $g.FillEllipse($bgBrush, 2, 2, 28, 28)

  $innerBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::White)
  $dropPoints = @(
    (New-Object System.Drawing.Point 16, 7),
    (New-Object System.Drawing.Point 23, 18),
    (New-Object System.Drawing.Point 16, 25),
    (New-Object System.Drawing.Point 9, 18)
  )
  $g.FillPolygon($innerBrush, $dropPoints)
  $g.Dispose()
  $iconHandle = $bmp.GetHicon()
  $trayIconGraphic = [System.Drawing.Icon]::FromHandle($iconHandle)
}

function Open-Dashboard {
  $edgeCandidates = @(
    "$env:ProgramFiles(x86)\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
  )
  $edge = $edgeCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($edge) {
    $profile = Join-Path $env:LOCALAPPDATA "PieDrops\profiles\_dashboard"
    Start-Process -FilePath $edge -ArgumentList "--app=$baseUrl", "--user-data-dir=$profile", "--window-size=1180,780"
  } else {
    Start-Process $baseUrl
  }
}

function Invoke-ApiPost($path) {
  try {
    Invoke-RestMethod -Uri "$baseUrl$path" -Method Post -ContentType "application/json" -Body "{}" -TimeoutSec 3 | Out-Null
  } catch {}
}

$notifyIcon = New-Object System.Windows.Forms.NotifyIcon
$notifyIcon.Icon = $trayIconGraphic
$notifyIcon.Text = "PieDrops (Running)"
$notifyIcon.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip

$openItem = $menu.Items.Add("Open Dashboard")
$openItem.Add_Click({ Open-Dashboard })

$syncItem = $menu.Items.Add("Sync Now")
$syncItem.Add_Click({ Invoke-ApiPost "/api/scheduler/refresh" })

$startItem = $menu.Items.Add("Start / Resume Watching")
$startItem.Add_Click({ Invoke-ApiPost "/api/scheduler/start" })

$pauseItem = $menu.Items.Add("Pause Watching")
$pauseItem.Add_Click({ Invoke-ApiPost "/api/scheduler/pause" })

if (-not $Pm2Name) {
  $menu.Items.Add("-") | Out-Null
  $runKeyPath = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
  $runValueName = "PieDrops"
  $legacyRunNames = @("DropsMiner", "Drops Miner")
  $rootDir = Split-Path -Parent $PSScriptRoot
  $exePath = Join-Path $rootDir "PieDrops.exe"
  $vbsPath = Join-Path $rootDir "Start PieDrops (Silent).vbs"

  $startupItem = New-Object System.Windows.Forms.ToolStripMenuItem("Start with Windows")
  $startupItem.CheckOnClick = $true
  $syncStartupCheck = {
    try {
      $existing = Get-ItemProperty -Path $runKeyPath -Name $runValueName -ErrorAction SilentlyContinue
      $startupItem.Checked = ($null -ne $existing.$runValueName)
    } catch {
      $startupItem.Checked = $false
    }
  }
  & $syncStartupCheck
  $menu.Add_Opening({ & $syncStartupCheck })

  $startupItem.Add_Click({
    try {
      if ($startupItem.Checked) {
        if (-not (Test-Path $runKeyPath)) {
          New-Item -Path $runKeyPath -Force | Out-Null
        }
        $cmd = if (Test-Path $exePath) {
          "`"$exePath`" --startup"
        } else {
          "wscript.exe `"$vbsPath`" --startup"
        }
        Set-ItemProperty -Path $runKeyPath -Name $runValueName -Value $cmd -Force
        foreach ($legacy in $legacyRunNames) {
          Remove-ItemProperty -Path $runKeyPath -Name $legacy -ErrorAction SilentlyContinue
        }
      } else {
        Remove-ItemProperty -Path $runKeyPath -Name $runValueName -ErrorAction SilentlyContinue
      }
    } catch {}
  })
  [void]$menu.Items.Add($startupItem)
}

$menu.Items.Add("-") | Out-Null

$quitItem = $menu.Items.Add("Quit PieDrops")
$quitItem.Add_Click({
  if ($Pm2Name) {
    try {
      Start-Process -FilePath "pm2.cmd" -ArgumentList "stop", $Pm2Name -WindowStyle Hidden -Wait
    } catch {
      Invoke-ApiPost "/api/app/shutdown"
    }
  } else {
    Invoke-ApiPost "/api/app/shutdown"
  }
  $notifyIcon.Visible = $false
  $notifyIcon.Dispose()
  [System.Windows.Forms.Application]::Exit()
})

$notifyIcon.ContextMenuStrip = $menu
$notifyIcon.Add_DoubleClick({ Open-Dashboard })

# Exit cleanly if the main Node process is no longer running
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 10000
$timer.Add_Tick({
  try {
    Invoke-RestMethod -Uri "$baseUrl/api/health" -Method Get -TimeoutSec 2 | Out-Null
  } catch {
    $timer.Stop()
    $notifyIcon.Visible = $false
    $notifyIcon.Dispose()
    [System.Windows.Forms.Application]::Exit()
  }
})
$timer.Start()

[System.Windows.Forms.Application]::Run()
