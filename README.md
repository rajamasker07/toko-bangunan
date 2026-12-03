# BangunJaya POS - Sistem Manajemen & Inventaris Toko Bahan Bangunan

Proyek aplikasi terintegrasi untuk pengelolaan data produk, varian, satuan harga bertingkat, kategori hierarkis, dan audit log mutasi stok berbasis waktu (UUIDv7) pada toko bahan bangunan.

Proyek ini terpisah secara modular menjadi tiga sub-proyek terintegrasi:
1. **`backend/`**: RESTful API berbasis **Node.js**, **Express.js**, **TypeScript**, dan **PostgreSQL**.
2. **`frontend/`**: Antarmuka web kasir/admin responsif berbasis **React 18**, **TypeScript**, **Vite**, dan **Tailwind CSS** dengan dukungan penuh **Dark Mode & Light Mode**.
3. **`mobile/`**: Aplikasi operasional gudang berbasis **Expo (React Native)** untuk pemindaian barcode/QR rak, penerimaan barang supplier, opname terstruktur, dan bukti serah terima (POD).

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
- **Node.js** (v18 ke atas) dan **npm**
- **PostgreSQL Server** (aktif di port 5432)

### 2. Jalankan Backend
```bash
cd backend
cp .env.example .env
# Pastikan JWT_ACCESS_SECRET di backend/.env diisi minimal 32 karakter (mis. `openssl rand -hex 32`)
# agar sesi perangkat mobile tetap aktif saat server restart.
npm install
# Inisialisasi database & seed data sampel bahan bangunan
npm run db:init
npm run db:seed
# Jalankan server API (port 5000)
npm run dev
```

### 3. Jalankan Frontend Web
Buka terminal baru:
```bash
cd frontend
npm install
# Jalankan frontend web (port 3000)
npm run dev
```

Buka peramban di: **`http://localhost:3000`**

### 4. Jalankan Aplikasi Mobile Gudang (Expo & Akses LAN)
```bash
cd mobile
cp .env.example .env
npm install
npm run start
```
- **Persistensi Sesi Mobile**: Pastikan `JWT_ACCESS_SECRET` (>= 32 karakter) diset tetap pada `backend/.env`.
- **Akses HTTP LAN Android (API 28+)**: Pada pengembangan/jaringan LAN lokal (`http://192.168.x.x:5000`), biarkan `EXPO_PUBLIC_ALLOW_CLEARTEXT=true` di `mobile/.env` (mengaktifkan `android.usesCleartextTraffic: true` melalui `expo-build-properties`). Untuk build produksi berbasis HTTPS, set `EXPO_PUBLIC_ALLOW_CLEARTEXT=false`.
- **Bypass Firewall Dev**: Saat menjalankan `expo start`, `mobile/metro.config.js` juga meneruskan trafik `/api/*` melalui port Metro (`:8081` -> `127.0.0.1:5000`) secara otomatis.

---

## 📖 Dokumentasi Detail Tiap Proyek

Untuk dokumentasi teknis mendalam, silakan baca dokumentasi masing-masing sub-proyek:
- 📗 [Panduan Tips & Trik Import Data Produk, Varian, dan Multi-Satuan](./docs/PANDUAN_TIPS_TRIK_IMPORT_PRODUK.md)
- 📘 [Dokumentasi Lengkap Backend (API, Skema DB & SQL)](./backend/README.md)
- 📙 [Dokumentasi Lengkap Frontend (Komponen, UX & State)](./frontend/README.md)
