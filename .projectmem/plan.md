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
### Issue #35 — [Tahap 3.3][Kasir App] Workspace Mode Kasir di `apps/kasir-mobile`
- [x] Buat branch fitur `feat/issue-35-kasir-workspace` dari `1b899f1` (`dev`).
- [x] Perluas kontrak tipe & `kasirApi` (`src/types/index.ts`, `src/services/apiClient.ts`) untuk `updateServiceOrder`, `confirmServiceOrder`, `getServiceOrderByCode`, serta daftar/detail/aksi `reservations` (`TTP-...`).
- [x] Implementasi auto-routing berbasis role (`src/utils/workspaceRoute.ts`, `app/index.tsx`, `app/_layout.tsx`, `app/(workspace)/_layout.tsx`) agar akun `kasir` otomatis masuk ke `/(workspace)/kasir` (+ sinkron saat ganti operator via PIN).
- [x] Ekstrak komponen bersama `CatalogStockBrowser.tsx` (bebas HPP/`buy_price`) & `OrderReceiptPreviewModal.tsx` (pratinjau struk `Ambil Sekarang` + pecah tiket `PKP-...` per Gudang & struk titipan `TTP-...`).
- [x] Bangun `app/(workspace)/kasir.tsx`: panel antrean real-time `WAITING_CASHIER` + countdown soft-hold, koreksi item/qty/satuan/lokasi ambil, buat nota baru langsung di Kasir, batalkan manual, konfirmasi `PICKUP_NOW`, dan konversi `RESERVATION` (`TTP-...`).
- [x] Bangun menu pendamping Kasir: `app/(workspace)/stock.tsx` (Cek Stok Gudang & Toko) dan `app/(workspace)/reservations.tsx` (Daftar & Serah-Terima Reservasi `TTP-...`), terintegrasi dengan `app/(workspace)/transfers.tsx` (Terima Transfer Stok Toko Utama).
- [x] Tambah dan jalankan pengujian `testKasirWorkspaceIssue35.ts` + `pnpm --filter @sahabat/kasir-mobile typecheck` & `test`.

## Next
- Issue #36 — [Tahap 3.4][Gudang Mobile & Web Admin] Scan QR Struk Ambil Kasir (`PKP-...`)
- Issue #37 — [Tahap 4.1][Kasir App] Cetak Mini Thermal Printer Bluetooth

## Someday / maybe

## Shipped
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
