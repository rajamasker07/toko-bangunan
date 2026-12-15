import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROLE_PERMISSIONS } from '@sahabat/shared/rbac';
import type { ServiceOrder, StorageSite } from '../types';
import {
  addDaysIsoDate,
  buildPickupReceiptBreakdown,
  isValidIsoDateInput,
  mapServiceOrderToDraftLines,
  toServiceOrderItemsPayload,
} from '../utils/kasirOrder';
import {
  isWorkspaceRouteAllowed,
  resolveDefaultWorkspaceRoute,
} from '../utils/workspaceRoute';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const KASIR_ROOT = path.resolve(__dirname, '../..');

function runTests(): void {
  console.log('🧪 Memulai pengujian Workspace Mode Kasir Issue #35...\n');

  // 1. Auto-routing berdasarkan role & permissions
  assert.equal(
    resolveDefaultWorkspaceRoute('kasir', ROLE_PERMISSIONS.kasir),
    '/(workspace)/kasir'
  );
  assert.equal(
    resolveDefaultWorkspaceRoute('owner', ROLE_PERMISSIONS.owner),
    '/(workspace)/kasir'
  );
  assert.equal(
    resolveDefaultWorkspaceRoute('admin', ROLE_PERMISSIONS.admin),
    '/(workspace)/kasir'
  );
  assert.equal(
    resolveDefaultWorkspaceRoute('pelayanan', ROLE_PERMISSIONS.pelayanan),
    '/(workspace)/pelayanan'
  );
  // Fallback nama role 'kasir' meski array permissions kosong
  assert.equal(resolveDefaultWorkspaceRoute('kasir', []), '/(workspace)/kasir');

  assert.equal(
    isWorkspaceRouteAllowed('/(workspace)/kasir', 'kasir', ROLE_PERMISSIONS.kasir),
    true
  );
  assert.equal(
    isWorkspaceRouteAllowed('/(workspace)/reservations', 'kasir', ROLE_PERMISSIONS.kasir),
    true
  );
  assert.equal(
    isWorkspaceRouteAllowed('/(workspace)/kasir', 'pelayanan', ROLE_PERMISSIONS.pelayanan),
    false
  );
  assert.equal(
    isWorkspaceRouteAllowed(
      '/(workspace)/reservations',
      'pelayanan',
      ROLE_PERMISSIONS.pelayanan
    ),
    false
  );
  assert.equal(
    isWorkspaceRouteAllowed('/(workspace)/stock', 'pelayanan', ROLE_PERMISSIONS.pelayanan),
    true
  );
  console.log('✓ Auto-routing role kasir vs pelayanan & route guard valid.');

  // 2. Mapping nota P-... ke draft editor Kasir & payload revisi/konfirmasi
  const sites: StorageSite[] = [
    {
      id: 'site-tko',
      code: 'TKO-1',
      name: 'Toko Utama',
      site_type: 'MAIN_STORE',
      is_default: true,
      is_active: true,
      address: null,
      notes: null,
      created_at: '',
      updated_at: '',
    },
    {
      id: 'site-gdg1',
      code: 'GDG-1',
      name: 'Gudang 1',
      site_type: 'WAREHOUSE',
      is_default: false,
      is_active: true,
      address: null,
      notes: null,
      created_at: '',
      updated_at: '',
    },
  ];

  const sampleOrder: ServiceOrder = {
    id: 'ord-1',
    queue_code: 'P-021',
    queue_date: '2026-12-16',
    customer_name: 'Pak Budi',
    customer_phone: '08123456789',
    status: 'CONFIRMED',
    fulfillment_mode: 'PICKUP_NOW',
    expires_at: '2026-12-16T12:00:00Z',
    notes: 'Ambil sekarang',
    created_by: 'u-pel',
    created_by_name: 'Sari Pelayanan',
    confirmed_by: 'u-kasir',
    confirmed_by_name: 'Andi Kasir',
    confirmed_at: '2026-12-16T10:05:00Z',
    cancelled_by: null,
    cancelled_at: null,
    expired_at: null,
    created_at: '2026-12-16T10:00:00Z',
    updated_at: '2026-12-16T10:05:00Z',
    items: [
      {
        id: 'oi-1',
        order_id: 'ord-1',
        variant_id: 'var-kuas',
        product_id: 'prod-kuas',
        product_name: 'Kuas Cat 3 Inch',
        variant_name: 'Standar',
        sku: 'KUAS-3',
        base_unit: 'Pcs',
        fulfillment_site_id: 'site-tko',
        fulfillment_site_code: 'TKO-1',
        fulfillment_site_name: 'Toko Utama',
        fulfillment_site_type: 'MAIN_STORE',
        unit_name: 'Pcs',
        conversion_factor: 1,
        qty_unit: 4,
        qty_base: 4,
        sell_price: 15000,
      },
      {
        id: 'oi-2',
        order_id: 'ord-1',
        variant_id: 'var-semen',
        product_id: 'prod-semen',
        product_name: 'Semen Tiga Roda',
        variant_name: '40 Kg',
        sku: 'SMN-40',
        base_unit: 'Sak',
        fulfillment_site_id: 'site-gdg1',
        fulfillment_site_code: 'GDG-1',
        fulfillment_site_name: 'Gudang 1',
        fulfillment_site_type: 'WAREHOUSE',
        unit_name: 'Sak',
        conversion_factor: 1,
        qty_unit: 10,
        qty_base: 10,
        sell_price: 62000,
      },
    ],
    pickup_tickets: [
      {
        id: 'pkp-1',
        ticket_code: 'PKP-20261216-0001',
        order_id: 'ord-1',
        queue_code: 'P-021',
        site_id: 'site-gdg1',
        site_code: 'GDG-1',
        site_name: 'Gudang 1',
        status: 'PENDING_PICKUP',
        items: [
          {
            order_item_id: 'oi-2',
            variant_id: 'var-semen',
            product_name: 'Semen Tiga Roda',
            variant_name: '40 Kg',
            unit_name: 'Sak',
            conversion_factor: 1,
            qty_unit: 10,
            qty_base: 10,
          },
        ],
        created_at: '2026-12-16T10:05:00Z',
        updated_at: '2026-12-16T10:05:00Z',
      },
    ],
  };

  const draft = mapServiceOrderToDraftLines(sampleOrder);
  assert.equal(draft.length, 2);
  assert.equal(draft[0].qtyUnit, 4);
  assert.equal(draft[1].fulfillmentSiteId, 'site-gdg1');

  draft[0].qtyUnit = 5;
  const payload = toServiceOrderItemsPayload(draft);
  assert.equal(payload[0].qty_unit, 5);
  assert.equal(payload[1].variant_id, 'var-semen');
  console.log('✓ Mapper draft editor nota P-... & payload konfirmasi valid.');

  // 3. Pemecahan struk Toko Utama vs Tiket PKP-... Gudang
  const breakdown = buildPickupReceiptBreakdown(sampleOrder, sites);
  assert.equal(breakdown.mainStoreItems.length, 1);
  assert.equal(breakdown.mainStoreItems[0].product_name, 'Kuas Cat 3 Inch');
  assert.equal(breakdown.warehouseTickets.length, 1);
  assert.equal(breakdown.warehouseTickets[0].ticket_code, 'PKP-20261216-0001');
  assert.equal(breakdown.totalEstimatedSell, 4 * 15000 + 10 * 62000);
  console.log('✓ Pemecahan pratinjau struk Toko Utama vs Tiket PKP-... Gudang akurat.');

  // 4. Utilitas tanggal deadline reservasi
  assert.equal(addDaysIsoDate(7, new Date('2026-12-16T00:00:00Z')), '2026-12-23');
  assert.equal(isValidIsoDateInput('2026-12-23'), true);
  assert.equal(isValidIsoDateInput('23-12-2026'), false);
  console.log('✓ Utilitas tanggal batas ambil reservasi TTP-... valid.');

  // 5. Guard UI baru Issue #35 bebas HPP (buy_price)
  const newUiFiles = [
    'app/(workspace)/kasir.tsx',
    'app/(workspace)/stock.tsx',
    'app/(workspace)/reservations.tsx',
    'src/components/CatalogStockBrowser.tsx',
    'src/components/OrderReceiptPreviewModal.tsx',
  ];
  for (const rel of newUiFiles) {
    const content = fs.readFileSync(path.join(KASIR_ROOT, rel), 'utf8');
    assert.equal(content.includes('buy_price'), false, `Ditemukan buy_price di ${rel}`);
  }
  console.log('✓ Guard bebas HPP pada seluruh file baru Issue #35 valid.');

  console.log('\n✅ Semua pengujian Workspace Mode Kasir Issue #35 LULUS!');
}

runTests();
