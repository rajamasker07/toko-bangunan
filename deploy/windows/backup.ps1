<#
.SYNOPSIS
    Backup harian PostgreSQL (pg_dump -Fc) dan folder upload, dengan retensi otomatis.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$RepoPath,

    [string]$DataDir = "C:\data\toko-bangunan",
    [int]$RetentionDays = 14
)

$ErrorActionPreference = "Stop"

$EnvFile = Join-Path $RepoPath "apps\api\.env"
$UploadDir = Join-Path $DataDir "uploads"
$BackupDir = Join-Path $DataDir "backups"
$LogDir = Join-Path $DataDir "logs"
$LogFile = Join-Path $LogDir "backup.log"

New-Item -ItemType Directory -Force -Path $BackupDir, $LogDir | Out-Null

function Write-Log([string]$Message) {
    $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    $line = "[$ts] $Message"
    Add-Content -Path $LogFile -Value $line -Encoding UTF8
    Write-Host $line
}

if (Test-Path $EnvFile) {
    Get-Content $EnvFile | ForEach-Object {
        $line = $_.Trim()
        if ($line -eq "" -or $line.StartsWith("#")) { return }
        $idx = $line.IndexOf("=")
        if ($idx -gt 0) {
            Set-Item -Path "env:$($line.Substring(0, $idx).Trim())" -Value $line.Substring($idx + 1).Trim()
        }
    }
}

$stamp = Get-Date -Format "yyyyMMdd-HHmmss"

# 1. Backup PostgreSQL
$dumpFile = Join-Path $BackupDir "db-$stamp.dump"
pg_dump -Fc -f $dumpFile
Write-Log "Backup DB selesai: $dumpFile"

# 2. Backup uploads
if (Test-Path $UploadDir) {
    $zipFile = Join-Path $BackupDir "uploads-$stamp.zip"
    Compress-Archive -Path (Join-Path $UploadDir "*") -DestinationPath $zipFile -Force
    Write-Log "Backup uploads selesai: $zipFile"
}

# 3. Hapus backup lama
$cutoff = (Get-Date).AddDays(-$RetentionDays)
Get-ChildItem -Path $BackupDir -File | Where-Object { $_.LastWriteTime -lt $cutoff } | ForEach-Object {
    Remove-Item $_.FullName -Force
    Write-Log "Hapus backup lama: $($_.Name)"
}
