# optimize_ai_token_usage — plan

> Editable **intent** file: ideas + plans — what we *mean to do*.
> This is NOT the event log. `events.jsonl` -> `summary.md` records what
> *happened*; this file records what we *intend*. The AI reads it at
> session start and edits it directly (like `PROJECT_MAP.md`): add ideas
> and plans, check items off, move done work down to Shipped. Plans are
> never logged as events.

## Ideas
_Loose thoughts, not yet committed to._

## Active plans
### Issue #52 — Pengambilan Bertahap (Partial Pickup) Tiket `PICKUP_NOW` & Auto-Convert EOD ke `RESERVATION`
- [x] **#53 `feat(db)` (`apps/api/src/db/init.ts`, `testIssue53PartialPickupSchema.ts`)**: tambah status `PARTIAL_PICKUP` + kolom `converted_reservation_id` & `converted_at` pada `warehouse_pickup_tickets`, tabel `warehouse_pickup_handovers` & `warehouse_pickup_handover_items` (agregasi `qty_picked`/`qty_remaining` per `order_item_id`), serta index lookup & sweep job EOD.
- [x] **#54 `feat(shared)` (`packages/shared/src/types/index.ts`, `testShared.ts`, `admin-web`, `gudang-mobile`)**: tambah `'PARTIAL_PICKUP'` ke `WAREHOUSE_PICKUP_TICKET_STATUSES`, kontrak DTO handover per trip & field progres item (`qty_picked`/`qty_remaining`), re-export konsumen, dan entri `PARTIAL_PICKUP` minimal di `STATUS_META` `PickupTicketView.tsx`.
- [x] **#55 `feat(api)` (`serviceOrderService.ts`, `serviceOrderController.ts`, `routes/api.ts`, `serviceOrderScheduler.ts`, `reservationService.ts`)**: endpoint `POST /pickup-tickets/:id/handover` (potong stok fisik per trip, validasi `qty`, idempotensi, log handover), delegasi `/complete` 1 aksi, filter multi-status & `partial_pickup_count`, serta job auto-convert EOD ke `RESERVATION` (`TTP-...`).
- [x] **#56 `feat(gudang-mobile)` (`types/index.ts`, `apiClient.ts`, `pickupReceiptPdf.ts`, `_layout.tsx`, `queue.tsx`, `pickups.tsx`, `app/p/[code].tsx`, `testMobileFoundation.ts`)**: UX pengambilan bertahap 1 QR, filter multi-status & badge aktif, tombol cepat `+1`/`-1`/input qty & **"Ambil Semua Sisa"**, riwayat trip handover, banner konversi EOD, dan struk update sisa PDF/WA per trip.
- [x] **#57 `feat(admin-web)` (`PickupTicketView.tsx`, `api.ts`, `App.tsx`, `DashboardView.tsx`)**: tampilkan badge `PARTIAL_PICKUP`, kartu & filter multi-status (`Aktif`/`Diambil Sebagian`), progres per item, riwayat handover per trip + foto bukti, info konversi EOD `TTP-...`, dan konfirmasi selesai sisa darurat.

## Next

## Someday / maybe

