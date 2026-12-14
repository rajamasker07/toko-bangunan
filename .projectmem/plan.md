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
_No active plan yet._

## Next
- Issue #34 — [Tahap 3.2][Kasir App] Inisialisasi Proyek Mandiri `apps/kasir-mobile`
- Issue #35 — [Tahap 3.3][Kasir App] Workspace Mode Kasir (`P-...`, `PKP-...`, `TTP-...`)
- Issue #36 — [Tahap 3.4][Gudang Mobile & Web Admin] Scan QR Struk Ambil Kasir (`PKP-...`)
- Issue #37 — [Tahap 4.1][Kasir App] Cetak Mini Thermal Printer Bluetooth

## Someday / maybe

## Shipped
### Issue #33 — [Tahap 3.1][Backend] Modul Nota Pesanan Pelayanan (`P-...`), Soft-Hold Auto-Expire & Konfirmasi Kasir
- [x] Buat branch fitur `feat/issue-33-service-orders` dari `110921c`.
- [x] Tambah kontrak tipe & DTO `ServiceOrder` dan `WarehousePickupTicket` di `packages/shared/src/types/index.ts` lalu build `@sahabat/shared`.
- [x] Tambah skema DB idempoten di `apps/api/src/db/init.ts`: seed `store_settings` (`service_order_config` default 120 menit), tabel `service_orders`, `service_order_items`, dan `warehouse_pickup_tickets`.
- [x] Ekstrak helper transaksional `ReservationService.createReservationWithClient(client, input)` di `apps/api/src/services/reservationService.ts`.
- [x] Implementasi `ServiceOrderService`, `ServiceOrderScheduler` (1 menit + lazy sweep `FOR UPDATE SKIP LOCKED`), `ServiceOrderController`, dan rute `/service-orders` & `/pickup-tickets`.
- [x] Tulis dan jalankan pengujian E2E `apps/api/src/scripts/testIssue33ServiceOrders.ts` (`test:issue33`).
