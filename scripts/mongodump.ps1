# backup-mongo.ps1
param(
    [string]$BackupRoot = "",
    [string]$DbHost = "rs0/localhost:27017,localhost:27018,localhost:27019",
    [string]$DbName = "data_warehouse"
)

$projectRoot = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($BackupRoot)) {
    $BackupRoot = Join-Path $projectRoot ".backup\mongodb"
}

$timestamp    = Get-Date -Format "yyyy-MM-dd_HH-mm"
$dbBackupRoot = Join-Path $BackupRoot $DbName      # backup folder for this database
$backupPath   = Join-Path $dbBackupRoot $timestamp
$logFile      = Join-Path $projectRoot "logs\backup.log"

New-Item -ItemType Directory -Path $dbBackupRoot -Force | Out-Null
New-Item -ItemType Directory -Path (Split-Path -Parent $logFile) -Force | Out-Null

$mongohost  = $DbHost
$db         = $DbName

function Resolve-MongodumpPath {
    $cmd = Get-Command mongodump -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source) {
        return $cmd.Source
    }

    $candidates = @()
    if (-not [string]::IsNullOrWhiteSpace($env:MONGO_TOOLS_HOME)) {
        $candidates += (Join-Path $env:MONGO_TOOLS_HOME "mongodump.exe")
    }
    if (-not [string]::IsNullOrWhiteSpace($env:MONGODB_TOOLS_HOME)) {
        $candidates += (Join-Path $env:MONGODB_TOOLS_HOME "mongodump.exe")
    }
    $candidates += "C:\Program Files\MongoDB\Tools\100\bin\mongodump.exe"

    foreach ($path in $candidates) {
        if (-not [string]::IsNullOrWhiteSpace($path) -and (Test-Path $path)) {
            return $path
        }
    }

    return $null
}

function Log($msg) {
    $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $msg"
    Write-Host $line
    Add-Content -Path $logFile -Value $line
}

# Dump
Log "START backup database: $db"
$mongodumpPath = Resolve-MongodumpPath
if ([string]::IsNullOrWhiteSpace($mongodumpPath)) {
    Log "ERROR: mongodump not found. Check PATH, MONGO_TOOLS_HOME, or MONGODB_TOOLS_HOME."
    exit 1
}

Log "Using mongodump: $mongodumpPath"
& $mongodumpPath `
    --host        $mongohost `
    --db          $db `
    --out         $backupPath `
    --readPreference "primary"

if ($LASTEXITCODE -eq 0) {
    Log "SUCCESS: $backupPath"
} else {
    Log "ERROR: mongodump failed (exit code $LASTEXITCODE)"
    exit 1
}

# Compress the backup folder into a zip file
$zipPath = "$backupPath.zip"
$tempZipPath = "$zipPath.$([guid]::NewGuid().ToString('N')).tmp"
try {
    Add-Type -AssemblyName System.IO.Compression.FileSystem -ErrorAction Stop
    $sourcePath = (Get-Item -LiteralPath $backupPath -ErrorAction Stop).FullName
    $tempZipFullPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($tempZipPath)
    [System.IO.Compression.ZipFile]::CreateFromDirectory(
        $sourcePath,
        $tempZipFullPath,
        [System.IO.Compression.CompressionLevel]::Optimal,
        $true
    )
    Move-Item -LiteralPath $tempZipPath -Destination $zipPath -ErrorAction Stop
} catch {
    Log "ERROR: compress backup failed: $($_.Exception.Message)"
    if (Test-Path -LiteralPath $tempZipPath) {
        try {
            Remove-Item -LiteralPath $tempZipPath -Force -ErrorAction Stop
        } catch {
            Log "ERROR: could not remove incomplete archive ${tempZipPath}: $($_.Exception.Message)"
        }
    }
    exit 1
}

try {
    Remove-Item -LiteralPath $backupPath -Recurse -Force -ErrorAction Stop
} catch {
    Log "ERROR: could not remove dump directory ${backupPath}: $($_.Exception.Message)"
    exit 1
}
Log "COMPRESSED: $zipPath"

# Only keep the latest backup zip, delete older ones
Get-ChildItem -Path $dbBackupRoot -Filter "*.zip" -File |
    Where-Object { $_.Name -ne "$timestamp.zip" } |
    ForEach-Object {
        Remove-Item -LiteralPath $_.FullName -Force
        Log "DELETED old backup zip: $($_.Name)"
    }

Log "DONE"