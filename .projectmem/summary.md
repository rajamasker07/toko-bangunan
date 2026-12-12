# projectmem - optimize_ai_token_usage

_Last updated: 2026-12-12_

## Project purpose
Sistem POS & Inventaris Toko Bahan Bangunan (Monorepo)

## Recent issues
- [DONE] #legacy_f7f3 Legacy issue: Merge feat/issue-22-goods-issue-outbound into dev (#22) (fixed)
- [DONE] #legacy_f15f Legacy issue: Merge feat/issue-24-web-goods-receipts-opname into dev (fixed)
- [DONE] #legacy_d061 Legacy issue: Merge feat/issue-25-sahabat-admin-branding into dev (fixed)
- [DONE] #legacy_c01d Legacy issue: Merge feat/issue-27-workspace-monorepo into dev (#27) (fixed)
- [DONE] #legacy_a290 Legacy issue: Merge feat/issue-26-sidebar-submenus-quick-switcher into dev (fixed)
- [DONE] #legacy_8982 Legacy issue: fix(ci): replace deprecated setup-android and migrate actions to Node 24 (fixed)
- [DONE] #legacy_836e Legacy issue: Merge feat/issue-23-stock-velocity-and-alerts into dev (fixed)
- [DONE] #legacy_6297 Legacy issue: Merge branch 'dev' into main (Monorepo Issue #27) (fixed)
- [DONE] #legacy_5034 Legacy issue: feat(outbound): implement Goods Issue multi-item, quick outbound & offline FIFO queue (#22) (fixed)
- [DONE] #legacy_15f0 Legacy issue: fix(ci): handle keystore decoding and gradle config in pure Node step (fixed)

## Decisions
- No decisions logged yet.

## Notes
- feat(analytics): add empty/critical stock center, supplier restock & stock velocity (#23)
- feat(web): add Goods Receipts monitoring & Stock Opname approval (#24)
- feat(branding): rebrand web UI to Sahabat Admin & sync dynamic version badge (#25)
- feat(ui): add collapsible sidebar submenus, badge aggregation & Ctrl+K switcher (#26)
- chore(release): v1.3.0
- Merge dev (v1.3.0) into main
- feat(monorepo): migrate to pnpm + turborepo workspace with @sahabat/shared (#27)
- feat(mobile): add GitHub Releases in-app APK updater
- chore(release): v1.3.1
- chore(release): v1.3.2

## Key files
- `backend/package.json`
- `frontend/src/components/Sidebar.tsx`
- `frontend/src/App.tsx`
- `frontend/src/services/api.ts`
- `package.json`
- `frontend/src/types/index.ts`
- `frontend/src/utils/rbac.ts`
- `frontend/src/utils/whatsapp.ts`
- `CHANGELOG.md`
- `version.json`
- `apps/admin-web/package.json`
- `apps/api/package.json`
- `apps/gudang-mobile/package.json`
- `packages/shared/package.json`
- `.github/workflows/release-mobile-apk.yml`
- `mobile/src/types/index.ts`
- `backend/src/routes/api.ts`
- `backend/src/db/init.ts`
- `mobile/app/v/[id].tsx`
- `mobile/app/_layout.tsx`

## Open questions
- None logged yet.
