param(
	[Parameter(Mandatory)] [string] $PrometheusUid,
	[Parameter(Mandatory)] [string] $LokiUid,
	[string] $DashboardUid = 'wms-backend',
	[string] $OutFile = 'wms-dashboard.json'
)

$ErrorActionPreference = 'Stop'

$content = Get-Content (Join-Path $PSScriptRoot 'sample.dashboard.json') -Raw -Encoding UTF8
$content = $content.Replace('${DS_PROMETHEUS}', $PrometheusUid).
	Replace('${DS_LOKI}', $LokiUid).
	Replace('__DASHBOARD_UID__', $DashboardUid)

$outPath = Join-Path $PSScriptRoot $OutFile
[IO.File]::WriteAllText($outPath, $content)

Write-Host "Created $outPath"