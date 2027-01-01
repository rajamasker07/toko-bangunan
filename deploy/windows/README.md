# Deployment Windows (PostgreSQL + Caddy + NSSM + Cloudflare Tunnel)

## 1. Prasyarat (install manual)
- **Node.js >= 22 LTS** + **pnpm** (`corepack enable` atau `npm i -g pnpm@10.34.9`)
- **Git** (dengan kredensial non-interaktif: SSH deploy key atau token read-only untuk auto-update)
- **PostgreSQL** (buat database & user, misal `toko_bangunan` / `toko_app`)
- **Caddy** (`C:\caddy\caddy.exe`)
- **NSSM** (ada di `PATH`)
- **cloudflared** (ada di `PATH`)

## 2. Clone & build aplikasi
```powershell
git clone <URL_REPO> C:\apps\toko-bangunan
cd C:\apps\toko-bangunan
pnpm install --frozen-lockfile
pnpm build
```

## 3. Setup Cloudflare Tunnel (manual, butuh browser OAuth)
Pastikan domain `udsahabat.bid` sudah aktif di akun Cloudflare Anda.
```powershell
cloudflared tunnel login
cloudflared tunnel create toko-bangunan
cloudflared tunnel route dns toko-bangunan api.udsahabat.bid
cloudflared tunnel route dns toko-bangunan admin.udsahabat.bid
```

## 4. Jalankan `setup-deploy.ps1` (PowerShell sebagai Administrator)
Script ini otomatis membuat `apps/api/.env`, `C:\caddy\Caddyfile` (dual subdomain `api.udsahabat.bid` & `admin.udsahabat.bid`), `config.yml` Cloudflare, dan mendaftarkan Windows service via NSSM.
```powershell
cd C:\apps\toko-bangunan\deploy\windows
.\setup-deploy.ps1 `
    -RepoPath "C:\apps\toko-bangunan" `
    -CaddyPath "C:\caddy" `
    -ApiDomain "api.udsahabat.bid" `
    -AdminDomain "admin.udsahabat.bid" `
    -DbName "toko_bangunan" `
    -DbUser "toko_app" `
    -InstallServices
```

Start service API & Caddy:
```powershell
nssm start TokoBangunanAPI
nssm start TokoBangunanCaddy
```

### Mengubah konfigurasi `.env` sebelum atau sesudah eksekusi
- **Nama database, host, port, user, owner, port API**: kirim lewat parameter flag saat menjalankan `setup-deploy.ps1` (`-DbName`, `-DbUser`, `-DbHost`, `-DbPort`, `-OwnerUsername`, `-OwnerName`, `-OwnerEmail`, `-ApiPort`, `-DataDir`), atau ubah nilai default di blok `param(...)` pada `deploy/windows/setup-deploy.ps1`.
- **Password DB (`PGPASSWORD`) & password Owner (`BOOTSTRAP_OWNER_PASSWORD`)**: tidak di-hardcode di script; akan diminta secara aman lewat prompt `Read-Host -AsSecureString` saat runtime.
- **`JWT_ACCESS_SECRET`**: script selalu men-generate nilai acak 48-byte Base64. Untuk memakai nilai custom, edit `apps\api\.env` setelah script selesai lalu restart service (`nssm restart TokoBangunanAPI`). Jangan tulis secret asli ke file script yang di-commit ke Git.
- **Variabel `.env` lainnya** (`JWT_ACCESS_EXPIRES_IN`, `JWT_REFRESH_TTL_DAYS`, `MAX_POD_IMAGE_BYTES`, `PUSH_SCHEDULER_ENABLED`, `RERANKER_ENABLED`, `BOOTSTRAP_FORCE_PASSWORD_CHANGE`): ubah langsung di blok `$envContent` pada `deploy/windows/setup-deploy.ps1` sebelum eksekusi, atau edit `apps\api\.env` setelahnya lalu jalankan `nssm restart TokoBangunanAPI`.

## 5. Pasang service `cloudflared`
> Catatan Windows: service `cloudflared` membaca config dari `systemprofile`. Salin `config.yml` dan file `<TUNNEL_ID>.json` dari `%USERPROFILE%\.cloudflared\` ke `C:\Windows\System32\config\systemprofile\.cloudflared\`.

```powershell
$cfSrc = "$env:USERPROFILE\.cloudflared"
$cfDst = "C:\Windows\System32\config\systemprofile\.cloudflared"
New-Item -ItemType Directory -Force -Path $cfDst | Out-Null
Copy-Item "$cfSrc\config.yml", "$cfSrc\*.json" $cfDst -Force
cloudflared service install
Start-Service cloudflared
```

## 6. Jadwalkan auto-update (`update.ps1`) & backup (`backup.ps1`)
Di **Task Scheduler** buat 2 task:
- **Backup harian (01:30)**:
  - Program: `powershell.exe`
  - Arguments: `-ExecutionPolicy Bypass -File "C:\apps\toko-bangunan\deploy\windows\backup.ps1" -RepoPath "C:\apps\toko-bangunan"`
- **Update harian (02:00)**:
  - Program: `powershell.exe`
  - Arguments: `-ExecutionPolicy Bypass -File "C:\apps\toko-bangunan\deploy\windows\update.ps1" -RepoPath "C:\apps\toko-bangunan"`
  - Centang **Run whether user is logged on or not** dan **Run with highest privileges**.

## 7. Verifikasi (jalankan berurutan)
1. Cek API lokal: `Invoke-WebRequest http://127.0.0.1:5000/health` → `200 OK`
2. Cek Caddy lokal: `Invoke-WebRequest http://127.0.0.1:80/health -Headers @{Host="api.udsahabat.bid"}` → `200 OK`
3. Buka `https://api.udsahabat.bid/health` dari luar jaringan toko → `200 OK`
4. Buka `https://admin.udsahabat.bid` dari luar jaringan toko → login Owner muncul.
5. Restart PC → pastikan semua service (`TokoBangunanAPI`, `TokoBangunanCaddy`, `cloudflared`, `postgresql`) otomatis `Running`.
