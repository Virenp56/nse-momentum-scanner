# Sets up the news job (mornings and evenings) on a (new) Windows laptop. Start it by
# double-clicking setup-news-job.cmd in the project folder. Safe to run again.
# Needs Node.js, and server\.env copied from the old laptop (CRON_SECRET, the
# same value as on Render). The key is never shown.
param([string]$TaskName = 'NSE Scanner News')

$server = Split-Path $PSScriptRoot -Parent
Set-Location $server
function Stop-Setup($text) { Write-Host "`nSTOPPED: $text" -ForegroundColor Red; exit 1 }
function Write-Step($text) { Write-Host "`n$text" -ForegroundColor Cyan }

Write-Step '1/5 Checking Node.js'
$node = Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $node) { Stop-Setup 'Node.js is missing. Install the LTS version from https://nodejs.org and run this file again.' }
$version = & $node.Source -v
if ([int]($version.TrimStart('v').Split('.')[0]) -lt 20) { Stop-Setup "Node.js $version is too old. Install the LTS version from https://nodejs.org and run this file again." }
Write-Host "OK, $version"

Write-Step '2/5 Checking the key in server\.env'
$envFile = Join-Path $server '.env'
if (-not (Test-Path $envFile)) { Stop-Setup "server\.env is missing. Copy it from the old laptop to:`n  $envFile`nOld laptop gone? Create that file with one line, CRON_SECRET=, followed by the value from the Render settings." }
if (-not (Select-String -Path $envFile -Pattern '^\s*CRON_SECRET\s*=\s*\S+' -Quiet)) { Stop-Setup 'server\.env has no CRON_SECRET. Copy its value from the Render settings.' }
Write-Host 'OK, a key is there'

Write-Step '3/5 Installing (a few minutes the first time)'
if (-not (Test-Path (Join-Path $server 'node_modules\playwright'))) {
  & npm.cmd ci --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { Stop-Setup 'The install failed. Check the internet connection and run this file again.' }
}
& npx.cmd playwright install chromium
if ($LASTEXITCODE -ne 0) { Stop-Setup 'The browser download failed. Check the internet connection and run this file again.' }
Write-Host 'OK'

Write-Step '4/5 Creating the Windows task (Monday to Friday 08:50 and 09:15, every evening 20:00)'
try {
  $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\conhost.exe" -Argument "--headless `"$($node.Source)`" scripts\send-news.js" -WorkingDirectory $server
  $week = 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'
  $triggers = @('08:50', '09:15' | ForEach-Object { New-ScheduledTaskTrigger -Weekly -DaysOfWeek $week -At $_ })
  # evenings: the next morning is covered even when the laptop is off then
  $triggers += New-ScheduledTaskTrigger -Daily -At '20:00'
  # also on battery, and as soon as possible when the laptop was off at that time
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $triggers -Settings $settings -Description 'Sends results dates and other news to the NSE Momentum Scanner server.' -Force -ErrorAction Stop | Out-Null
} catch { Stop-Setup "Windows refused the task: $($_.Exception.Message)" }
Write-Host 'OK'

Write-Step '5/5 Sending the news once through the task (up to 5 minutes)'
$log = Join-Path $server 'data\send-news.log'
$before = if (Test-Path $log) { (Get-Item $log).LastWriteTime } else { [datetime]::MinValue }
Start-ScheduledTask -TaskName $TaskName
$line = $null
for ($i = 0; $i -lt 110 -and -not $line; $i++) {
  Start-Sleep -Seconds 3
  if ((Test-Path $log) -and (Get-Item $log).LastWriteTime -gt $before) { $line = Get-Content $log | Where-Object { $_ -match ' (sent\.|FAILED:)' } | Select-Object -Last 1 }
}
if (-not $line) { Stop-Setup "No answer from the task. Look at $log" }
Write-Host $line
if ($line -notmatch ' sent\.') { Stop-Setup 'The news was not sent. "HTTP 401" or "HTTP 403" means the key differs from the one on Render.' }
if ($line -match '(meetings|ex-dates) failed') { Stop-Setup 'The server was reached, but NSE and BSE did not answer. Run this file again later.' }
$next = (Get-ScheduledTaskInfo -TaskName $TaskName).NextRunTime
Write-Host "`nREADY. Next automatic run: $($next.ToString('dddd dd MMM yyyy HH:mm'))" -ForegroundColor Green
Write-Host 'Keep the laptop on and connected at 20:00 in the evening, or by 09:10 on trading days (best: both). Do not move this project folder; if you do, run this file again.'
exit 0
