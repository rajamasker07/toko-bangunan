<#
.SYNOPSIS
    Script auto-update terjadwal dari GitHub (misal via Task Scheduler jam 02:00).
    Melakukan backup DB, pull fast-forward, rebuild, restart NSSM, health check,
    dan rollback otomatis jika health check gagal.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$RepoPath,

    [string]$Branch = "main",
    [string]$DataDir = "C:\data\toko-bangunan",
    [string]$ServiceName = "TokoBangunanAPI",
    [string]$HealthUrl = "http://127.0.0.1:5000/health",
    [int]$HealthTimeoutSec = 30
)

$ErrorActionPreference = "Stop"

$RepoPath = [System.IO.Path]::GetFullPath($RepoPath)
$LogDir = Join-Path $DataDir "logs"
$BackupDir = Join-Path $DataDir "backups"
$LogFile = Join-Path $LogDir "update.log"
$EnvFile = Join-Path $RepoPath "apps\api\.env"

New-Item -ItemType Directory -Force -Path $LogDir, $BackupDir | Out-Null

function Write-Log([string]$Message) {
    $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    $line = "[$ts] $Message"
    Add-Content -Path $LogFile -Value $line -Encoding UTF8
    Write-Host $line
}

function Load-DotEnv([string]$Path) {
    if (-not (Test-Path $Path)) { return }
    Get-Content $Path | ForEach-Object {
        $line = $_.Trim()
        if ($line -eq "" -or $line.StartsWith("#")) { return }
        $idx = $line.IndexOf("=")
        if ($idx -gt 0) {
            $k = $line.Substring(0, $idx).Trim()
            $v = $line.Substring($idx + 1).Trim()
            Set-Item -Path "env:$k" -Value $v
        }
    }
}

function Test-Health {
    for ($i = 0; $i -lt $HealthTimeoutSec; $i++) {
        try {
            $resp = Invoke-WebRequest -Uri $HealthUrl -UseBasicParsing -TimeoutSec 3
            if ($resp.StatusCode -eq 200) { return $true }
        } catch { }
        Start-Sleep -Seconds 1
    }
    return $false
}

Push-Location $RepoPath
try {
    Write-Log "Memulai pengecekan update (branch: $Branch)..."
    git fetch origin $Branch | Out-Null

    $localCommit = (git rev-parse HEAD).Trim()
    $remoteCommit = (git rev-parse "origin/$Branch").Trim()

    if ($localCommit -eq $remoteCommit) {
        Write-Log "Tidak ada update ($localCommit). Selesai."
        exit 0
    }

    Write-Log "Update ditemukan: $localCommit -> $remoteCommit"

    # Backup PostgreSQL sebelum update
    Load-DotEnv $EnvFile
    $pgDump = Get-Command pg_dump -ErrorAction SilentlyContinue
    if ($pgDump -and $env:PGDATABASE) {
        $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
        $dumpFile = Join-Path $BackupDir "pre-update-$stamp.dump"
        & $pgDump.Source -Fc -f $dumpFile
        Write-Log "Backup DB selesai: $dumpFile"
    } else {
        Write-Log "PERINGATAN: pg_dump atau PGDATABASE tidak tersedia, backup pre-update dilewati."
    }

    # Pull fast-forward
    git pull --ff-only origin $Branch
    if ($LASTEXITCODE -ne 0) {
        throw "git pull --ff-only gagal."
    }

    # Install & build
    pnpm install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { throw "pnpm install gagal." }

    pnpm build
    if ($LASTEXITCODE -ne 0) { throw "pnpm build gagal." }

    # Restart API service (Caddy otomatis membaca apps/admin-web/dist baru)
    nssm restart $ServiceName | Out-Null
    Write-Log "Service $ServiceName direstart. Menunggu health check..."

    if (Test-Health) {
        Write-Log "SUKSES: Update ke $remoteCommit aktif dan /health 200 OK."
        exit 0
    }

    # Rollback otomatis jika health check gagal
    Write-Log "GAGAL: Health check gagal setelah update. Rollback ke $localCommit..."
    git reset --hard $localCommit
    pnpm install --frozen-lockfile
    pnpm build
    nssm restart $ServiceName | Out-Null

    if (Test-Health) {
        Write-Log "ROLLBACK SUKSES: Kembali ke $localCommit dan /health 200 OK."
    } else {
        Write-Log "KRITIS: Rollback ke $localCommit selesai tetapi /health tetap gagal!"
    }
    exit 1
} catch {
    Write-Log "ERROR: $($_.Exception.Message)"
    exit 1
} finally {
    Pop-Location
}
