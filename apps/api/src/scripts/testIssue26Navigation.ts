import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../../../..');

const EXPECTED_ALL_TABS = [
  'dashboard',
  'products',
  'inventory-analytics',
  'price-analytics',
  'goods-receipts',
  'goods-issues',
  'stock-transfers',
  'pickup-tickets',
  'reservations',
  'reservation-coupons',
  'stock-opnames',
  'adjust',
  'categories',
  'brands',
  'suppliers',
  'storage-sites',
  'import',
  'export',
  'users',
  'docs',
] as const;

async function runTests() {
  console.log('🧪 Memulai pengujian Issue #26 (Navigasi Sidebar Bertingkat, RBAC & Agregasi Badge)...\n');

  const navMod = await import(
    pathToFileURL(path.join(ROOT_DIR, 'apps/admin-web/src/config/navigation.ts')).href
  );
  const rbacMod = await import(
    pathToFileURL(path.join(ROOT_DIR, 'apps/admin-web/src/utils/rbac.ts')).href
  );

  const {
    buildAuthorizedNavTree,
    findNavGroupIdForTab,
    flattenAuthorizedNavLeaves,
    getActiveBreadcrumb,
    getAllRegisteredNavTabs,
  } = navMod;
  const { canAccessTab, hasPermission } = rbacMod;

  // 1. Kelengkapan & keunikan seluruh 20 AppTab
  const registered: string[] = getAllRegisteredNavTabs();
  const uniqueSet = new Set(registered);
  assert.equal(registered.length, uniqueSet.size, 'Tidak boleh ada AppTab duplikat di pohon navigasi');
  assert.equal(
    registered.length,
    EXPECTED_ALL_TABS.length,
    `Jumlah AppTab terdaftar (${registered.length}) harus sama dengan ${EXPECTED_ALL_TABS.length}`
  );
  for (const tab of EXPECTED_ALL_TABS) {
    assert(uniqueSet.has(tab), `AppTab "${tab}" wajib terdaftar di config/navigation.ts`);
  }
  console.log('✅ Test 1 lulus: Seluruh 20 AppTab terpetakan unik tanpa tab yatim/duplikat.');

  // 2. Agregasi Badge Numerik pada Menu Induk (Owner)
  const ownerTree: any[] = buildAuthorizedNavTree({
    canAccess: (tab: any) => canAccessTab(undefined, 'owner', tab),
    can: (perm: any) => hasPermission(undefined, 'owner', perm),
    counts: {
      lowStockCount: 7,
      criticalMarginCount: 3,
      activeReceiptCount: 2,
      alertCount: 4,
      pendingOpnameApprovalCount: 1,
      inTransitTransferCount: 2,
      pendingPickupTicketCount: 3,
      pendingReservationCouponCount: 2,
    },
  });

  const produkGroup = ownerTree.find((n) => n.type === 'group' && n.id === 'produk-analisa');
  assert(produkGroup, 'Grup Produk & Analisa harus ada untuk owner');
  assert.equal(produkGroup.numericBadgeTotal, 10, 'Agregasi badge Produk & Analisa = 7 + 3 = 10');
  assert.equal(produkGroup.badgeSeverity, 'rose', 'Prioritas warna tertinggi harus rose (margin kritis)');

  const gudangGroup = ownerTree.find((n) => n.type === 'group' && n.id === 'gudang');
  assert(gudangGroup, 'Grup Gudang harus ada untuk owner');
  assert.equal(gudangGroup.numericBadgeTotal, 14, 'Agregasi badge Gudang = 2 + 2 + 3 + 4 + 2 + 1 = 14');
  assert.equal(gudangGroup.badgeSeverity, 'rose');

  const pengaturanGroup = ownerTree.find((n) => n.type === 'group' && n.id === 'pengaturan');
  assert(pengaturanGroup, 'Grup Pengaturan harus ada untuk owner');
  assert.equal(
    pengaturanGroup.numericBadgeTotal,
    0,
    'Badge teks non-numerik "Info" pada Panduan tidak boleh ikut dihitung sebagai angka peringatan'
  );
  console.log('✅ Test 2 lulus: Agregasi badge numerik grup induk & prioritas warna akurat.');

  // 3. Penyaringan RBAC untuk peran Kasir
  const kasirTree: any[] = buildAuthorizedNavTree({
    canAccess: (tab: any) => canAccessTab(undefined, 'kasir', tab),
    can: (perm: any) => hasPermission(undefined, 'kasir', perm),
    counts: { lowStockCount: 5 },
  });
  const kasirGroupIds = kasirTree.filter((n) => n.type === 'group').map((n) => n.id);
  assert(!kasirGroupIds.includes('data-master'), 'Kasir tidak boleh melihat grup Data Master');
  assert(!kasirGroupIds.includes('kelola-data'), 'Kasir tidak boleh melihat grup Kelola Data');
  const kasirLeaves = flattenAuthorizedNavLeaves(kasirTree).map((l: any) => l.id);
  assert(!kasirLeaves.includes('users'), 'Kasir tidak boleh melihat Pengguna & Akses');
  assert(kasirLeaves.includes('docs'), 'Kasir tetap bisa mengakses Panduan');
  console.log('✅ Test 3 lulus: Penyaringan RBAC otomatis menyembunyikan grup/sub-menu tanpa izin.');

  // 4. Auto-expand group lookup & Breadcrumb
  assert.equal(findNavGroupIdForTab('stock-opnames'), 'gudang');
  assert.equal(findNavGroupIdForTab('dashboard'), null);
  const crumb = getActiveBreadcrumb('stock-opnames');
  assert.equal(crumb.groupLabel, 'Gudang');
  assert.equal(crumb.itemLabel, 'Stok Opname');
  console.log('✅ Test 4 lulus: Lookup grup auto-expand & Breadcrumb kontekstual akurat.');

  console.log('\n🎉 Semua pengujian Issue #26 LULUS 100%!');
}

runTests().catch((err) => {
  console.error('❌ Test Issue #26 GAGAL:', err);
  process.exit(1);
});
