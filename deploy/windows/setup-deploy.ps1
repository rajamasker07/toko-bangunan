<#
.SYNOPSIS
    Setup otomatis konfigurasi deployment Windows untuk toko-bangunan-monorepo
    (PostgreSQL lokal + Caddy + NSSM + Cloudflare Tunnel).
.EXAMPLE
    .\setup-deploy.ps1 `
        -RepoPath "C:\apps\toko-bangunan" `
        -CaddyPath "C:\caddy" `
        -ApiDomain "api.udsahabat.bid" `
        -AdminDomain "admin.udsahabat.bid" `
        -DbName "toko_bangunan" `
        -DbUser "toko_app" `
        -InstallServices
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$RepoPath,

    [string]$CaddyPath = "C:\caddy",

    [string]$ApiDomain = "api.udsahabat.bid",
    [string]$AdminDomain = "admin.udsahabat.bid",

    [string]$DbHost = "127.0.0.1",
    [int]$DbPort = 5432,
    [string]$DbName = "toko_bangunan",
    [string]$DbUser = "toko_app",

    [string]$TunnelName = "toko-bangunan",
    [string]$DataDir = "C:\data\toko-bangunan",
    [int]$ApiPort = 5000,
    [int]$CaddyPort = 80,

    [string]$OwnerUsername = "owner",
    [string]$OwnerName = "Owner",
    [string]$OwnerEmail = "owner@example.com",

    [switch]$InstallServices
)

$ErrorActionPreference = "Stop"

# Normalize paths
$RepoPath = [System.IO.Path]::GetFullPath($RepoPath)
$CaddyPath = [System.IO.Path]::GetFullPath($CaddyPath)
$DataDir = [System.IO.Path]::GetFullPath($DataDir)
$UploadDir = Join-Path $DataDir "uploads"
$LogDir = Join-Path $DataDir "logs"
$BackupDir = Join-Path $DataDir "backups"
$ApiDir = Join-Path $RepoPath "apps\api"
$AdminDistDir = Join-Path $RepoPath "apps\admin-web\dist"
$EnvPath = Join-Path $ApiDir ".env"
$CaddyfilePath = Join-Path $CaddyPath "Caddyfile"
$CloudflaredDir = Join-Path $env:USERPROFILE ".cloudflared"
$CloudflaredConfigPath = Join-Path $CloudflaredDir "config.yml"

if (-not (Test-Path $ApiDir)) {
    throw "Folder apps\api tidak ditemukan di: $ApiDir"
}

# Create required directories
foreach ($dir in @($UploadDir, $LogDir, $BackupDir, $CaddyPath, $CloudflaredDir)) {
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
}

# Prompt secrets securely (never hardcoded)
$dbPassSecure = Read-Host "Masukkan password PostgreSQL untuk user '$DbUser'" -AsSecureString
$dbPassPlain = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
    [Runtime.InteropServices.Marshal]::SecureStringToBSTR($dbPassSecure)
)
$ownerPassSecure = Read-Host "Masukkan password awal Owner (BOOTSTRAP_OWNER_PASSWORD)" -AsSecureString
$ownerPassPlain = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
    [Runtime.InteropServices.Marshal]::SecureStringToBSTR($ownerPassSecure)
)

# Generate random 48-byte base64 JWT secret
$jwtBytes = New-Object byte[] 48
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($jwtBytes)
$jwtSecret = [Convert]::ToBase64String($jwtBytes)

# Escape password for DATABASE_URL
$dbPassEncoded = [System.Uri]::EscapeDataString($dbPassPlain)
$uploadDirPosix = $UploadDir -replace "\\", "/"
$adminDistPosix = $AdminDistDir -replace "\\", "/"
$logDirPosix = $LogDir -replace "\\", "/"

# 1. Generate apps/api/.env
$envContent = @"
NODE_ENV=production
PORT=$ApiPort

DATABASE_URL=postgresql://${DbUser}:${dbPassEncoded}@${DbHost}:${DbPort}/${DbName}
PGUSER=$DbUser
PGPASSWORD=$dbPassPlain
PGHOST=$DbHost
PGPORT=$DbPort
PGDATABASE=$DbName

JWT_ACCESS_SECRET=$jwtSecret
JWT_ACCESS_EXPIRES_IN=15m
JWT_REFRESH_TTL_DAYS=7
JWT_REFRESH_GRACE_WINDOW_SECONDS=15

CORS_ORIGIN=https://$AdminDomain
UPLOAD_STORAGE_DIR=$uploadDirPosix
MAX_POD_IMAGE_BYTES=2097152

PUSH_SCHEDULER_ENABLED=true
RERANKER_ENABLED=false

BOOTSTRAP_OWNER_USERNAME=$OwnerUsername
BOOTSTRAP_OWNER_NAME=$OwnerName
BOOTSTRAP_OWNER_EMAIL=$OwnerEmail
BOOTSTRAP_OWNER_PASSWORD=$ownerPassPlain
BOOTSTRAP_FORCE_PASSWORD_CHANGE=true
"@

Set-Content -Path $EnvPath -Value $envContent -Encoding UTF8
Write-Host "[OK] Generated $EnvPath" -ForegroundColor Green

# 2. Generate Caddyfile
$caddyContent = @"
{
    auto_https off
}

http://${ApiDomain}:$CaddyPort {
    encode zstd gzip

    request_body {
        max_size 10MB
    }

    reverse_proxy 127.0.0.1:$ApiPort {
        header_up X-Real-IP {http.request.header.CF-Connecting-IP}
        header_up X-Forwarded-Proto https
    }

    log {
        output file "$logDirPosix/caddy-api-access.log" {
            roll_size 10mb
            roll_keep 5
        }
    }
}

http://${AdminDomain}:$CaddyPort {
    encode zstd gzip

    request_body {
        max_size 10MB
    }

    handle /api/* {
        reverse_proxy 127.0.0.1:$ApiPort {
            header_up X-Real-IP {http.request.header.CF-Connecting-IP}
            header_up X-Forwarded-Proto https
        }
    }

    handle = /health {
        reverse_proxy 127.0.0.1:$ApiPort
    }

    handle /assets/* {
        root * "$adminDistPosix"
        header Cache-Control "public, max-age=2592000, immutable"
        file_server
    }

    handle {
        root * "$adminDistPosix"
        try_files {path} /index.html
        file_server
    }

    log {
        output file "$logDirPosix/caddy-admin-access.log" {
            roll_size 10mb
            roll_keep 5
        }
    }
}
"@

Set-Content -Path $CaddyfilePath -Value $caddyContent -Encoding UTF8
Write-Host "[OK] Generated $CaddyfilePath" -ForegroundColor Green

# Validate Caddyfile if caddy is available
$caddyExe = Join-Path $CaddyPath "caddy.exe"
if (-not (Test-Path $caddyExe)) {
    $cmd = Get-Command caddy -ErrorAction SilentlyContinue
    if ($cmd) { $caddyExe = $cmd.Source }
}
if ($caddyExe -and (Test-Path $caddyExe)) {
    & $caddyExe validate --config $CaddyfilePath
    Write-Host "[OK] Caddyfile valid" -ForegroundColor Green
} else {
    Write-Warning "caddy.exe belum ditemukan di $CaddyPath atau PATH. Lewati validasi."
}

# 3. Generate Cloudflare Tunnel config template
$credJson = Get-ChildItem -Path $CloudflaredDir -Filter "*.json" -ErrorAction SilentlyContinue | Select-Object -First 1
if ($credJson) {
    $tunnelId = $credJson.BaseName
    $credPath = $credJson.FullName
} else {
    $tunnelId = "<ISI_TUNNEL_ID>"
    $credPath = Join-Path $CloudflaredDir "<ISI_TUNNEL_ID>.json"
    Write-Warning "File JSON kredensial tunnel belum ada. Jalankan 'cloudflared tunnel login' dan 'cloudflared tunnel create $TunnelName' lalu isi tunnel ID di $CloudflaredConfigPath."
}

$cfContent = @"
tunnel: $tunnelId
credentials-file: $credPath

ingress:
  - hostname: $ApiDomain
    service: http://127.0.0.1:$CaddyPort
  - hostname: $AdminDomain
    service: http://127.0.0.1:$CaddyPort
  - service: http_status:404
"@

Set-Content -Path $CloudflaredConfigPath -Value $cfContent -Encoding UTF8
Write-Host "[OK] Generated $CloudflaredConfigPath" -ForegroundColor Green

# 4. Check build artifacts
$apiEntry = Join-Path $ApiDir "dist\index.js"
if (-not (Test-Path $apiEntry)) {
    Write-Warning "Build API belum ada ($apiEntry). Jalankan 'pnpm install --frozen-lockfile && pnpm build' di $RepoPath."
}
if (-not (Test-Path (Join-Path $AdminDistDir "index.html"))) {
    Write-Warning "Build Admin Web belum ada ($AdminDistDir\index.html)."
}

# 5. Optional: register Windows services via NSSM
if ($InstallServices) {
    $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
        [Security.Principal.WindowsBuiltInRole]::Administrator
    )
    if (-not $isAdmin) {
        throw "Jalankan PowerShell sebagai Administrator untuk menggunakan -InstallServices."
    }

    $nssm = Get-Command nssm -ErrorAction Stop
    $node = Get-Command node -ErrorAction Stop

    # TokoBangunanAPI
    & $nssm.Source install TokoBangunanAPI $node.Source "dist/index.js" | Out-Null
    & $nssm.Source set TokoBangunanAPI AppDirectory $ApiDir | Out-Null
    & $nssm.Source set TokoBangunanAPI AppStdout (Join-Path $LogDir "api-out.log") | Out-Null
    & $nssm.Source set TokoBangunanAPI AppStderr (Join-Path $LogDir "api-err.log") | Out-Null
    & $nssm.Source set TokoBangunanAPI Start SERVICE_AUTO_START | Out-Null
    & $nssm.Source set TokoBangunanAPI AppRestartDelay 5000 | Out-Null

    # TokoBangunanCaddy
    if (-not (Test-Path $caddyExe)) {
        throw "caddy.exe tidak ditemukan untuk registrasi service."
    }
    & $nssm.Source install TokoBangunanCaddy $caddyExe "run --config `"$CaddyfilePath`"" | Out-Null
    & $nssm.Source set TokoBangunanCaddy AppDirectory $CaddyPath | Out-Null
    & $nssm.Source set TokoBangunanCaddy AppStdout (Join-Path $LogDir "caddy-out.log") | Out-Null
    & $nssm.Source set TokoBangunanCaddy AppStderr (Join-Path $LogDir "caddy-err.log") | Out-Null
    & $nssm.Source set TokoBangunanCaddy Start SERVICE_AUTO_START | Out-Null

    Write-Host "[OK] Service TokoBangunanAPI dan TokoBangunanCaddy terdaftar." -ForegroundColor Green
    Write-Host "Jalankan: nssm start TokoBangunanAPI; nssm start TokoBangunanCaddy"
}

Write-Host "`nSelesai. Cek deploy\windows\README.md untuk langkah lanjutan (Cloudflare service & Task Scheduler)." -ForegroundColor Cyan
