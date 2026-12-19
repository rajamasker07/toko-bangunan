# Project Map — Toko Bangunan Monorepo (v1.3.2)

POS & inventory system for a building-materials store. pnpm workspaces + Turborepo, Node >= 22.

## Apps & packages
| Path | Package | Stack | Role |
|------|---------|-------|------|
| `apps/api/` | `@sahabat/api` | Express + TypeScript + PostgreSQL | REST API, all business logic |
| `apps/admin-web/` | `@sahabat/admin-web` | React 19 + Vite + Tailwind | Admin web UI (dark/light mode) |
| `apps/gudang-mobile/` | `@sahabat/gudang-mobile` | Expo SDK 58, expo-router, React Query | Warehouse app: barcode scan, receiving, opname, outbound, offline-first |
| `apps/kasir-mobile/` | `@sahabat/kasir-mobile` | Expo SDK 58, expo-router, React Query | Tablet landscape cashier/pelayanan app (`com.udsahabat.kasir`): multi-site stock check, service orders `P-...`, PIN switch, incoming transfers |
| `packages/shared/` | `@sahabat/shared` | Pure TS | Shared contracts: RBAC, decimal, format, unit conversion, WhatsApp, validation, DTOs |

Dependency direction: `api`, `admin-web`, `gudang-mobile`, `kasir-mobile` -> `shared`. Never import between apps.
`shared` is built on `postinstall`; rebuild it (`pnpm --filter @sahabat/shared build`) after editing.

## API layout (`apps/api/src`)
- `index.ts` — entry, Express setup.
- `routes/` -> `controllers/` (HTTP) -> `services/` (logic + SQL) . One file per domain.
- `validators/` — request validation. `middleware/` — `auth`, `rateLimit`, `requestLogger`, `upload`.
- `config/` — `db.ts`, `env.ts`, `rbac.ts`, `permissionCatalog.ts`.
- `db/init.ts` (schema), `db/seed.ts`. `scripts/` — tests & maintenance scripts.
- Domains: product, variant, unit, category, brand, stock, stockOpname, goodsReceipt, goodsIssue,
  reservation, supplier, supplierInvoice, priceHistory, warehouseLocation, inventoryAnalytics,
  import/export, media, notification (+ scheduler, Expo push), user/role/auth, log, appUpdate,
  embedding/reranker (search).

## Admin web (`apps/admin-web/src`)
`App.tsx`, `components/` (views + modals, flat), `services/` (API client), `context/`, `config/`, `utils/`.

## Mobile (`apps/gudang-mobile`)
- `app/` — expo-router screens: `(auth)`, `(tabs)`, `receiving/`, `opname/`, `outbound/`, `locations/`, `restock`, `sync-queue.tsx`.
- `src/offline/` — `localDb`, `syncEngine`, `catalogRepository`, `queryCachePersistence` (offline-first core).
- `src/components`, `src/utils`, `src/context`, `src/services`, `src/hooks`, `src/storage`.

## Key conventions
- All IDs: UUID v7.
- Product always has >= 1 variant (simple product gets one default variant).
- Multi-unit pricing with conversion factors (`shared/unitConversion.ts`).
- Money/qty: 2-digit decimal rounding (`shared/decimal.ts`). Stock changes are ACID with permanent mutation log.

## Commands
- `pnpm dev` / `dev:api` / `dev:web` / `dev:mobile`
- `pnpm typecheck`, `pnpm test`, `test:mobile`, `test:version`
- Release: `pnpm release:patch|minor|major` (`scripts/release.mjs`, syncs `version.json`).
- CI: `.github/workflows/release-mobile-apk.yml`.

## Token-heavy files (read by symbol via codegraph, never whole)
`pnpm-lock.yaml` (~10k lines, never read), `admin-web/components/BulkPriceUpdateModal.tsx` (3.2k),
`ProductFormModal.tsx` (2.8k), `StockReservationView.tsx` (2.4k), `api/services/importTemplateService.ts` (2k),
`ProductDetailView.tsx`, `priceHistoryService.ts`, `SupplierDetailView.tsx`, `stockOpnameService.ts`,
`ImportWizard.tsx`, `inventoryAnalyticsService.ts`, `productService.ts` (1.6–1.9k each).
Candidates for splitting.

## Suggested first reads
1. `packages/shared/src/index.ts` — domain contracts.
2. `apps/api/src/index.ts` + `routes/` — API surface.
3. `apps/api/src/db/init.ts` — schema.
4. `apps/gudang-mobile/src/offline/syncEngine.ts` — offline sync.

## Docs
`docs/` — import product guide, export/backup guide, mobile warehouse plan.
