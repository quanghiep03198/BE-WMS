param(
	[string]$BackupRoot = "",
	[string]$DbHost = "rs0/localhost:27017,localhost:27018,localhost:27019",
	[string]$DbName = "",
	[switch]$Drop
)

# Select database to restore if not specified
$projectRoot = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($BackupRoot)) {
	$BackupRoot = Join-Path $projectRoot ".backup\mongodb"
}

$logFile = Join-Path $projectRoot "logs\restore.log"

New-Item -ItemType Directory -Path $BackupRoot -Force | Out-Null
New-Item -ItemType Directory -Path (Split-Path -Parent $logFile) -Force | Out-Null

function Log($msg) {
	$line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $msg"
	Write-Host $line
	Add-Content -Path $logFile -Value $line
}

function Resolve-MongorestorePath {
	$cmd = Get-Command mongorestore -ErrorAction SilentlyContinue
	if ($cmd -and $cmd.Source) {
		return $cmd.Source
	}

	$candidates = @()
	if (-not [string]::IsNullOrWhiteSpace($env:MONGO_TOOLS_HOME)) {
		$candidates += (Join-Path $env:MONGO_TOOLS_HOME "mongorestore.exe")
	}
	if (-not [string]::IsNullOrWhiteSpace($env:MONGODB_TOOLS_HOME)) {
		$candidates += (Join-Path $env:MONGODB_TOOLS_HOME "mongorestore.exe")
	}
	$candidates += "C:\Program Files\MongoDB\Tools\100\bin\mongorestore.exe"

	foreach ($path in $candidates) {
		if (-not [string]::IsNullOrWhiteSpace($path) -and (Test-Path $path)) {
			return $path
		}
	}

	return $null
}

$mongorestorePath = Resolve-MongorestorePath
if ([string]::IsNullOrWhiteSpace($mongorestorePath)) {
	Log "ERROR: mongorestore not found. Check PATH, MONGO_TOOLS_HOME, or MONGODB_TOOLS_HOME."
	exit 1
}

if ([string]::IsNullOrWhiteSpace($DbName)) {
	$dbDirs = @(Get-ChildItem -Path $BackupRoot -Directory |
		Where-Object { $_.Name -notlike "_restore_tmp_*" -and (Test-Path (Join-Path $_.FullName "*.zip")) })

	if ($dbDirs.Count -eq 0) {
		Log "ERROR: no database backup folder found in $BackupRoot"
		exit 1
	}

	Write-Host "Select a database to restore:"
	for ($i = 0; $i -lt $dbDirs.Count; $i++) {
		Write-Host "  [$($i + 1)] $($dbDirs[$i].Name)"
	}

	$choice = 0
	$answer = Read-Host "Select a database to restore (1-$($dbDirs.Count))"
	if (-not [int]::TryParse($answer, [ref]$choice) -or $choice -lt 1 -or $choice -gt $dbDirs.Count) {
		Log "ERROR: invalid choice '$answer'"
		exit 1
	}
	$DbName = $dbDirs[$choice - 1].Name
}

$dbBackupRoot = Join-Path $BackupRoot $DbName
if (-not (Test-Path -LiteralPath $dbBackupRoot -PathType Container)) {
	Log "ERROR: backup folder not found: $dbBackupRoot"
	exit 1
}

$latestZip = Get-ChildItem -Path $dbBackupRoot -Filter "*.zip" -File |
	Sort-Object LastWriteTime -Descending |
	Select-Object -First 1

if (-not $latestZip) {
	Log "ERROR: no backup zip found in $dbBackupRoot"
	exit 1
}

$extractRoot = Join-Path $BackupRoot ("_restore_tmp_" + (Get-Date -Format "yyyyMMdd_HHmmss"))
New-Item -ItemType Directory -Path $extractRoot -Force | Out-Null

try {
	Log "START restore database '$DbName' from: $($latestZip.FullName)"
	Expand-Archive -LiteralPath $latestZip.FullName -DestinationPath $extractRoot -Force

	$dbFolder = Get-ChildItem -Path $extractRoot -Recurse -Directory |
		Where-Object { $_.Name -eq $DbName } |
		Select-Object -First 1

	if (-not $dbFolder -or -not (Test-Path (Join-Path $dbFolder.FullName "*.bson"))) {
		Log "ERROR: invalid backup zip. No .bson file found for database '$DbName'."
		exit 1
	}

	$dumpRoot = Split-Path -Parent $dbFolder.FullName

	Log "Using mongorestore: $mongorestorePath"
	Log "Restore source dir: $dumpRoot"

	$restoreArgs = @(
		"--host", $DbHost,
		"--nsInclude", "$DbName.*",
		"--dir", $dumpRoot
	)
	if ($Drop.IsPresent) {
		$restoreArgs += "--drop"
	}

	& $mongorestorePath @restoreArgs

	if ($LASTEXITCODE -eq 0) {
		Log "SUCCESS: restore '$DbName' completed"
	} else {
		Log "ERROR: mongorestore failed (exit code $LASTEXITCODE)"
		exit 1
	}
}
catch {
	Log "ERROR: $($_.Exception.Message)"
	exit 1
}
finally {
	if (Test-Path $extractRoot) {
		Remove-Item -Path $extractRoot -Recurse -Force
		Log "CLEANUP: removed temp folder $extractRoot"
	}
}

Log "DONE"