#Requires -RunAsAdministrator
param(
    [string]$ScriptPath = (Join-Path $PSScriptRoot "mongodump.ps1"),
    [string]$DbName     = "data_warehouse",
    [string]$TaskName   = "",
    [string]$At         = "23:00"
)

if ([string]::IsNullOrWhiteSpace($TaskName)) {
    $TaskName = "MongoDB Backup - $DbName"   # mỗi database một task
}

if (-not (Test-Path -LiteralPath $ScriptPath)) {
    Write-Error "Script not found: $ScriptPath"
    exit 1
}

$action = New-ScheduledTaskAction `
    -Execute "powershell.exe" `
    -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$ScriptPath`" -DbName `"$DbName`""

$trigger = New-ScheduledTaskTrigger -Daily -At $At

# Chạy kể cả khi chưa đăng nhập, không cần lưu mật khẩu
$principal = New-ScheduledTaskPrincipal `
    -UserId ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name) `
    -LogonType S4U `
    -RunLevel Limited

$settings = New-ScheduledTaskSettingsSet `
    -StartWhenAvailable `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit (New-TimeSpan -Hours 2) `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 10)

Register-ScheduledTask -TaskName $TaskName `
    -Action $action -Trigger $trigger `
    -Principal $principal -Settings $settings `
    -Force -ErrorAction Stop