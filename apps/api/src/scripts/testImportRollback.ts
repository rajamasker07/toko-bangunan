import assert from 'node:assert/strict';
import { canRoleRollbackBatch } from '../services/importRollbackService.js';
import { ImportChangeCollector, sanitizeSnapshotRow } from '../services/import/shared.js';

function testSanitizeSnapshotRow() {
  const row = {
    id: '01950000-0000-7000-8000-000000000001',
    name: 'Semen Gresik 50kg',
    embedding: [0.1, 0.2, 0.3],
    embedding_text: 'passage: semen',
    embedding_updated_at: new Date('2026-12-23T10:00:00.000Z'),
    updated_at: new Date('2026-12-23T09:59:00.000Z'),
    deleted: undefined,
  };
  const sanitized = sanitizeSnapshotRow(row);
  assert.ok(sanitized);
  assert.equal(sanitized.name, 'Semen Gresik 50kg');
  assert.equal(sanitized.updated_at, '2026-12-23T09:59:00.000Z');
  assert.equal('embedding' in sanitized, false);
  assert.equal('embedding_text' in sanitized, false);
  assert.equal('embedding_updated_at' in sanitized, false);
  assert.equal('deleted' in sanitized, false);
  assert.equal(sanitizeSnapshotRow(null), null);
}

function testChangeCollectorDeduplication() {
  const collector = new ImportChangeCollector();
  assert.equal(collector.hasChanges(), false);

  // Create followed by update on the same product keeps action='create' and latest after_data
  collector.record({
    table: 'products',
    id: 'prod-1',
    action: 'create',
    identifier: 'SKU-1',
    label: 'Cat Tembok',
    after: { id: 'prod-1', name: 'Cat Tembok', variant_options: [] },
  });
  collector.record({
    table: 'products',
    id: 'prod-1',
    action: 'update',
    identifier: 'SKU-1',
    label: 'Cat Tembok',
    before: { id: 'prod-1', name: 'Wrong Before' },
    after: { id: 'prod-1', name: 'Cat Tembok', variant_options: ['Warna'] },
  });

  // Update followed by another update preserves original before_data and updates after_data
  collector.record({
    table: 'variant_units',
    id: 'vu-1',
    action: 'update',
    identifier: 'SKU-1 / Pcs',
    label: 'Cat Tembok (Pcs)',
    before: { id: 'vu-1', is_base_unit: true, sell_price: 50000 },
    after: { id: 'vu-1', is_base_unit: false, sell_price: 50000 },
  });
  collector.record({
    table: 'variant_units',
    id: 'vu-1',
    action: 'update',
    identifier: 'SKU-1 / Pcs',
    label: 'Cat Tembok (Pcs)',
    before: { id: 'vu-1', is_base_unit: false, sell_price: 50000 },
    after: { id: 'vu-1', is_base_unit: false, sell_price: 55000 },
  });

  const records = collector.getRecords();
  assert.equal(records.length, 2);
  assert.equal(records[0].seq, 1);
  assert.equal(records[0].action, 'create');
  assert.equal(records[0].before_data, null);
  assert.deepEqual(records[0].after_data?.variant_options, ['Warna']);

  assert.equal(records[1].seq, 2);
  assert.equal(records[1].action, 'update');
  assert.equal(records[1].before_data?.is_base_unit, true);
  assert.equal(records[1].before_data?.sell_price, 50000);
  assert.equal(records[1].after_data?.sell_price, 55000);
}

function testRollbackPermissions() {
  assert.equal(
    canRoleRollbackBatch('owner', 'products', 'upsert', { updated_count: 2 }).allowed,
    true
  );
  assert.equal(
    canRoleRollbackBatch('admin', 'suppliers', 'skip', { created_count: 1 }).allowed,
    true
  );
  assert.equal(
    canRoleRollbackBatch('kasir', 'brands', 'skip', { created_count: 1 }).allowed,
    false
  );
  assert.equal(
    canRoleRollbackBatch('gudang', 'products', 'skip', { created_count: 1 }).allowed,
    false
  );
}

testSanitizeSnapshotRow();
testChangeCollectorDeduplication();
testRollbackPermissions();
console.log('✅ testImportRollback passed');
