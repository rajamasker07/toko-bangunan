# Sahabat Admin & UD Sahabat Gudang — Monorepo Manajemen Toko Bahan Bangunan

Proyek aplikasi terintegrasi untuk pengelolaan data produk, varian, satuan harga bertingkat, kategori hierarkis, operasional gudang mobile, dan audit log mutasi stok berbasis waktu (UUIDv7) pada toko bahan bangunan.

Proyek ini menggunakan **pnpm Workspaces (`pnpm@10.34.9`) + Turborepo** dengan struktur monorepo:
1. **`apps/api/` (`@sahabat/api`)**: RESTful API berbasis **Node.js**, **Express.js**, **TypeScript**, dan **PostgreSQL**.
2. **`apps/admin-web/` (`@sahabat/admin-web`)**: Antarmuka web **Sahabat Admin** berbasis **React 19**, **TypeScript**, **Vite**, dan **Tailwind CSS** dengan dukungan penuh **Dark Mode & Light Mode**.
3. **`apps/gudang-mobile/` (`@sahabat/gudang-mobile`)**: Aplikasi operasional gudang berbasis **Expo SDK 58 (React Native)** untuk pemindaian barcode/QR rak, penerimaan barang supplier, opname terstruktur, mode offline-first, dan bukti serah terima (POD).
4. **`packages/shared/` (`@sahabat/shared`)**: Paket kontrak & utilitas murni bersama (RBAC catalog & hierarchy, decimal rounding 2 digit, formatter Rupiah/qty/stok, konversi multi-satuan, normalisasi & template pesan WhatsApp, validasi, serta DTO API).

---

## 🏗️ Fitur Unggulan Sistem (Toko Bangunan)

- **Pengelolaan Multi-Variant Produk**: 1 produk dapat memiliki banyak varian (ukuran pipa, kapasitas cat, tebal besi).
- **Otomatis 1 Varian**: Produk sederhana tanpa varian otomatis dibuatkan 1 varian standar di database secara seamless.
- **Satuan Harga Bertingkat (Multi-Unit Pricing)**: Mendukung satuan dasar (*Sak*, *Batang*, *Dus*, *Pail*) dan satuan turunan grosir (*Truk*, *Ikat*, *Keping*) beserta faktor konversi.
- **Kategori Bertingkat (Hierarchical Tree)**: Sub-kategori rekursif bersarang tanpa batas (Induk → Sub-Kategori → Sub-Sub-Kategori).
- **UUID v7 (RFC 9562)**: Seluruh ID produk, varian, satuan, dan transaksi mutasi stok menggunakan UUID v7 berbasis waktu yang ramah performa indeks B-Tree PostgreSQL.
- **Stock Adjustment & Audit Trail Log Mutasi**: Penyesuaian stok opname / barang masuk / barang rusak secara transaksional ACID dengan riwayat log permanen.
- **Dark Mode & Light Mode**: Switch tema instan yang tersimpan di browser.
- **UX Cepat & Ramah Pengguna**: Pencarian instan, filter status stok kritis, ekspor CSV, dan notifikasi toast.

---

## ⚡ Cara Menjalankan Proyek (Quick Start)

### 1. Prasyarat
- **Node.js** (v22 ke atas) dan **pnpm** (`corepack enable pnpm`)
- **PostgreSQL Server** (aktif di port 5432)

### 2. Instalasi Monorepo & Build Shared Contract
```bash
corepack enable pnpm
pnpm install
```

### 3. Inisialisasi Database & Jalankan Semua Server Dev
```bash
cp apps/api/.env.example apps/api/.env
# Pastikan JWT_ACCESS_SECRET di apps/api/.env diisi minimal 32 karakter (mis. `openssl rand -hex 32`)
# agar sesi perangkat mobile tetap aktif saat server restart.

# Inisialisasi database & seed data sampel bahan bangunan
pnpm --filter @sahabat/api db:init
pnpm --filter @sahabat/api db:seed

# Jalankan Backend API (5000) & Sahabat Admin Web (3000) secara paralel via Turborepo
pnpm dev
```

Buka panel web admin di: **`http://localhost:3000`**

### 4. Jalankan Aplikasi Mobile Gudang (Expo & Akses LAN)
```bash
cp apps/gudang-mobile/.env.example apps/gudang-mobile/.env
pnpm dev:mobile
```
- **Persistensi Sesi Mobile**: Pastikan `JWT_ACCESS_SECRET` (>= 32 karakter) diset tetap pada `apps/api/.env`.
- **Akses HTTP LAN Android (API 28+)**: Pada pengembangan/jaringan LAN lokal (`http://192.168.x.x:5000`), biarkan `EXPO_PUBLIC_ALLOW_CLEARTEXT=true` di `apps/gudang-mobile/.env` (mengaktifkan `android.usesCleartextTraffic: true` melalui `expo-build-properties`). Untuk build produksi berbasis HTTPS, set `EXPO_PUBLIC_ALLOW_CLEARTEXT=false`.
- **Bypass Firewall Dev**: Saat menjalankan `pnpm dev:mobile`, `apps/gudang-mobile/metro.config.js` juga meneruskan trafik `/api/*` melalui port Metro (`:8081` -> `127.0.0.1:5000`) secara otomatis.

### 5. Build, Typecheck, Test & Deploy Standalone Production
```bash
pnpm build       # Build @sahabat/shared -> @sahabat/api + @sahabat/admin-web
pnpm typecheck   # Typecheck seluruh workspace
pnpm test        # Jalankan suite unit/contract test DB-free lintas workspace

# Ekstrak bundle produksi API mandiri (tanpa symlink workspace)
pnpm deploy:api /opt/sahabat-api && cp version.json /opt/sahabat-api/version.json
```

---

## 📖 Dokumentasi Detail Tiap Proyek

Untuk dokumentasi teknis mendalam, silakan baca dokumentasi masing-masing sub-proyek:
- 📗 [Panduan Tips & Trik Import Data Produk, Varian, dan Multi-Satuan](./docs/PANDUAN_TIPS_TRIK_IMPORT_PRODUK.md)
- 📘 [Dokumentasi Lengkap Backend (API, Skema DB & SQL)](./apps/api/README.md)
- 📙 [Dokumentasi Lengkap Frontend (Komponen, UX & State)](./apps/admin-web/README.md)