## Shipped
### Fitur Rollback Import Data (Batas 30 Menit)
- [x] **Skema Database (`apps/api/src/db/init.ts`)**: tabel idempoten `import_batches` (riwayat permanen + `expires_at` 30 menit) dan `import_batch_items` (snapshot `before_data` / `after_data` dengan urutan `seq`).
- [x] **Snapshot Collector & Pipeline Commit (`apps/api/src/services/import/*`, `importService.ts`)**: rekam mutasi `create`, `update`, dan `auto_create` pada `brands`, `categories`, `suppliers` (`+ supplier_sales`), dan `products` (`+ product_variants`, `variant_units`, `price_history`, `stock_movements`) tanpa kolom vektor `embedding`.
- [x] **Rollback Service, Deteksi Konflik All-or-Nothing & Auto-Purge (`apps/api/src/services/importRollbackService.ts`, `serviceOrderScheduler.ts`)**: validasi RBAC & batas 30 menit via jam DB, cek drift `after_data` + pemakaian transaksi hilir (`409 IMPORT_ROLLBACK_CONFLICT`), rollback mundur `seq DESC`, pembersihan kondisional master `auto_create`, serta purge otomatis `import_batch_items` setelah >30 menit atau pasca-rollback.
- [x] **REST API (`apps/api/src/controllers/importController.ts`, `routes/api.ts`)**: perluas respons `commit` dengan `batch_id`/`expires_at`/`remaining_seconds`, tambah `GET /api/import/batches` dan `POST /api/import/batches/:id/rollback`.
- [x] **Web Admin UI (`apps/admin-web`)**: countdown `MM:SS` + tombol Rollback di Step 4 `ImportWizard.tsx`, tab **Riwayat Import** di `ImportDataView.tsx` (`ImportHistoryPanel.tsx`), serta modal konfirmasi & modal daftar konflik (`ImportRollbackShared.tsx`).
- [x] **Verifikasi**: `@sahabat/api` & `@sahabat/admin-web` typecheck, `@sahabat/admin-web` build, `testVersioning.ts`, dan `testImportRollback.ts` lulus. (Catatan: `testIssue26Navigation.ts` gagal pre-existing `21 !== 20`; uji DB live butuh konfigurasi `.env` PostgreSQL).
### Issue #46 — [Kasir/Admin] Penerbitan ulang kupon pengambilan (KPT) untuk sisa barang pada reservasi PARTIAL (Opsi A)
- [x] **Shared & Backend Enrichment (`packages/shared`, `apps/api`)**: tambah `reservation_status` & `reservation_available_for_coupon_base` pada `ReservationPickupCoupon` (`ReservationCouponService.listCoupons` & `queryCouponSingle`) + perluas pencarian `ReservationService.getReservations` untuk mencocokkan kode kupon lama `KPT-...`.
- [x] **API Client & Tipe (`apps/admin-web`)**: tambah `site_type`, `qty_active_coupons_base`, `available_for_coupon_base`, re-export `IssueReservationPickupCoupon*`, dan tambah `api.issueReservationCoupon()` (`POST /reservations/:id/coupons`).
- [x] **UI Penerbitan Kupon Sisa (`apps/admin-web/src/components/ReservationCouponView.tsx`)**: tambah tombol **Terbitkan Kupon** (pencarian reservasi gudang aktif via `TTP-...` / `KPT-...` / nama pelanggan), aksi **Terbitkan Kupon Sisa** pada baris & modal detail kupon `COMPLETED`/`EXPIRED`/`CANCELLED` saat induk `PENDING`/`PARTIAL` masih punya saldo bebas, serta modal penerbitan dengan validasi `0 < qty_coupon_base <= available_for_coupon_base`.
- [x] **Verifikasi `apps/kasir-mobile`**: perbarui placeholder pencarian di `reservations.tsx` untuk `KPT-...` dan tambah asersi penerbitan ulang pasca-`COMPLETED` parsial di `testKasirReservationCouponsIssue43.ts`.
- [x] **Verifikasi**: `@sahabat/shared` build, `typecheck` (`shared`, `api`, `kasir-mobile`, `admin-web`), `@sahabat/admin-web` build, `@sahabat/kasir-mobile` test, dan `@sahabat/api` test lulus. (Catatan: `@sahabat/gudang-mobile` memiliki 3 error typecheck pre-existing dari commit `4b44eae`).
### Issue #44 — [Tahap 3.5c][Gudang Mobile & Web Admin] Scan QR & Serah-Terima Kupon Titipan (`KPT-...`) di HP Gudang + Konfigurasi TTL & Pantauan di Sahabat Admin
- [x] **Deep Link & API Client (`apps/gudang-mobile`)**: tambah dukungan QR `udsahabat://kpt/:code` / `bangunjaya://coupon/...` / kode mentah `KPT-...` di `deepLink.ts`, `coupon_code` di `pushNotifications.ts`, tipe `ReservationPickupCoupon*` di `types/index.ts`, dan method API kupon di `apiClient.ts`.
- [x] **Antrean & Layar Tebus `KPT-...` (`apps/gudang-mobile`)**: tambah sub-tab/toggle `Kupon KPT` vs `Tiket TTP` di `app/(tabs)/reservations.tsx`, badge tab & pintasan Beranda, layar baru `app/kpt/[code].tsx` (site mismatch guard, koreksi penerima, `qty_actual_loaded_base <= qty_coupon_base`, foto & tanda tangan opsional, online-only + idempotency key, bagikan PDF/WA lewat reuse `pickupReceiptPdf.ts`, batal kupon khusus `reservations:cancel`), serta guard saldo bebas darurat di `app/r/[code].tsx`.
- [x] **Pantauan & Konfigurasi TTL (`apps/admin-web`)**: tambah sub-menu `Kupon Titipan Gudang` (`reservation-coupons`) di Sidebar grup Gudang, `ReservationCouponView.tsx` (4 KPI status, strip chip per gudang, filter & pencarian, modal detail + foto/TTD, pembatalan manual, dan modal konfigurasi TTL auto-expire `1–168` jam khusus `master:write`), serta banner ringkasan di `DashboardView.tsx`.
- [x] **Verifikasi**: `pnpm --filter @sahabat/gudang-mobile test`, `pnpm --filter @sahabat/api test` (`testIssue26Navigation` 20 tab), `pnpm --filter @sahabat/admin-web build`, dan `pnpm typecheck` lulus.
### Issue #42 — [Tahap 3.5a][Shared & Backend] Skema & API Kupon Pengambilan Titipan Gudang (`KPT-...`), Kunci Saldo Parsial, Auto-Expire TTL & Tebus Aktual
- [x] **Kontrak `@sahabat/shared`** (`packages/shared/src/types/index.ts`): `RESERVATION_PICKUP_COUPON_STATUSES`, `ReservationPickupCouponConfig` (default `ttl_hours: 4`), `ReservationPickupCoupon`, `ReservationPickupCouponItem`, `ReservationPickupCouponListResponse`, dan DTO `IssueReservationPickupCouponRequest`, `RedeemReservationPickupCouponRequest`, `CancelReservationPickupCouponRequest`.
- [x] **Skema Database Idempoten** (`apps/api/src/db/init.ts`): seed `store_settings` `'reservation_pickup_coupon_config'`, tabel `reservation_pickup_coupons` & `reservation_pickup_coupon_items`, beserta indeks lookup & TTL.
- [x] **Logika Bisnis, Guard Saldo & Auto-Expire** (`apps/api/src/services/reservationCouponService.ts`, `reservationService.ts`, `serviceOrderScheduler.ts`): terbit parsial `KPT-YYYYMMDD-XXXX` khusus `WAREHOUSE`, guard saldo bebas pada `pickupReservation`, auto-cancel kupon aktif saat `cancelReservation`/`closePartialReservation`, tebus aktual `qty_actual_loaded_base <= qty_coupon_base` dengan pengembalian selisih ke `TTP-...`, serta auto-expire 1 menit & lazy sweep.
- [x] **Controller & REST Endpoints** (`apps/api/src/controllers/reservationCouponController.ts`, `apps/api/src/routes/api.ts`): `/reservations/:id/coupons`, `/reservation-coupons/config`, `/reservation-coupons`, `/reservation-coupons/by-code/:code`, `/reservation-coupons/:id`, `/reservation-coupons/:id/cancel`, `/reservation-coupons/:id/redeem`.
- [x] **Verifikasi**: `pnpm --filter @sahabat/shared build`, `pnpm typecheck` (6/6 paket), dan `pnpm --filter @sahabat/api test` lulus. Skrip E2E `apps/api/src/scripts/testIssue42ReservationCoupons.ts` (`test:issue42`) gagal koneksi DB karena kredensial PostgreSQL `.env` belum dikonfigurasi di worktree.
### Issue #37 — [Tahap 4.1][Kasir App] Cetak Mini Thermal Printer Bluetooth 58mm/80mm
- [x] Tambah `expo-print`, `react-native-mmkv`, `react-native-svg`, izin Bluetooth Android (`app.config.ts`), dan local Expo module `apps/kasir-mobile/modules/thermal-printer` (Kotlin RFCOMM SPP + fallback insecure socket).
- [x] Buat `printerPreferences.ts` (MMKV), `qrMatrix.ts` (QR offline SVG + ESC/POS raster/native), `escposReceipt.ts` (58mm/80mm, potong terpisah per gudang `PKP-...`, slip Toko Utama opsional, struk `TTP-...`), dan `htmlReceiptFallback.ts` (`expo-print`).
- [x] Buat `thermalPrinterService.ts` + `PrinterContext.tsx` dengan fallback otomatis ke `expo-print` saat Bluetooth mati/terputus.
- [x] Integrasi UI: `PrinterSettingsModal.tsx` + chip status printer di Top Bar, upgrade `OrderReceiptPreviewModal.tsx` (QR SVG, cetak per tiket / semua, auto-print configurable), tombol **Cetak Ulang (Reprint)** di `kasir.tsx`, dan 1-tap **Cetak TTP** di `reservations.tsx`.
- [x] Tambah `testKasirThermalPrinterIssue37.ts` dan verifikasi `pnpm --filter @sahabat/kasir-mobile test` & `pnpm typecheck`.
### Issue #40 — [Tahap 3.4b][Web Admin] Pantauan Struk Ambil Gudang (`PKP-...`) di Sahabat Admin
- [x] Buat branch fitur `feat/issue-40-admin-pickup-tickets` dari `origin/dev` (`013f0ef`).
- [x] Tambah kontrak `WarehousePickupTicketSummary` & `WarehousePickupTicketSiteSummary` di `@sahabat/shared` + perluas `ServiceOrderService.listPickupTickets` di `@sahabat/api` untuk ringkasan badge `PENDING_PICKUP` per Gudang (`by_site`) dan pencarian `receiver_name` / `customer_phone`.
- [x] Integrasikan sub-menu `Struk Ambil Gudang` (`pickup-tickets`) ke `rbac.ts`, `navigation.ts`, `Sidebar.tsx`, `QuickMenuSwitcherModal`, `DashboardView.tsx`, dan `App.tsx`.
- [x] Bangun `PickupTicketView.tsx` (strip badge `PENDING_PICKUP` per Gudang, filter `PENDING_PICKUP` & `COMPLETED`, tabel berpaginasi, modal detail + foto bukti muat, serta aksi darurat konfirmasi selesai muat untuk Owner/Admin).
- [x] Tambah `testIssue40AdminPickupTickets.ts` (`test:issue40`) + perbarui `testIssue26Navigation.ts` (19 tab + agregasi badge grup Gudang). Verifikasi: `pnpm typecheck` (6/6 paket), `pnpm --filter @sahabat/admin-web build`, dan `pnpm --filter @sahabat/api test` lulus; `test:issue40` gagal koneksi DB karena `.env` PostgreSQL belum dikonfigurasi di worktree.
### Issue #39 — [Tahap 3.4a][Gudang Mobile] Scan QR Struk Ambil Kasir (`PKP-...`) & Konfirmasi Selesai Muat
- [x] Buat branch fitur `feat/issue-39-gudang-pickup-tickets` dari `dev`.
- [x] Backend & Shared (`packages/shared`, `apps/api`): tambah kolom opsional `receiver_name` & `photo_url` pada `warehouse_pickup_tickets`, kontrak `CompletePickupTicketRequest`, `ServiceOrderService.completePickupTicket` (lepas `soft_hold_stock` + potong `current_stock` gudang via `SALE_DEDUCT` + set `COMPLETED`), dan endpoint `POST /api/v1/pickup-tickets/:id/complete`.
- [x] Deep Link & API Client (`apps/gudang-mobile`): perluas `parseWarehouseDeepLink` & `resolveNotificationRoute` untuk `PKP-...` / `udsahabat://p/PKP-...` -> `/p/[code]`, serta tambah `getPickupTickets`, `getPickupTicketByCode`, dan `completePickupTicket` di `mobileApi`.
- [x] Antrean Tiket Ambil Kasir (`app/(tabs)/pickups.tsx`, `app/(tabs)/_layout.tsx`, `app/(tabs)/index.tsx`): tab & tombol Beranda `PENDING_PICKUP` terfilter otomatis berdasarkan `activeSiteId`, pencarian, filter status, dan 1-tap Scan QR.
- [x] Layar Detail & Eksekusi Muat (`app/p/[code].tsx`, `app/_layout.tsx`): daftar item gudang terkait, guard pindah lokasi jika beda gudang, input opsional nama pengambil & foto bukti muatan (`PodCameraModal` / galeri), serta tombol **Konfirmasi Selesai Muat**.
- [x] Verifikasi: `pnpm typecheck` (6/6 paket lulus) & `pnpm --filter @sahabat/gudang-mobile test` (lulus termasuk parser QR `PKP-...` & query builder). (Catatan: `test:issue33` DB integration di worktree gagal karena kredensial PostgreSQL `.env` belum dikonfigurasi).
### Issue #35 — [Tahap 3.3][Kasir App] Workspace Mode Kasir di `apps/kasir-mobile`
- [x] Workspace Mode Kasir (`/(workspace)/kasir`), cek stok lintas lokasi tanpa HPP, reservasi `TTP-...`, pratinjau struk `PKP-...`, dan auto-routing role `kasir` (`33cda29`, `429e682`).
### Issue #34 — [Tahap 3.2][Kasir App] Inisialisasi Proyek Mandiri `apps/kasir-mobile` & Mode Pelayanan
- [x] Setup proyek mandiri `apps/kasir-mobile` (`com.udsahabat.kasir`, landscape tablet) terpisah 100% dari `apps/gudang-mobile` (`a0072f8`, `1b899f1`).
- [x] Auth JWT (`expo-secure-store`), rotasi staf cepat dengan PIN Shift, Mode Pelayanan (`P-...`), dan Tab Transfer Masuk Toko Utama.
### Issue #33 — [Tahap 3.1][Backend] Modul Nota Pesanan Pelayanan (`P-...`), Soft-Hold Auto-Expire & Konfirmasi Kasir
- [x] Buat branch fitur `feat/issue-33-service-orders` dari `110921c`.
- [x] Tambah kontrak tipe & DTO `ServiceOrder` dan `WarehousePickupTicket` di `packages/shared/src/types/index.ts` lalu build `@sahabat/shared`.
- [x] Tambah skema DB idempoten di `apps/api/src/db/init.ts`: seed `store_settings` (`service_order_config` default 120 menit), tabel `service_orders`, `service_order_items`, dan `warehouse_pickup_tickets`.
- [x] Ekstrak helper transaksional `ReservationService.createReservationWithClient(client, input)` di `apps/api/src/services/reservationService.ts`.
- [x] Implementasi `ServiceOrderService`, `ServiceOrderScheduler` (1 menit + lazy sweep `FOR UPDATE SKIP LOCKED`), `ServiceOrderController`, dan rute `/service-orders` & `/pickup-tickets`.
- [x] Tulis dan jalankan pengujian E2E `apps/api/src/scripts/testIssue33ServiceOrders.ts` (`test:issue33`).
