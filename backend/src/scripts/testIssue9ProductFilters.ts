import assert from 'node:assert/strict';
import { initializeDatabase } from '../db/init.js';
import { pool } from '../config/db.js';
import { ProductService } from '../services/productService.js';

async function runTests() {
  console.log('🧪 Memulai pengujian filter produk Issue #9 (?hasBarcode & stockStatus=out per varian)...\n');
  await initializeDatabase();

  const tag = `ISS9-${Date.now()}`;
  const createdProductIds: string[] = [];

  try {
    // 1. Produk multi-varian curah (Varian A stok 0 tanpa barcode, Varian B stok 30 tanpa barcode)
    const bulkMixed = await ProductService.createProduct({
      name: `Besi Beton Uji ${tag}`,
      sku: `SKU-BULK-${tag}`,
      has_variants: true,
      variants: [
        {
          variant_name: '10mm Full (Habis)',
          sku: `SKU-BULK-10-${tag}`,
          initial_stock: 0,
          min_stock: 5,
          units: [{ unit_name: 'Batang', conversion_factor: 1, is_base_unit: true, sell_price: 68000 }],
        },
        {
          variant_name: '12mm Full (Tersedia)',
          sku: `SKU-BULK-12-${tag}`,
          initial_stock: 30,
          min_stock: 5,
          units: [{ unit_name: 'Batang', conversion_factor: 1, is_base_unit: true, sell_price: 92000 }],
        },
      ],
    });
    createdProductIds.push(bulkMixed.id);

    // 2. Produk ber-barcode lengkap dengan stok aman
    const barcodedProduct = await ProductService.createProduct({
      name: `Cat Tembok Uji ${tag}`,
      sku: `SKU-BC-${tag}`,
      barcode: `899${String(Date.now()).slice(-10)}`,
      has_variants: false,
      initial_stock: 20,
      min_stock: 5,
      base_unit_name: 'Pail',
      sell_price: 185000,
    });
    createdProductIds.push(barcodedProduct.id);

    // 3. Produk campuran barcode (1 varian punya barcode, 1 varian curah tanpa barcode)
    const hybridBarcodeProduct = await ProductService.createProduct({
      name: `Pipa PVC Uji ${tag}`,
      sku: `SKU-HYB-${tag}`,
      has_variants: true,
      variants: [
        {
          variant_name: '3 Inch (Ber-barcode)',
          sku: `SKU-HYB-3-${tag}`,
          barcode: `888${String(Date.now()).slice(-10)}`,
          initial_stock: 15,
          min_stock: 3,
          units: [{ unit_name: 'Batang', conversion_factor: 1, is_base_unit: true, sell_price: 55000 }],
        },
        {
          variant_name: '4 Inch (Curah)',
          sku: `SKU-HYB-4-${tag}`,
          initial_stock: 12,
          min_stock: 3,
          units: [{ unit_name: 'Batang', conversion_factor: 1, is_base_unit: true, sell_price: 75000 }],
        },
      ],
    });
    createdProductIds.push(hybridBarcodeProduct.id);

    console.log('1. Menguji filter stockStatus=out pada produk multi-varian (1 habis, 1 tersedia)...');
    const outList = await ProductService.getProducts({ stockStatus: 'out', search: tag, searchMode: 'keyword' });
    const outIds = outList.map((p: any) => p.id);
    assert.ok(
      outIds.includes(bulkMixed.id),
      'Produk multi-varian dengan minimal 1 varian stok 0 wajib muncul pada stockStatus=out!'
    );
    assert.ok(
      !outIds.includes(barcodedProduct.id),
      'Produk yang semua variannya berstok aman tidak boleh muncul pada stockStatus=out!'
    );
    console.log('   ✓ Filter stockStatus=out akurat mendeteksi varian habis meski total_stock > 0.');

    console.log('2. Menguji filter hasBarcode=false (Tab Curah / Tanpa Barcode)...');
    const noBarcodeList = await ProductService.getProducts({ hasBarcode: false, search: tag, searchMode: 'keyword' });
    const noBarcodeIds = noBarcodeList.map((p: any) => p.id);
    assert.ok(noBarcodeIds.includes(bulkMixed.id), 'Produk curah tanpa barcode wajib muncul di hasBarcode=false');
    assert.ok(
      noBarcodeIds.includes(hybridBarcodeProduct.id),
      'Produk dengan minimal 1 varian tanpa barcode wajib muncul di hasBarcode=false'
    );
    assert.ok(
      !noBarcodeIds.includes(barcodedProduct.id),
      'Produk yang induk/variannya sudah ber-barcode tidak boleh muncul di hasBarcode=false'
    );
    console.log('   ✓ Filter hasBarcode=false menampilkan material curah & varian non-barcode secara akurat.');

    console.log('3. Menguji filter hasBarcode=true...');
    const withBarcodeList = await ProductService.getProducts({ hasBarcode: true, search: tag, searchMode: 'keyword' });
    const withBarcodeIds = withBarcodeList.map((p: any) => p.id);
    assert.ok(withBarcodeIds.includes(barcodedProduct.id), 'Produk ber-barcode wajib muncul di hasBarcode=true');
    assert.ok(withBarcodeIds.includes(hybridBarcodeProduct.id), 'Produk dengan varian ber-barcode wajib muncul di hasBarcode=true');
    assert.ok(!withBarcodeIds.includes(bulkMixed.id), 'Produk murni curah tidak boleh muncul di hasBarcode=true');
    console.log('   ✓ Filter hasBarcode=true akurat.');

    console.log('4. Menguji kombinasi hasBarcode=false + stockStatus=out + mode=hybrid...');
    const combinedList = await ProductService.getProducts({
      hasBarcode: false,
      stockStatus: 'out',
      search: `Besi Beton ${tag}`,
      mode: 'hybrid',
    });
    assert.ok(
      combinedList.some((p: any) => p.id === bulkMixed.id),
      'Kombinasi hasBarcode=false + stockStatus=out + mode=hybrid harus menemukan produk curah yang habis'
    );
    console.log('   ✓ Kombinasi filter curah + stok habis + hybrid search berjalan lancar.');

    console.log('\n✅ Semua pengujian Issue #9 (Filter Curah & Varian Habis) LULUS 100%!');
  } finally {
    for (const id of createdProductIds) {
      await ProductService.deleteProduct(id).catch(() => {});
    }
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('\n❌ Pengujian Issue #9 GAGAL:', err);
  process.exit(1);
});
