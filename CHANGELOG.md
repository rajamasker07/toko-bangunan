# Changelog

Seluruh perubahan penting pada aplikasi **Toko Bangunan** dicatat dalam dokumen ini.
Format mengacu pada Semantic Versioning (`MAJOR.MINOR.PATCH`).

## [v1.3.2] - 2026-12-06

### Perbaikan Bug
- fix(ci): handle keystore decoding and gradle config in pure Node step (`15f0f1a`)
- fix(ci): replace deprecated setup-android and migrate actions to Node 24 (`8982f1f`)
## [v1.3.1] - 2026-12-06

### Fitur Baru
- feat(mobile): add GitHub Releases in-app APK updater (`07cb190`)
- feat(monorepo): migrate to pnpm + turborepo workspace with @sahabat/shared (#27) (`1227792`)
## [v1.3.0] - 2026-12-05

### Fitur Baru
- feat(ui): add collapsible sidebar submenus, badge aggregation & Ctrl+K switcher (#26) (`84f1116`)
- feat(branding): rebrand web UI to Sahabat Admin & sync dynamic version badge (#25) (`4a2dddb`)
- feat(web): add Goods Receipts monitoring & Stock Opname approval (#24) (`8e76ef0`)
- feat(analytics): add empty/critical stock center, supplier restock & stock velocity (#23) (`d0d98ed`)
- feat(outbound): implement Goods Issue multi-item, quick outbound & offline FIFO queue (#22) (`5034fef`)
- feat(offline): implement full offline-first SQLite mirror, delta sync, FIFO outbox & opname conflict resolution (#20) (`9fe6385`)
- feat(search,config): optimize SQL index barcode/UUID lookup and persist dev JWT/LAN config (#6, #7) (`1ec4070`)
- feat(pod,media): add optional compressed cargo photo and digital signature for reservation pickup (#17) (`9d416eb`)
- feat(notifications,auth): implement push notification alerts, inbox, and multi-operator shift PIN (#19) (`bee64aa`)

### Perbaikan Bug
- fix(mobile): guard optional native modules with requireOptionalNativeModule to prevent RedBox on older Dev Builds (`1cbc85a`)
- fix(reservations): validate UUID on GET /api/reservations/:id to return 400 instead of 500 (#5) (`12dd329`)
- fix(pod,upload): send POD images as base64 JSON to avoid Android ScopedContext FormData failure (`05e7dd4`)
- fix(mobile,pod): replace external camera intent with in-app CameraView and remove deprecated ImagePicker options (`0f2e2e3`)
- fix(notifications): avoid Android channel NPE and restrict test notification to dev mode (`b460f43`)
- fix(backend): watch full src tree with --no-cache in dev script (`271baf5`)
## [v1.2.0] - 2026-11-30

### Fitur Baru
- feat(locations): implement warehouse rack/zone locations, many-to-many placement & QR scan (#18) (`e8bb2da`)
- feat(opname): implement structured stock opname sessions, blind count & approval (#16) (`28a6b50`)
- feat(backend,mobile): add goods receipt module with truck rejection & quick bind barcode (#15, #10) (`0c53501`)
- feat(mobile): add inbound restock + WA sales, reservation pickup + PDF WA, quick opname & audit dashboard (#14) (`581d5c8`)
- feat(mobile,backend): Omni-Search AI hybrid, camera scanner, bulk/out filters & multi-unit calculator (#13, #9) (`640d8af`)
- feat(mobile): setup Expo SDK 58 foundation (com.udsahabat.gudang), auth/PIN/biometrics & field UX (#12) (`cbb3f8c`)
- feat(backend): add instant scan lookup endpoints and transactional idempotency (#11) (`f62316b`)

### Perbaikan Bug
- fix(mobile): stage named pickup PDF via expo-file-system with native preview/print fallback (#14) (`5fbcbc3`)
- fix(mobile): proxy /api via Metro dev server for firewall-proof LAN access (#13) (`abad32f`)
- fix(mobile): add Expo Go & Expo Web compatibility fallbacks (#12) (`9266f60`)
## [v1.1.0] - 2026-11-28

### Fitur Baru
- Sistem penomoran versi terpadu (*Unified Semantic Versioning*) lintas Backend, Frontend, dan endpoint `/api/v1` beserta detektor versi baru otomatis di UI.
- Modul **Riwayat & Analitik Perubahan Harga**: pencatatan otomatis perubahan harga modal, harga jual, dan harga grosir beserta perhitungan *Gross Margin* dan ambang batas peringatan margin kritis.
- **Wizard Update Harga Massal 5 Tahap**: dukungan multi-satuan proporsional (`conversion_factor`), diskon supplier bertingkat (misal `45% + 10% + 0,5%`), PPN pembelian, biaya tambahan pengadaan (*landed cost*), opsi penyesuaian harga jual manual/otomatis jaga margin, dan pembulatan per `500` / `1.000` / `5.000`.
- Grafik tren rata-rata harga modal, harga jual, dan histori margin keuntungan produk (default 90 hari) serta filter default satuan dasar pada detail varian.

### Perbaikan & Keamanan
- Penanganan *refresh token grace window* & *single-flight mutex* untuk mencegah *replay trap* pada request paralel.
- Penguatan RBAC dinamis agar hak akses kustom tidak ter-reset saat server restart serta sensor nominal sensitif (harga modal & hutang supplier) sesuai izin peran.
- Validasi ketat mutasi stok & *guardrail* `reserved_stock` pada sistem reservasi pengambilan barang.

## [v1.0.0] - 2026-11-18

### Rilis Fondasi Awal
- Manajemen katalog produk multi-varian, multi-satuan konversi, kategori bertingkat, merek, dan master supplier berbasis **UUIDv7**.
- Pencarian produk hibrida lokal (*Hybrid Semantic Search* `Xenova/multilingual-e5-small` + *Reciprocal Rank Fusion*).
- Manajemen penyesuaian stok, reservasi barang pelanggan, import/export Excel & backup database SQL, serta autentikasi RBAC multi-peran.
