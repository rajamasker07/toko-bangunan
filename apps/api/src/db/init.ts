import type { PoolClient } from 'pg';
import { pool } from '../config/db.js';
import { env } from '../config/env.js';
import { generateUUIDv7 } from '../utils/uuid.js';
import { brandKey, normalizeBrandName } from '../utils/brand.js';
import { generateRandomPassword, hashPassword } from '../utils/password.js';
import { ALL_PERMISSIONS } from '../types/auth.js';
import { DEFAULT_ROLE_PERMISSIONS, syncRolesCacheFromDb } from '../config/rbac.js';
import {
  DEFAULT_FEATURE_FLAGS,
  FEATURE_FLAG_KEYS,
} from '@sahabat/shared/feature-flags';

async function columnExists(client: PoolClient, table: string, column: string): Promise<boolean> {
  const res = await client.query(
    `SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`,
    [table, column]
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * Buat akun Owner awal secara aman jika tabel `users` masih kosong.
 * - Jika `BOOTSTRAP_OWNER_PASSWORD` tersedia di env, pakai password tersebut.
 * - Jika kosong, buat password acak 1x pakai via CSPRNG dan wajibkan ganti password saat login.
 */
export async function ensureBootstrapOwner(
  client: PoolClient
): Promise<{ id: string; full_name: string } | null> {
  const countRes = await client.query('SELECT COUNT(*)::int AS count FROM users');
  if (countRes.rows[0].count > 0) {
    const existingOwner = await client.query(
      `SELECT id, full_name
       FROM users
       WHERE role = 'owner' AND is_active = TRUE
       ORDER BY created_at ASC
       LIMIT 1`
    );
    return (existingOwner.rows[0] as { id: string; full_name: string } | undefined) || null;
  }

  const username = env.bootstrapOwner.username || 'owner';
  const fullName = env.bootstrapOwner.fullName || 'Pemilik Toko';
  const email = env.bootstrapOwner.email || null;
  const isGenerated = !env.bootstrapOwner.password;
  const rawPassword = env.bootstrapOwner.password || generateRandomPassword(12);
  const mustChangePassword = isGenerated ? true : env.bootstrapOwner.forcePasswordChange;
  const passwordHash = await hashPassword(rawPassword);
  const ownerId = generateUUIDv7();

  await client.query(
    `INSERT INTO users (
       id, username, email, full_name, password_hash, role, is_active, must_change_password
     ) VALUES ($1, $2, $3, $4, $5, 'owner', TRUE, $6)
     ON CONFLICT (username) DO NOTHING`,
    [ownerId, username, email, fullName, passwordHash, mustChangePassword]
  );

  if (isGenerated) {
    console.log('🔐 ========================================================');
    console.log(`🔐 Akun Owner awal dibuat: username="${username}"`);
    console.log(`🔐 Password sementara 1x pakai: ${rawPassword}`);
    console.log('🔐 Segera login dan ganti password Anda!');
    console.log('🔐 ========================================================');
  } else {
    console.log(
      `🔐 Akun Owner awal siap: username="${username}" (must_change_password=${mustChangePassword})`
    );
  }

  return { id: ownerId, full_name: fullName };
}

/**
 * Migrasi database versi lama yang menyimpan merek sebagai teks bebas di `products.brand`.
 * - Menambah kolom `products.brand_id` (PostgreSQL 9.5 belum mendukung ADD COLUMN IF NOT EXISTS)
 * - Memindahkan merek unik ke tabel `brands` (dedup via name_key)
 * - Menghubungkan produk ke brand, lalu menghapus kolom teks lama
 * Berjalan di dalam transaksi yang sama dengan inisialisasi skema.
 */
async function migrateLegacyBrandColumn(client: PoolClient) {
  if (!(await columnExists(client, 'products', 'brand_id'))) {
    await client.query('ALTER TABLE products ADD COLUMN brand_id UUID REFERENCES brands(id) ON DELETE SET NULL');
  }

  if (!(await columnExists(client, 'products', 'brand'))) return;

  console.log('🔁 Migrasi kolom products.brand -> tabel brands...');
  const legacy = await client.query(
    `SELECT id, brand FROM products WHERE brand IS NOT NULL AND TRIM(brand) <> ''`
  );

  for (const row of legacy.rows as Array<{ id: string; brand: string }>) {
    const name = normalizeBrandName(row.brand);
    const key = brandKey(name);
    await client.query(
      `INSERT INTO brands (id, name, name_key) VALUES ($1, $2, $3)
       ON CONFLICT (name_key) DO NOTHING`,
      [generateUUIDv7(), name, key]
    );
    await client.query(
      `UPDATE products SET brand_id = (SELECT id FROM brands WHERE name_key = $1) WHERE id = $2`,
      [key, row.id]
    );
  }

  await client.query('ALTER TABLE products DROP COLUMN brand');
  console.log(`✅ Migrasi merek selesai (${legacy.rowCount} produk diperbarui).`);
}

export async function initializeDatabase() {
  const client = await pool.connect();
  try {
    console.log('🔄 Initializing Toko Bangunan database schema...');

    await client.query('BEGIN');

    // 0. Dynamic Roles Table (RBAC)
    await client.query(`
      CREATE TABLE IF NOT EXISTS roles (
        id UUID PRIMARY KEY,
        code VARCHAR(50) UNIQUE NOT NULL,
        name VARCHAR(100) NOT NULL,
        short_name VARCHAR(50) NOT NULL,
        description TEXT,
        badge_color VARCHAR(30) DEFAULT 'slate' NOT NULL,
        hierarchy_level INT DEFAULT 10 NOT NULL,
        is_system BOOLEAN DEFAULT FALSE NOT NULL,
        permissions JSONB DEFAULT '[]'::jsonb NOT NULL,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_roles_code_lower ON roles (LOWER(code));
      CREATE INDEX IF NOT EXISTS idx_roles_hierarchy ON roles(hierarchy_level DESC);
    `);

    // 0a. Users & Sessions Tables (Authentication & RBAC)
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY,
        username VARCHAR(50) NOT NULL UNIQUE,
        email VARCHAR(150),
        full_name VARCHAR(100) NOT NULL,
        password_hash TEXT NOT NULL,
        role VARCHAR(50) NOT NULL DEFAULT 'kasir',
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
        token_version INTEGER NOT NULL DEFAULT 1,
        last_login_at TIMESTAMPTZ,
        created_by UUID REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_users_username_lower ON users (LOWER(username));
      CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email_lower ON users (LOWER(email)) WHERE email IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
      CREATE INDEX IF NOT EXISTS idx_users_active ON users(is_active);
    `);

    // 0b. Hapus constraint lama users_role_check / CHECK (role IN (...)) secara aman
    const legacyRoleConstraints = await client.query(`
      SELECT con.conname
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
      WHERE rel.relname = 'users'
        AND con.contype = 'c'
        AND pg_get_constraintdef(con.oid) ILIKE '%role%'
    `);
    for (const row of legacyRoleConstraints.rows as Array<{ conname: string }>) {
      await client.query(`ALTER TABLE users DROP CONSTRAINT IF EXISTS "${row.conname}"`);
    }

    try {
      await client.query(`ALTER TABLE users ALTER COLUMN role TYPE VARCHAR(50)`);
    } catch {
      // Abaikan jika tipe sudah sesuai
    }

    // 0c. Seed 4 role sistem bawaan ('owner', 'admin', 'gudang', 'kasir') hanya jika belum ada.
    //     Menggunakan ON CONFLICT (code) DO NOTHING agar kustomisasi izin/metadata oleh admin
    //     tidak ter-reset saat server restart (Issue #3).
    const defaultRolesSeed = [
      {
        code: 'owner',
        name: 'Owner (Pemilik Toko)',
        short_name: 'Owner',
        description:
          'Akses penuh ke seluruh stok, harga modal, master data, dan manajemen semua akun serta peran.',
        badge_color: 'purple',
        hierarchy_level: 100,
        is_system: true,
        permissions: DEFAULT_ROLE_PERMISSIONS.owner,
      },
      {
        code: 'admin',
        name: 'Admin / Kepala Toko',
        short_name: 'Admin',
        description:
          'Mengelola inventaris, harga, master data, reservasi, peran bawahan, serta akun Staf Gudang & Kasir.',
        badge_color: 'blue',
        hierarchy_level: 80,
        is_system: true,
        permissions: DEFAULT_ROLE_PERMISSIONS.admin,
      },
      {
        code: 'gudang',
        name: 'Staf Gudang',
        short_name: 'Gudang',
        description:
          'Menyesuaikan stok, membuat/ubah produk & varian, penyerahan titipan barang, melihat supplier.',
        badge_color: 'amber',
        hierarchy_level: 50,
        is_system: true,
        permissions: DEFAULT_ROLE_PERMISSIONS.gudang,
      },
      {
        code: 'kasir',
        name: 'Kasir / Penjualan',
        short_name: 'Kasir',
        description:
          'Melihat dashboard, katalog produk, riwayat stok, serta membuat & memproses reservasi/titipan barang.',
        badge_color: 'emerald',
        hierarchy_level: 30,
        is_system: true,
        permissions: DEFAULT_ROLE_PERMISSIONS.kasir,
      },
      {
        code: 'pelayanan',
        name: 'Pelayanan / Pramuniaga',
        short_name: 'Pelayanan',
        description:
          'Mencatat nota pesanan pelanggan, memeriksa ketersediaan stok per lokasi, dan menyiapkan barang kecil tanpa akses HPP/kas.',
        badge_color: 'cyan',
        hierarchy_level: 25,
        is_system: true,
        permissions: DEFAULT_ROLE_PERMISSIONS.pelayanan,
      },
    ];

    for (const roleDef of defaultRolesSeed) {
      await client.query(
        `
        INSERT INTO roles (
          id, code, name, short_name, description, badge_color,
          hierarchy_level, is_system, permissions, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
        )
        ON CONFLICT (code) DO NOTHING
      `,
        [
          generateUUIDv7(),
          roleDef.code,
          roleDef.name,
          roleDef.short_name,
          roleDef.description,
          roleDef.badge_color,
          roleDef.hierarchy_level,
          roleDef.is_system,
          JSON.stringify(roleDef.permissions),
        ]
      );
    }

    // Pastikan role 'owner' selalu memiliki daftar ALL_PERMISSIONS terbaru di DB
    // (karena permissions & hierarchy_level owner terkunci di RoleService),
    // tanpa menimpa metadata tampilan (name/short_name/description/badge_color) ataupun role lain.
    await client.query(
      `
      UPDATE roles
      SET permissions = $1::jsonb,
          is_system = TRUE,
          hierarchy_level = 100
      WHERE LOWER(code) = 'owner'
        AND (
          permissions IS DISTINCT FROM $1::jsonb
          OR is_system IS DISTINCT FROM TRUE
          OR hierarchy_level IS DISTINCT FROM 100
        )
      `,
      [JSON.stringify(ALL_PERMISSIONS)]
    );

    await client.query(`
      CREATE TABLE IF NOT EXISTS user_sessions (
        id UUID PRIMARY KEY,
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        refresh_token_hash VARCHAR(64) NOT NULL,
        previous_refresh_token_hash VARCHAR(64),
        rotated_at TIMESTAMPTZ,
        user_agent VARCHAR(255),
        ip_address VARCHAR(64),
        expires_at TIMESTAMPTZ NOT NULL,
        revoked_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);
      CREATE INDEX IF NOT EXISTS idx_user_sessions_expires ON user_sessions(expires_at);
    `);

    // Migrasi kolom rotation grace window pada user_sessions (kompatibel PostgreSQL 9.5)
    if (!(await columnExists(client, 'user_sessions', 'previous_refresh_token_hash'))) {
      await client.query(
        'ALTER TABLE user_sessions ADD COLUMN previous_refresh_token_hash VARCHAR(64);'
      );
    }
    if (!(await columnExists(client, 'user_sessions', 'rotated_at'))) {
      await client.query('ALTER TABLE user_sessions ADD COLUMN rotated_at TIMESTAMPTZ;');
    }

    // 1. Categories Table (Supports multi-level subcategories)
    await client.query(`
      CREATE TABLE IF NOT EXISTS categories (
        id UUID PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        parent_id UUID REFERENCES categories(id) ON DELETE SET NULL,
        description TEXT,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_categories_parent ON categories(parent_id);
    `);

    // 2. Brands Table (Master merek - mencegah input merek berulang)
    //    `name_key` = kunci pembanding ternormalisasi (lihat utils/brand.ts) dengan UNIQUE constraint,
    //    sehingga "Tiga Roda", "tiga-roda", "TIGA RODA" tidak bisa tersimpan dua kali.
    await client.query(`
      CREATE TABLE IF NOT EXISTS brands (
        id UUID PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        name_key VARCHAR(100) NOT NULL,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_brands_name_key ON brands(name_key);
    `);

    // 2b. Suppliers Table (Master Supplier / Pemasok Bahan Bangunan)
    await client.query(`
      CREATE TABLE IF NOT EXISTS suppliers (
        id UUID PRIMARY KEY,
        name VARCHAR(150) NOT NULL,
        code VARCHAR(50) UNIQUE,
        contact_person VARCHAR(100),
        phone VARCHAR(50),
        email VARCHAR(100),
        address TEXT,
        city VARCHAR(100),
        notes TEXT,
        is_active BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_suppliers_name ON suppliers(name);
      CREATE INDEX IF NOT EXISTS idx_suppliers_code ON suppliers(code);
    `);

    // 2c. Supplier Sales Table (Sales per Supplier, Multiple Phone Numbers, Active Status)
    await client.query(`
      CREATE TABLE IF NOT EXISTS supplier_sales (
        id UUID PRIMARY KEY,
        supplier_id UUID NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
        name VARCHAR(150) NOT NULL,
        email VARCHAR(100),
        is_active BOOLEAN DEFAULT TRUE NOT NULL,
        phones JSONB DEFAULT '[]'::jsonb NOT NULL,
        notes TEXT,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_supplier_sales_supplier ON supplier_sales(supplier_id);
      CREATE INDEX IF NOT EXISTS idx_supplier_sales_active ON supplier_sales(is_active);
    `);

    // 2d. Supplier Invoices Table (Nota Hutang Pembelian & Jatuh Tempo Supplier)
    await client.query(`
      CREATE TABLE IF NOT EXISTS supplier_invoices (
        id UUID PRIMARY KEY,
        supplier_id UUID NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
        invoice_number VARCHAR(100) NOT NULL,
        purchase_order_no VARCHAR(100),
        invoice_date DATE NOT NULL,
        due_date DATE NOT NULL,
        total_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
        paid_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
        status VARCHAR(20) NOT NULL DEFAULT 'UNPAID',
        notes TEXT,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_supplier_invoices_supplier ON supplier_invoices(supplier_id);
      CREATE INDEX IF NOT EXISTS idx_supplier_invoices_due_date ON supplier_invoices(due_date);
      CREATE INDEX IF NOT EXISTS idx_supplier_invoices_status ON supplier_invoices(status);
    `);

    // 3. Products Table
    await client.query(`
      CREATE TABLE IF NOT EXISTS products (
        id UUID PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        sku VARCHAR(100) UNIQUE NOT NULL,
        barcode VARCHAR(100),
        category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
        brand_id UUID REFERENCES brands(id) ON DELETE SET NULL,
        description TEXT,
        min_stock_alert NUMERIC(12, 2) DEFAULT 5,
        is_active BOOLEAN DEFAULT TRUE,
        has_variants BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id);
      CREATE INDEX IF NOT EXISTS idx_products_sku ON products(sku);
      CREATE INDEX IF NOT EXISTS idx_products_active ON products(is_active);
      CREATE INDEX IF NOT EXISTS idx_products_barcode_lower
        ON products (LOWER(BTRIM(barcode)))
        WHERE barcode IS NOT NULL AND BTRIM(barcode) <> '';
      CREATE INDEX IF NOT EXISTS idx_products_sku_lower
        ON products (LOWER(BTRIM(sku)))
        WHERE sku IS NOT NULL AND BTRIM(sku) <> '';
    `);

    // 3b. Migrasi skema lama: kolom teks `products.brand` -> relasi `products.brand_id`
    await migrateLegacyBrandColumn(client);
    await client.query('CREATE INDEX IF NOT EXISTS idx_products_brand ON products(brand_id);');

    // 3c. Tambah kolom products.supplier_id jika belum ada
    if (!(await columnExists(client, 'products', 'supplier_id'))) {
      await client.query('ALTER TABLE products ADD COLUMN supplier_id UUID REFERENCES suppliers(id) ON DELETE SET NULL;');
      await client.query('CREATE INDEX IF NOT EXISTS idx_products_supplier ON products(supplier_id);');
    }

    // 3d. Kolom dimensi, berat, dan spesifikasi logistik toko bangunan
    if (!(await columnExists(client, 'products', 'weight'))) {
      await client.query('ALTER TABLE products ADD COLUMN weight NUMERIC(12, 3);');
    }
    if (!(await columnExists(client, 'products', 'length'))) {
      await client.query('ALTER TABLE products ADD COLUMN length NUMERIC(12, 2);');
    }
    if (!(await columnExists(client, 'products', 'width'))) {
      await client.query('ALTER TABLE products ADD COLUMN width NUMERIC(12, 2);');
    }
    if (!(await columnExists(client, 'products', 'height'))) {
      await client.query('ALTER TABLE products ADD COLUMN height NUMERIC(12, 2);');
    }
    if (!(await columnExists(client, 'products', 'material'))) {
      await client.query('ALTER TABLE products ADD COLUMN material VARCHAR(150);');
    }
    if (!(await columnExists(client, 'products', 'specifications'))) {
      await client.query('ALTER TABLE products ADD COLUMN specifications TEXT;');
    }

    // 3e. Kolom semantic search & AI embeddings
    if (!(await columnExists(client, 'products', 'embedding'))) {
      await client.query('ALTER TABLE products ADD COLUMN embedding REAL[];');
    }
    if (!(await columnExists(client, 'products', 'embedding_text'))) {
      await client.query('ALTER TABLE products ADD COLUMN embedding_text TEXT;');
    }
    if (!(await columnExists(client, 'products', 'embedding_updated_at'))) {
      await client.query('ALTER TABLE products ADD COLUMN embedding_updated_at TIMESTAMPTZ;');
    }

    // 3f. Kolom daftar nama opsi atribut dinamis per produk (e.g. ['Kemasan', 'Warna'])
    if (!(await columnExists(client, 'products', 'variant_options'))) {
      await client.query("ALTER TABLE products ADD COLUMN variant_options JSONB DEFAULT '[]'::jsonb NOT NULL;");
    }

    // 3. Product Variants Table
    await client.query(`
      CREATE TABLE IF NOT EXISTS product_variants (
        id UUID PRIMARY KEY,
        product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        variant_name VARCHAR(150) NOT NULL,
        sku VARCHAR(100) UNIQUE NOT NULL,
        barcode VARCHAR(100),
        current_stock NUMERIC(12, 2) DEFAULT 0 NOT NULL,
        reserved_stock NUMERIC(12, 2) DEFAULT 0 NOT NULL,
        min_stock NUMERIC(12, 2) DEFAULT 5 NOT NULL,
        is_active BOOLEAN DEFAULT TRUE,
        attributes JSONB DEFAULT '{}'::jsonb NOT NULL,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_product_variants_product ON product_variants(product_id);
      CREATE INDEX IF NOT EXISTS idx_product_variants_sku ON product_variants(sku);
      CREATE INDEX IF NOT EXISTS idx_product_variants_active ON product_variants(is_active);
      CREATE INDEX IF NOT EXISTS idx_product_variants_barcode_lower
        ON product_variants (LOWER(BTRIM(barcode)))
        WHERE barcode IS NOT NULL AND BTRIM(barcode) <> '';
      CREATE INDEX IF NOT EXISTS idx_product_variants_sku_lower
        ON product_variants (LOWER(BTRIM(sku)))
        WHERE sku IS NOT NULL AND BTRIM(sku) <> '';
    `);

    // 3e. Kolom reserved_stock jika belum ada
    if (!(await columnExists(client, 'product_variants', 'reserved_stock'))) {
      await client.query('ALTER TABLE product_variants ADD COLUMN reserved_stock NUMERIC(12, 2) DEFAULT 0 NOT NULL;');
    }

    // 3g. Kolom nilai atribut dinamis varian jika belum ada (e.g. {"Kemasan": "1kg", "Warna": "Super Black"})
    if (!(await columnExists(client, 'product_variants', 'attributes'))) {
      await client.query("ALTER TABLE product_variants ADD COLUMN attributes JSONB DEFAULT '{}'::jsonb NOT NULL;");
      await client.query("CREATE INDEX IF NOT EXISTS idx_product_variants_attributes ON product_variants USING gin (attributes);");
    }

    // 4. Variant Units (Satuan Harga bertingkat / multi-unit)
    await client.query(`
      CREATE TABLE IF NOT EXISTS variant_units (
        id UUID PRIMARY KEY,
        variant_id UUID NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
        unit_name VARCHAR(50) NOT NULL,
        conversion_factor NUMERIC(12, 4) DEFAULT 1 NOT NULL,
        is_base_unit BOOLEAN DEFAULT FALSE,
        buy_price NUMERIC(14, 2) DEFAULT 0,
        sell_price NUMERIC(14, 2) DEFAULT 0 NOT NULL,
        wholesale_price NUMERIC(14, 2),
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_variant_units_variant ON variant_units(variant_id);
    `);

    // 4b. Price History (Audit Trail & Log Perubahan Harga Modal, Jual, dan Grosir)
    await client.query(`
      CREATE TABLE IF NOT EXISTS price_history (
        id UUID PRIMARY KEY,
        product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        variant_id UUID NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
        variant_unit_id UUID REFERENCES variant_units(id) ON DELETE SET NULL,
        unit_name VARCHAR(50) NOT NULL,
        supplier_id UUID REFERENCES suppliers(id) ON DELETE SET NULL,

        old_buy_price NUMERIC(14, 2),
        new_buy_price NUMERIC(14, 2) NOT NULL DEFAULT 0,
        old_sell_price NUMERIC(14, 2),
        new_sell_price NUMERIC(14, 2) NOT NULL DEFAULT 0,
        old_wholesale_price NUMERIC(14, 2),
        new_wholesale_price NUMERIC(14, 2),

        buy_price_diff NUMERIC(14, 2) NOT NULL DEFAULT 0,
        buy_price_change_pct NUMERIC(8, 2),
        sell_price_diff NUMERIC(14, 2) NOT NULL DEFAULT 0,
        sell_price_change_pct NUMERIC(8, 2),
        old_margin_pct NUMERIC(8, 2),
        new_margin_pct NUMERIC(8, 2),

        change_direction VARCHAR(20) NOT NULL DEFAULT 'INITIAL',
        changed_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
        change_source VARCHAR(40) NOT NULL DEFAULT 'MANUAL_EDIT',
        batch_id UUID,
        reference_no VARCHAR(100),
        reason TEXT,

        discount_pct NUMERIC(6, 2) DEFAULT 0,
        discount_tiers JSONB DEFAULT '[]'::jsonb,
        discount_amount NUMERIC(14, 2) DEFAULT 0,
        tax_pct NUMERIC(6, 2) DEFAULT 0,
        tax_amount NUMERIC(14, 2) DEFAULT 0,

        additional_costs JSONB DEFAULT '[]'::jsonb,
        total_additional_cost NUMERIC(14, 2) DEFAULT 0,

        user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        created_by VARCHAR(100) NOT NULL DEFAULT 'Admin',
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE INDEX IF NOT EXISTS idx_price_history_product ON price_history(product_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_price_history_variant ON price_history(variant_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_price_history_unit ON price_history(variant_unit_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_price_history_supplier ON price_history(supplier_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_price_history_user ON price_history(user_id);
      CREATE INDEX IF NOT EXISTS idx_price_history_source ON price_history(change_source);
      CREATE INDEX IF NOT EXISTS idx_price_history_batch ON price_history(batch_id) WHERE batch_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_price_history_created ON price_history(created_at DESC);
    `);

    // Pastikan kolom tambahan tersedia untuk tabel price_history versi lama (kompatibel PostgreSQL 9.5)
    const priceHistoryExtraCols: Array<[string, string]> = [
      ['discount_pct', 'NUMERIC(6, 2) DEFAULT 0'],
      ['discount_tiers', "JSONB DEFAULT '[]'::jsonb"],
      ['discount_amount', 'NUMERIC(14, 2) DEFAULT 0'],
      ['tax_pct', 'NUMERIC(6, 2) DEFAULT 0'],
      ['tax_amount', 'NUMERIC(14, 2) DEFAULT 0'],
      ['additional_costs', "JSONB DEFAULT '[]'::jsonb"],
      ['total_additional_cost', 'NUMERIC(14, 2) DEFAULT 0'],
      ['user_id', 'UUID REFERENCES users(id) ON DELETE SET NULL'],
      ['created_by', "VARCHAR(100) NOT NULL DEFAULT 'Admin'"],
    ];
    for (const [col, def] of priceHistoryExtraCols) {
      if (!(await columnExists(client, 'price_history', col))) {
        await client.query(`ALTER TABLE price_history ADD COLUMN ${col} ${def};`);
      }
    }

    // 4c. Store Settings (Pengaturan Global Toko Bangunan Termasuk Ambang Batas Margin)
    await client.query(`
      CREATE TABLE IF NOT EXISTS store_settings (
        key VARCHAR(100) PRIMARY KEY,
        value JSONB NOT NULL,
        description VARCHAR(255),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_by UUID REFERENCES users(id) ON DELETE SET NULL
      );
    `);

    await client.query(`
      INSERT INTO store_settings (key, value, description)
      VALUES (
        'margin_alert_threshold',
        '{"threshold_pct": 10.0}'::jsonb,
        'Ambang batas persentase gross margin untuk peringatan margin tipis/kritis'
      )
      ON CONFLICT (key) DO NOTHING;

      INSERT INTO store_settings (key, value, description)
      VALUES (
        'opname_approval_threshold',
        '{"abs_qty_threshold": 10, "pct_threshold": 10, "always_require_approval": false}'::jsonb,
        'Ambang batas selisih stock opname yang memerlukan approval admin/owner'
      )
      ON CONFLICT (key) DO NOTHING;

      INSERT INTO store_settings (key, value, description)
      VALUES (
        'service_order_config',
        '{"soft_hold_ttl_minutes": 120}'::jsonb,
        'Durasi masa berlaku soft-hold stok (menit) untuk nota pesanan pelayanan (P-...)'
      )
      ON CONFLICT (key) DO NOTHING;

      INSERT INTO store_settings (key, value, description)
      VALUES (
        'reservation_pickup_coupon_config',
        '{"ttl_hours": 4}'::jsonb,
        'Durasi masa berlaku kupon pengambilan titipan gudang KPT-... (jam)'
      )
      ON CONFLICT (key) DO NOTHING;
    `);

    // 4c-bis. Backfill satu kali izin modul multi-lokasi/transfer/orders untuk role bawaan lama (#28/#30)
    const rbacV2Migrated = await client.query(
      `SELECT 1 FROM store_settings WHERE key = 'rbac_migration_v2_sites_transfers' LIMIT 1`
    );
    if (rbacV2Migrated.rowCount === 0) {
      const additionsByRole: Record<string, readonly string[]> = {
        admin: [
          'orders:read',
          'orders:create',
          'orders:confirm',
          'orders:cancel',
          'transfers:create',
          'transfers:receive',
        ],
        gudang: ['orders:read', 'transfers:create', 'transfers:receive'],
        kasir: ['orders:read', 'orders:create', 'orders:confirm', 'orders:cancel'],
      };
      for (const [roleCode, additions] of Object.entries(additionsByRole)) {
        const roleRow = await client.query(
          `SELECT id, permissions FROM roles WHERE LOWER(code) = $1 LIMIT 1`,
          [roleCode]
        );
        if ((roleRow.rowCount ?? 0) > 0) {
          const existing: string[] = Array.isArray(roleRow.rows[0].permissions)
            ? roleRow.rows[0].permissions
            : [];
          const merged = Array.from(new Set([...existing, ...additions]));
          await client.query(
            `UPDATE roles SET permissions = $1::jsonb, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
            [JSON.stringify(merged), roleRow.rows[0].id]
          );
        }
      }
      await client.query(
        `INSERT INTO store_settings (key, value, description)
         VALUES ('rbac_migration_v2_sites_transfers', '{"migrated": true}'::jsonb, 'Backfill satu kali izin transfer & pesanan pelayanan ke role sistem')
         ON CONFLICT (key) DO NOTHING`
      );
    }

    // 4c-ter. Backfill satu kali izin pesanan pelayanan (antrean P-...) untuk role 'pelayanan'
    const rbacV3PelayananMigrated = await client.query(
      `SELECT 1 FROM store_settings WHERE key = 'rbac_migration_v3_pelayanan_orders' LIMIT 1`
    );
    if (rbacV3PelayananMigrated.rowCount === 0) {
      const pelayananRow = await client.query(
        `SELECT id, permissions FROM roles WHERE LOWER(code) = 'pelayanan' LIMIT 1`
      );
      if ((pelayananRow.rowCount ?? 0) > 0) {
        const existing: string[] = Array.isArray(pelayananRow.rows[0].permissions)
          ? pelayananRow.rows[0].permissions
          : [];
        const merged = Array.from(new Set([...existing, ...DEFAULT_ROLE_PERMISSIONS.pelayanan]));
        await client.query(
          `UPDATE roles SET permissions = $1::jsonb, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
          [JSON.stringify(merged), pelayananRow.rows[0].id]
        );
      }
      await client.query(
        `INSERT INTO store_settings (key, value, description)
         VALUES ('rbac_migration_v3_pelayanan_orders', '{"migrated": true}'::jsonb, 'Backfill satu kali izin antrean pesanan pelayanan (P-...) ke role pelayanan')
         ON CONFLICT (key) DO NOTHING`
      );
    }

    // 4d. Snapshot baseline harga awal untuk varian yang sudah ada jika price_history masih kosong
    const priceHistCount = await client.query('SELECT COUNT(*)::int AS count FROM price_history');
    if (priceHistCount.rows[0].count === 0) {
      const existingUnitsRes = await client.query(`
        SELECT vu.id as unit_id, vu.unit_name, vu.buy_price, vu.sell_price, vu.wholesale_price,
               pv.id as variant_id, pv.product_id, p.supplier_id
        FROM variant_units vu
        JOIN product_variants pv ON vu.variant_id = pv.id
        JOIN products p ON pv.product_id = p.id
      `);

      if (existingUnitsRes.rows.length > 0) {
        console.log(`📊 Menyiapkan snapshot baseline awal riwayat harga (${existingUnitsRes.rows.length} satuan)...`);
        for (const row of existingUnitsRes.rows) {
          const buyP = Number(row.buy_price) || 0;
          const sellP = Number(row.sell_price) || 0;
          const wholesaleP = row.wholesale_price !== null && row.wholesale_price !== undefined ? Number(row.wholesale_price) : null;
          const marginPct = sellP > 0 ? Number((((sellP - buyP) / sellP) * 100).toFixed(2)) : null;

          await client.query(`
            INSERT INTO price_history (
              id, product_id, variant_id, variant_unit_id, unit_name, supplier_id,
              old_buy_price, new_buy_price, old_sell_price, new_sell_price, old_wholesale_price, new_wholesale_price,
              buy_price_diff, buy_price_change_pct, sell_price_diff, sell_price_change_pct,
              old_margin_pct, new_margin_pct, change_direction, changed_fields, change_source,
              reason, created_by, created_at
            ) VALUES (
              $1, $2, $3, $4, $5, $6,
              NULL, $7, NULL, $8, NULL, $9,
              0, NULL, 0, NULL,
              NULL, $10, 'INITIAL', '["buy_price", "sell_price", "wholesale_price"]'::jsonb, 'INITIAL_SNAPSHOT',
              'Baseline inisialisasi awal sistem histori harga', 'System', CURRENT_TIMESTAMP
            )
          `, [
            generateUUIDv7(),
            row.product_id,
            row.variant_id,
            row.unit_id,
            row.unit_name,
            row.supplier_id || null,
            buyP,
            sellP,
            wholesaleP,
            marginPct
          ]);
        }
      }
    }

    // 5. Stock Movements (Log Transaksi Perubahan Stok)
    await client.query(`
      CREATE TABLE IF NOT EXISTS stock_movements (
        id UUID PRIMARY KEY,
        product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        variant_id UUID NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
        movement_type VARCHAR(50) NOT NULL,
        previous_stock NUMERIC(12, 2) NOT NULL,
        quantity_change NUMERIC(12, 2) NOT NULL,
        current_stock NUMERIC(12, 2) NOT NULL,
        reference_no VARCHAR(100),
        notes TEXT,
        created_by VARCHAR(100) DEFAULT 'Admin',
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_stock_movements_variant ON stock_movements(variant_id);
      CREATE INDEX IF NOT EXISTS idx_stock_movements_product ON stock_movements(product_id);
      CREATE INDEX IF NOT EXISTS idx_stock_movements_created ON stock_movements(created_at DESC);
    `);

    // 5b. Tambah kolom stock_movements.user_id jika belum ada (kompatibel PostgreSQL 9.5)
    if (!(await columnExists(client, 'stock_movements', 'user_id'))) {
      await client.query(
        'ALTER TABLE stock_movements ADD COLUMN user_id UUID REFERENCES users(id) ON DELETE SET NULL;'
      );
      await client.query(
        'CREATE INDEX IF NOT EXISTS idx_stock_movements_user ON stock_movements(user_id);'
      );
    }

    // 6. Data Awal Supplier jika tabel masih kosong
    const suppCount = await client.query('SELECT COUNT(*)::int AS count FROM suppliers');
    if (suppCount.rows[0].count === 0) {
      console.log('🌱 Menyiapkan data awal supplier material bangunan...');
      const seedSuppliers = [
        {
          name: 'PT Indocement Tunggal Prakarsa Tbk',
          code: 'SUP-INDO',
          contact_person: 'Budi Santoso',
          phone: '0812-3456-7890',
          email: 'sales@indocement.co.id',
          address: 'Jl. Jenderal Sudirman Kav. 70-71, Setiabudi',
          city: 'Jakarta Selatan',
          notes: 'Distributor utama Semen Tiga Roda, Mortar TR-10, TR-20'
        },
        {
          name: 'PT Avia Avian Tbk',
          code: 'SUP-AVIA',
          contact_person: 'Dewi Lestari',
          phone: '0813-8888-9999',
          email: 'order@avianbrands.com',
          address: 'Jl. Raya Surabaya-Krian KM 27',
          city: 'Sidoarjo',
          notes: 'Pemasok cat dinding Avitex, No Drop pelapis anti bocor'
        },
        {
          name: 'PT Wahana Duta Jaya Rucika',
          code: 'SUP-RUCI',
          contact_person: 'Hendro Wijaya',
          phone: '0811-2233-4455',
          email: 'distributor@rucika.co.id',
          address: 'Kawasan Industri Jababeka Tahap I, Cikarang',
          city: 'Bekasi',
          notes: 'Pemasok resmi pipa PVC AW/D dan fitting sambungan pipa'
        },
        {
          name: 'CV Baja Sakti Sentosa',
          code: 'SUP-BAJA',
          contact_person: 'Ahmad Fauzi',
          phone: '0819-7766-5544',
          email: 'bajasakti@gmail.com',
          address: 'Jl. Industri Pergudangan Margomulyo Permai',
          city: 'Surabaya',
          notes: 'Penyedia besi beton ulir/polos SNI, wiremesh, dan baja ringan'
        }
      ];

      for (const s of seedSuppliers) {
        await client.query(
          `INSERT INTO suppliers (id, name, code, contact_person, phone, email, address, city, notes)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [generateUUIDv7(), s.name, s.code, s.contact_person, s.phone, s.email, s.address, s.city, s.notes]
        );
      }
    }

    // 6b. Data Awal Sales Tim Supplier jika tabel supplier_sales masih kosong
    const salesCount = await client.query('SELECT COUNT(*)::int AS count FROM supplier_sales');
    if (salesCount.rows[0].count === 0) {
      console.log('🌱 Menyiapkan data awal sales supplier...');
      const existingSuppliers = await client.query('SELECT id, code FROM suppliers');
      const supplierMap = new Map<string, string>();
      for (const row of existingSuppliers.rows as Array<{ id: string; code: string }>) {
        if (row.code) supplierMap.set(row.code, row.id);
      }

      const seedSalesList = [
        {
          code: 'SUP-INDO',
          name: 'Agus Pratama',
          email: 'agus.pratama@indocement.co.id',
          is_active: true,
          phones: [
            { number: '0812-1111-2222', label: 'WhatsApp', is_primary: true },
            { number: '0815-9999-0000', label: 'Telepon Kantor' },
          ],
          notes: 'Sales Lapangan - Semen Portland & TR-10 Mortar Area Barat',
        },
        {
          code: 'SUP-INDO',
          name: 'Siti Rahmawati',
          email: 'siti.rahma@indocement.co.id',
          is_active: true,
          phones: [
            { number: '0813-4444-5555', label: 'WhatsApp', is_primary: true },
          ],
          notes: 'Sales Counter & Order Hotline Proyek',
        },
        {
          code: 'SUP-AVIA',
          name: 'Rian Hidayat',
          email: 'rian.h@avianbrands.com',
          is_active: true,
          phones: [
            { number: '0812-9876-5432', label: 'WhatsApp', is_primary: true },
            { number: '0878-1234-5678', label: 'HP Pribadi' },
          ],
          notes: 'Sales Eksekutif Cat Tembok & Waterproofing No Drop',
        },
        {
          code: 'SUP-AVIA',
          name: 'Doni Prasetyo',
          email: 'doni.p@avianbrands.com',
          is_active: false,
          phones: [
            { number: '0811-0000-1111', label: 'HP Kantor Lama' },
          ],
          notes: 'Nonaktif - Telah mutasi ke cabang lain',
        },
        {
          code: 'SUP-RUCI',
          name: 'Eko Wicaksono',
          email: 'eko.w@rucika.co.id',
          is_active: true,
          phones: [
            { number: '0811-2233-4455', label: 'WhatsApp', is_primary: true },
            { number: '021-8989-1122', label: 'Kantor Jababeka' },
          ],
          notes: 'Sales Spesialis Pipa PVC, Fitting & Talang Air',
        },
        {
          code: 'SUP-BAJA',
          name: 'Bambang Sudiro',
          email: 'bambang.bajasakti@gmail.com',
          is_active: true,
          phones: [
            { number: '0818-3333-2222', label: 'WhatsApp', is_primary: true },
            { number: '0812-5555-6666', label: 'Nomor Alternatif' },
          ],
          notes: 'Penanggung Jawab Order Besi Beton Ulir, Wiremesh & Kanal C',
        },
      ];

      for (const item of seedSalesList) {
        const suppId = supplierMap.get(item.code);
        if (suppId) {
          await client.query(
            `INSERT INTO supplier_sales (id, supplier_id, name, email, is_active, phones, notes)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
              generateUUIDv7(),
              suppId,
              item.name,
              item.email,
              item.is_active,
              JSON.stringify(item.phones),
              item.notes,
            ]
          );
        }
      }
    }

    // 7. Master Units Table (Satuan Barang)
    await client.query(`
      CREATE TABLE IF NOT EXISTS units (
        id UUID PRIMARY KEY,
        name VARCHAR(50) NOT NULL,
        name_key VARCHAR(50) UNIQUE NOT NULL,
        description VARCHAR(255),
        is_active BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_units_name_key ON units(name_key);
    `);

    // Inisialisasi daftar satuan default toko bangunan jika masih kosong
    const unitCountRes = await client.query('SELECT COUNT(*)::int AS count FROM units');
    if (unitCountRes.rows[0].count === 0) {
      console.log('🌱 Menyiapkan master data satuan bahan bangunan...');
      const defaultUnits = [
        { name: 'Sak', description: 'Semen, Mortar, Pasir Silika' },
        { name: 'Dus', description: 'Keramik, Granite, Baut/Mur' },
        { name: 'Batang', description: 'Pipa PVC, Besi Beton, Hollow, Baja Ringan' },
        { name: 'Pail', description: 'Cat Tembok Besar 20-25kg, Waterproofing' },
        { name: 'Galon', description: 'Cat Tembok Sedang 4-5kg' },
        { name: 'Pcs', description: 'Buah / Satuan Terkecil / Keran / Stop Kontak' },
        { name: 'Meter', description: 'Kabel Listrik, Selang Air, Tali Tambang' },
        { name: 'Roll', description: 'Kawat Harmonika, Karpet Talang, Wiremesh' },
        { name: 'Kg', description: 'Paku Kayu/Baja, Pasir Ecer, Kawat Bendrat' },
        { name: 'Lembar', description: 'Triplek, GRC Board, Seng, Spandek' },
        { name: 'Truk', description: 'Pasir Cor, Batu Split, Bata Ringan 1 Dump Truk' },
        { name: 'Pick Up', description: 'Pasir, Bata Merah 1 Mobil Pick Up' },
        { name: 'Ikat', description: 'Besi Beton, Kayu Kaso, Reng' },
        { name: 'Bungkus', description: 'Fisher, Skrup Gypsum, Paku Payung' },
        { name: 'Kaleng', description: 'Cat Semprot, Thinner, Lem Fox' },
        { name: 'Koli', description: 'Paket / Dus Besar Grosir' },
        { name: 'Botol', description: 'Sealant Silicone, Lem Botol' },
        { name: 'Set', description: 'Kunci Pintu, Engsel, Alat Pertukangan' },
        { name: 'Kotak', description: 'Kemasan Box Kecil' },
        { name: 'Papan', description: 'Kayu Papan Kamper/Meranti' },
      ];

      for (const u of defaultUnits) {
        const key = u.name.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
        await client.query(
          `INSERT INTO units (id, name, name_key, description, is_active)
           VALUES ($1, $2, $3, $4, TRUE)
           ON CONFLICT (name_key) DO NOTHING`,
          [generateUUIDv7(), u.name, key, u.description]
        );
      }

      // Migrasi satuan lama yang pernah dipakai di variant_units
      const legacyUnitsRes = await client.query(`
        SELECT DISTINCT TRIM(vu.unit_name) as unit_name
        FROM variant_units vu
        WHERE vu.unit_name IS NOT NULL AND TRIM(vu.unit_name) <> ''
          AND LOWER(REGEXP_REPLACE(TRIM(vu.unit_name), '[^a-zA-Z0-9]', '', 'g')) NOT IN (SELECT name_key FROM units)
      `);

      for (const row of legacyUnitsRes.rows as Array<{ unit_name: string }>) {
        const key = row.unit_name.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
        await client.query(
          `INSERT INTO units (id, name, name_key, description, is_active)
           VALUES ($1, $2, $3, 'Satuan dari produk', TRUE)
           ON CONFLICT (name_key) DO NOTHING`,
          [generateUUIDv7(), row.unit_name.trim(), key]
        );
      }
    }

    // 8. Stock Reservations (Sistem Titip Barang & Reservasi Stok Pelanggan)
    await client.query(`
      CREATE TABLE IF NOT EXISTS stock_reservations (
        id UUID PRIMARY KEY,
        reservation_code VARCHAR(50) UNIQUE NOT NULL,
        invoice_no VARCHAR(100),
        customer_name VARCHAR(150) NOT NULL,
        customer_phone VARCHAR(50),
        customer_address TEXT,
        status VARCHAR(30) DEFAULT 'PENDING' NOT NULL,
        pickup_deadline TIMESTAMPTZ NOT NULL,
        notes TEXT,
        created_by VARCHAR(100) DEFAULT 'Admin',
        completed_at TIMESTAMPTZ,
        cancelled_at TIMESTAMPTZ,
        cancel_reason TEXT,
        settlement_type VARCHAR(50),
        settlement_notes TEXT,
        closed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_stock_reservations_status ON stock_reservations(status);
      CREATE INDEX IF NOT EXISTS idx_stock_reservations_deadline ON stock_reservations(pickup_deadline);
      CREATE INDEX IF NOT EXISTS idx_stock_reservations_code ON stock_reservations(reservation_code);
      CREATE INDEX IF NOT EXISTS idx_stock_reservations_code_upper
        ON stock_reservations (UPPER(BTRIM(reservation_code)));
      CREATE INDEX IF NOT EXISTS idx_stock_reservations_created ON stock_reservations(created_at DESC);
    `);

    // 8a. Kolom settlement_type, settlement_notes, closed_at jika belum ada
    if (!(await columnExists(client, 'stock_reservations', 'settlement_type'))) {
      await client.query('ALTER TABLE stock_reservations ADD COLUMN settlement_type VARCHAR(50);');
    }
    if (!(await columnExists(client, 'stock_reservations', 'settlement_notes'))) {
      await client.query('ALTER TABLE stock_reservations ADD COLUMN settlement_notes TEXT;');
    }
    if (!(await columnExists(client, 'stock_reservations', 'closed_at'))) {
      await client.query('ALTER TABLE stock_reservations ADD COLUMN closed_at TIMESTAMPTZ;');
    }

    // 8b. Stock Reservation Items (Rincian barang & unit yang ditahan)
    await client.query(`
      CREATE TABLE IF NOT EXISTS stock_reservation_items (
        id UUID PRIMARY KEY,
        reservation_id UUID NOT NULL REFERENCES stock_reservations(id) ON DELETE CASCADE,
        product_id UUID NOT NULL REFERENCES products(id),
        variant_id UUID NOT NULL REFERENCES product_variants(id),
        unit_name VARCHAR(50) NOT NULL,
        conversion_factor NUMERIC(12, 4) DEFAULT 1 NOT NULL,
        qty_ordered_unit NUMERIC(12, 2) NOT NULL,
        qty_reserved_base NUMERIC(12, 2) NOT NULL,
        qty_picked_up_base NUMERIC(12, 2) DEFAULT 0 NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_stock_reservation_items_res ON stock_reservation_items(reservation_id);
      CREATE INDEX IF NOT EXISTS idx_stock_reservation_items_variant ON stock_reservation_items(variant_id);
      CREATE INDEX IF NOT EXISTS idx_stock_reservation_items_product ON stock_reservation_items(product_id);
    `);

    // 8c. Stock Reservation Pickups (Log Riwayat Pengambilan Barang Bertahap / Penuh)
    await client.query(`
      CREATE TABLE IF NOT EXISTS stock_reservation_pickups (
        id UUID PRIMARY KEY,
        reservation_id UUID NOT NULL REFERENCES stock_reservations(id) ON DELETE CASCADE,
        receiver_name VARCHAR(150) NOT NULL,
        vehicle_plate VARCHAR(50),
        notes TEXT,
        handed_by VARCHAR(100) DEFAULT 'Admin',
        items JSONB NOT NULL,
        picked_up_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_stock_reservation_pickups_res ON stock_reservation_pickups(reservation_id);
      CREATE INDEX IF NOT EXISTS idx_stock_reservation_pickups_date ON stock_reservation_pickups(picked_up_at DESC);
    `);

    // 8d. Tambah kolom stock_reservation_pickups.user_id, photo_url & signature_url jika belum ada (kompatibel PostgreSQL 9.5)
    if (!(await columnExists(client, 'stock_reservation_pickups', 'user_id'))) {
      await client.query(
        'ALTER TABLE stock_reservation_pickups ADD COLUMN user_id UUID REFERENCES users(id) ON DELETE SET NULL;'
      );
      await client.query(
        'CREATE INDEX IF NOT EXISTS idx_stock_reservation_pickups_user ON stock_reservation_pickups(user_id);'
      );
    }
    if (!(await columnExists(client, 'stock_reservation_pickups', 'photo_url'))) {
      await client.query(
        'ALTER TABLE stock_reservation_pickups ADD COLUMN photo_url TEXT;'
      );
    }
    if (!(await columnExists(client, 'stock_reservation_pickups', 'signature_url'))) {
      await client.query(
        'ALTER TABLE stock_reservation_pickups ADD COLUMN signature_url TEXT;'
      );
    }

    // 8e. Idempotency Keys Table (Anti-duplikasi mutasi stok & pickup saat retry jaringan mobile)
    await client.query(`
      CREATE TABLE IF NOT EXISTS idempotency_keys (
        id UUID PRIMARY KEY,
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        scope VARCHAR(64) NOT NULL,
        idempotency_key VARCHAR(128) NOT NULL,
        request_hash VARCHAR(64) NOT NULL,
        status_code INT NOT NULL DEFAULT 200,
        response_body JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        expires_at TIMESTAMPTZ NOT NULL DEFAULT (CURRENT_TIMESTAMP + INTERVAL '7 days')
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_idempotency_user_scope_key
        ON idempotency_keys (user_id, scope, idempotency_key);
      CREATE INDEX IF NOT EXISTS idx_idempotency_expires
        ON idempotency_keys (expires_at);
    `);
    await client.query('DELETE FROM idempotency_keys WHERE expires_at < CURRENT_TIMESTAMP;');

    // 8f. Goods Receipts (Penerimaan Barang per Nota/Truk Supplier — Issue #15)
    //     Terpisah dari HPP/nominal hutang agar staf gudang dapat memproses penerimaan
    //     parsial maupun penolakan barang rusak langsung di truk tanpa memotong stok rak.
    await client.query(`
      CREATE TABLE IF NOT EXISTS goods_receipts (
        id UUID PRIMARY KEY,
        receipt_code VARCHAR(50) UNIQUE NOT NULL,
        supplier_id UUID NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
        supplier_invoice_id UUID REFERENCES supplier_invoices(id) ON DELETE SET NULL,
        delivery_note_no VARCHAR(100),
        purchase_order_no VARCHAR(100),
        driver_name VARCHAR(150),
        vehicle_plate VARCHAR(50),
        status VARCHAR(30) DEFAULT 'PENDING' NOT NULL,
        notes TEXT,
        received_at TIMESTAMPTZ,
        completed_at TIMESTAMPTZ,
        closed_at TIMESTAMPTZ,
        cancelled_at TIMESTAMPTZ,
        cancel_reason TEXT,
        user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        created_by VARCHAR(100) DEFAULT 'Admin' NOT NULL,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_goods_receipts_supplier ON goods_receipts(supplier_id);
      CREATE INDEX IF NOT EXISTS idx_goods_receipts_status ON goods_receipts(status);
      CREATE INDEX IF NOT EXISTS idx_goods_receipts_created ON goods_receipts(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_goods_receipts_code_upper
        ON goods_receipts (UPPER(BTRIM(receipt_code)));

      CREATE TABLE IF NOT EXISTS goods_receipt_items (
        id UUID PRIMARY KEY,
        goods_receipt_id UUID NOT NULL REFERENCES goods_receipts(id) ON DELETE CASCADE,
        product_id UUID NOT NULL REFERENCES products(id),
        variant_id UUID NOT NULL REFERENCES product_variants(id),
        unit_name VARCHAR(50) NOT NULL,
        conversion_factor NUMERIC(12, 4) DEFAULT 1 NOT NULL,
        qty_expected_unit NUMERIC(12, 2) DEFAULT 0 NOT NULL,
        qty_expected_base NUMERIC(12, 2) DEFAULT 0 NOT NULL,
        qty_received_base NUMERIC(12, 2) DEFAULT 0 NOT NULL,
        qty_rejected_base NUMERIC(12, 2) DEFAULT 0 NOT NULL,
        rejection_reason TEXT,
        notes TEXT,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_goods_receipt_items_receipt ON goods_receipt_items(goods_receipt_id);
      CREATE INDEX IF NOT EXISTS idx_goods_receipt_items_variant ON goods_receipt_items(variant_id);
      CREATE INDEX IF NOT EXISTS idx_goods_receipt_items_product ON goods_receipt_items(product_id);

      CREATE TABLE IF NOT EXISTS goods_receipt_events (
        id UUID PRIMARY KEY,
        goods_receipt_id UUID NOT NULL REFERENCES goods_receipts(id) ON DELETE CASCADE,
        driver_name VARCHAR(150),
        vehicle_plate VARCHAR(50),
        delivery_note_no VARCHAR(100),
        notes TEXT,
        received_by VARCHAR(100) DEFAULT 'Admin' NOT NULL,
        user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        items JSONB NOT NULL,
        received_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_goods_receipt_events_receipt ON goods_receipt_events(goods_receipt_id);
      CREATE INDEX IF NOT EXISTS idx_goods_receipt_events_date ON goods_receipt_events(received_at DESC);
    `);

    // 8g. Stock Opname Sessions & Items (Sesi Opname Terstruktur, Blind Count & Approval — Issue #16)
    await client.query(`
      CREATE TABLE IF NOT EXISTS stock_opname_sessions (
        id UUID PRIMARY KEY,
        session_code VARCHAR(50) UNIQUE NOT NULL,
        title VARCHAR(180) NOT NULL,
        scope_type VARCHAR(30) DEFAULT 'CATEGORY' NOT NULL,
        category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
        zone_name VARCHAR(120),
        is_blind_count BOOLEAN DEFAULT TRUE NOT NULL,
        status VARCHAR(30) DEFAULT 'IN_PROGRESS' NOT NULL,
        notes TEXT,
        approval_threshold_snapshot JSONB DEFAULT '{"abs_qty_threshold": 10, "pct_threshold": 10, "always_require_approval": false}'::jsonb NOT NULL,
        created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        created_by_name VARCHAR(100) DEFAULT 'Admin' NOT NULL,
        submitted_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        submitted_by_name VARCHAR(100),
        submitted_at TIMESTAMPTZ,
        submit_notes TEXT,
        reviewed_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        reviewed_by_name VARCHAR(100),
        reviewed_at TIMESTAMPTZ,
        review_notes TEXT,
        committed_at TIMESTAMPTZ,
        cancelled_at TIMESTAMPTZ,
        cancel_reason TEXT,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_stock_opname_sessions_status ON stock_opname_sessions(status);
      CREATE INDEX IF NOT EXISTS idx_stock_opname_sessions_category ON stock_opname_sessions(category_id);
      CREATE INDEX IF NOT EXISTS idx_stock_opname_sessions_created ON stock_opname_sessions(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_stock_opname_sessions_code_upper
        ON stock_opname_sessions (UPPER(BTRIM(session_code)));

      CREATE TABLE IF NOT EXISTS stock_opname_items (
        id UUID PRIMARY KEY,
        session_id UUID NOT NULL REFERENCES stock_opname_sessions(id) ON DELETE CASCADE,
        product_id UUID NOT NULL REFERENCES products(id),
        variant_id UUID NOT NULL REFERENCES product_variants(id),
        system_stock_snapshot NUMERIC(12, 2) NOT NULL,
        reserved_stock_snapshot NUMERIC(12, 2) DEFAULT 0 NOT NULL,
        counted_qty_base NUMERIC(12, 2),
        count_breakdown JSONB DEFAULT '[]'::jsonb NOT NULL,
        location_note VARCHAR(120),
        variance_qty NUMERIC(12, 2),
        variance_pct NUMERIC(10, 2),
        requires_approval BOOLEAN DEFAULT FALSE NOT NULL,
        was_unverified_at_count BOOLEAN NOT NULL DEFAULT FALSE,
        stock_at_count NUMERIC(12, 2),
        commit_status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
          CONSTRAINT chk_stock_opname_items_commit_status
          CHECK (commit_status IN ('PENDING', 'COMMITTED', 'CONFLICT')),
        commit_conflict_reason TEXT,
        committed_previous_stock NUMERIC(12, 2),
        committed_stock_change NUMERIC(12, 2),
        committed_new_stock NUMERIC(12, 2),
        stock_movement_id UUID REFERENCES stock_movements(id) ON DELETE SET NULL,
        notes TEXT,
        counted_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        counted_by_name VARCHAR(100),
        counted_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
        CONSTRAINT uq_stock_opname_session_variant UNIQUE (session_id, variant_id)
      );
      CREATE INDEX IF NOT EXISTS idx_stock_opname_items_session ON stock_opname_items(session_id);
      CREATE INDEX IF NOT EXISTS idx_stock_opname_items_variant ON stock_opname_items(variant_id);
      CREATE INDEX IF NOT EXISTS idx_stock_opname_items_product ON stock_opname_items(product_id);
      CREATE INDEX IF NOT EXISTS idx_stock_opname_items_approval ON stock_opname_items(session_id, requires_approval);
    `);

    // Migrasi idempoten Issue #64: kolom auto-rebase delta & status commit per item opname
    if (!(await columnExists(client, 'stock_opname_items', 'was_unverified_at_count'))) {
      await client.query(
        'ALTER TABLE stock_opname_items ADD COLUMN was_unverified_at_count BOOLEAN NOT NULL DEFAULT FALSE;'
      );
    }
    if (!(await columnExists(client, 'stock_opname_items', 'stock_at_count'))) {
      await client.query(
        'ALTER TABLE stock_opname_items ADD COLUMN stock_at_count NUMERIC(12, 2);'
      );
      await client.query(
        `UPDATE stock_opname_items
         SET stock_at_count = system_stock_snapshot
         WHERE counted_qty_base IS NOT NULL AND stock_at_count IS NULL;`
      );
    }
    if (!(await columnExists(client, 'stock_opname_items', 'commit_status'))) {
      await client.query(`
        ALTER TABLE stock_opname_items
        ADD COLUMN commit_status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
          CONSTRAINT chk_stock_opname_items_commit_status
          CHECK (commit_status IN ('PENDING', 'COMMITTED', 'CONFLICT'));
      `);
      await client.query(
        `UPDATE stock_opname_items
         SET commit_status = 'COMMITTED'
         WHERE committed_new_stock IS NOT NULL;`
      );
    }
    if (!(await columnExists(client, 'stock_opname_items', 'commit_conflict_reason'))) {
      await client.query(
        'ALTER TABLE stock_opname_items ADD COLUMN commit_conflict_reason TEXT;'
      );
    }
    const hasCommitStatusConstraint = await client.query(`
      SELECT 1
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
      WHERE nsp.nspname = current_schema()
        AND rel.relname = 'stock_opname_items'
        AND con.contype = 'c'
        AND con.conname = 'chk_stock_opname_items_commit_status'
      LIMIT 1
    `);
    if ((hasCommitStatusConstraint.rowCount ?? 0) === 0) {
      await client.query(`
        ALTER TABLE stock_opname_items
        ADD CONSTRAINT chk_stock_opname_items_commit_status
        CHECK (commit_status IN ('PENDING', 'COMMITTED', 'CONFLICT'));
      `);
    }
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_stock_opname_items_commit_status
        ON stock_opname_items(session_id, commit_status);
    `);

    // 8h. Warehouse Locations & Variant Locations (Manajemen Lokasi Rak / Zona Gudang — Issue #18)
    await client.query(`
      CREATE TABLE IF NOT EXISTS warehouse_locations (
        id UUID PRIMARY KEY,
        code VARCHAR(60) UNIQUE NOT NULL,
        name VARCHAR(150) NOT NULL,
        location_type VARCHAR(30) DEFAULT 'RACK' NOT NULL,
        zone_group VARCHAR(100),
        description TEXT,
        is_active BOOLEAN DEFAULT TRUE NOT NULL,
        created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        created_by_name VARCHAR(100) DEFAULT 'Admin' NOT NULL,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_warehouse_locations_code_upper
        ON warehouse_locations (UPPER(BTRIM(code)));
      CREATE INDEX IF NOT EXISTS idx_warehouse_locations_active ON warehouse_locations(is_active);
      CREATE INDEX IF NOT EXISTS idx_warehouse_locations_type ON warehouse_locations(location_type);
      CREATE INDEX IF NOT EXISTS idx_warehouse_locations_zone_group ON warehouse_locations(zone_group);

      CREATE TABLE IF NOT EXISTS variant_locations (
        id UUID PRIMARY KEY,
        variant_id UUID NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
        location_id UUID NOT NULL REFERENCES warehouse_locations(id) ON DELETE CASCADE,
        is_primary BOOLEAN DEFAULT FALSE NOT NULL,
        placement_note VARCHAR(160),
        updated_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        updated_by_name VARCHAR(100) DEFAULT 'Admin' NOT NULL,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
        CONSTRAINT uq_variant_location UNIQUE (variant_id, location_id)
      );
      CREATE INDEX IF NOT EXISTS idx_variant_locations_variant ON variant_locations(variant_id);
      CREATE INDEX IF NOT EXISTS idx_variant_locations_location ON variant_locations(location_id);
      CREATE UNIQUE INDEX IF NOT EXISTS uq_variant_primary_location
        ON variant_locations (variant_id)
        WHERE is_primary = TRUE;
    `);

    // 8i. Tautan opsional stock_opname_sessions -> warehouse_locations (Issue #18 + #16, kompatibel PostgreSQL 9.5)
    if (!(await columnExists(client, 'stock_opname_sessions', 'warehouse_location_id'))) {
      await client.query(
        'ALTER TABLE stock_opname_sessions ADD COLUMN warehouse_location_id UUID REFERENCES warehouse_locations(id) ON DELETE SET NULL;'
      );
      await client.query(
        'CREATE INDEX IF NOT EXISTS idx_stock_opname_sessions_location ON stock_opname_sessions(warehouse_location_id);'
      );
    }

    // 8j. Push Notification Tokens, Preferences, Alert Logs & Multi-Operator Shift PIN (Issue #19)
    if (!(await columnExists(client, 'users', 'quick_pin_hash'))) {
      await client.query('ALTER TABLE users ADD COLUMN quick_pin_hash TEXT;');
    }
    if (!(await columnExists(client, 'users', 'quick_pin_updated_at'))) {
      await client.query('ALTER TABLE users ADD COLUMN quick_pin_updated_at TIMESTAMPTZ;');
    }
    if (!(await columnExists(client, 'users', 'quick_pin_lookup'))) {
      await client.query('ALTER TABLE users ADD COLUMN quick_pin_lookup VARCHAR(64);');
    }
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_users_quick_pin_lookup_active
        ON users(quick_pin_lookup)
        WHERE is_active = TRUE AND quick_pin_lookup IS NOT NULL;
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS user_push_tokens (
        id UUID PRIMARY KEY,
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expo_push_token VARCHAR(255) UNIQUE NOT NULL,
        platform VARCHAR(20) NOT NULL,
        device_name VARCHAR(120),
        app_version VARCHAR(30),
        is_active BOOLEAN DEFAULT TRUE NOT NULL,
        last_seen_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
        last_error TEXT,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_user_push_tokens_user ON user_push_tokens(user_id);
      CREATE INDEX IF NOT EXISTS idx_user_push_tokens_active ON user_push_tokens(is_active);

      CREATE TABLE IF NOT EXISTS user_notification_preferences (
        user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        stock_out_enabled BOOLEAN DEFAULT TRUE NOT NULL,
        stock_low_enabled BOOLEAN DEFAULT TRUE NOT NULL,
        reservation_overdue_enabled BOOLEAN DEFAULT TRUE NOT NULL,
        reservation_due_soon_enabled BOOLEAN DEFAULT TRUE NOT NULL,
        opname_approval_enabled BOOLEAN DEFAULT TRUE NOT NULL,
        quiet_hours_start VARCHAR(5) DEFAULT '21:00',
        quiet_hours_end VARCHAR(5) DEFAULT '07:00',
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
      );

      CREATE TABLE IF NOT EXISTS notification_logs (
        id UUID PRIMARY KEY,
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        category VARCHAR(40) NOT NULL,
        dedupe_key VARCHAR(160) NOT NULL,
        title VARCHAR(180) NOT NULL,
        body TEXT NOT NULL,
        deep_link VARCHAR(255),
        payload JSONB DEFAULT '{}'::jsonb NOT NULL,
        delivery_status VARCHAR(30) DEFAULT 'PENDING' NOT NULL,
        expo_ticket_id VARCHAR(120),
        error_message TEXT,
        read_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_notification_logs_user_created
        ON notification_logs(user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_notification_logs_user_unread
        ON notification_logs(user_id, read_at)
        WHERE read_at IS NULL;
      CREATE INDEX IF NOT EXISTS idx_notification_logs_dedupe
        ON notification_logs(user_id, dedupe_key, created_at DESC);
    `);

    // 8j. Media Uploads Registry (Penyimpanan Foto Bukti Muatan & Tanda Tangan Digital POD — Issue #17)
    await client.query(`
      CREATE TABLE IF NOT EXISTS media_uploads (
        id UUID PRIMARY KEY,
        purpose VARCHAR(40) NOT NULL,
        original_filename VARCHAR(255),
        storage_rel_path TEXT NOT NULL,
        mime_type VARCHAR(60) NOT NULL,
        size_bytes INT NOT NULL,
        uploaded_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_media_uploads_purpose_date
        ON media_uploads(purpose, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_media_uploads_uploader
        ON media_uploads(uploaded_by_user_id);
    `);

    // 8k. Catalog Tombstones & Delta Sync Indexes (Mode Offline-First — Issue #20, kompatibel PostgreSQL 9.5+)
    await client.query(`
      CREATE TABLE IF NOT EXISTS catalog_tombstones (
        id BIGSERIAL PRIMARY KEY,
        entity_type VARCHAR(20) NOT NULL CHECK (entity_type IN ('product', 'variant')),
        entity_id UUID NOT NULL,
        deleted_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_catalog_tombstones_deleted_at
        ON catalog_tombstones (deleted_at ASC);
      CREATE INDEX IF NOT EXISTS idx_catalog_tombstones_entity
        ON catalog_tombstones (entity_type, entity_id);

      CREATE INDEX IF NOT EXISTS idx_products_updated_at
        ON products (updated_at DESC, id ASC);
      CREATE INDEX IF NOT EXISTS idx_product_variants_updated_at
        ON product_variants (updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_variant_units_updated_at
        ON variant_units (updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_variant_locations_updated_at
        ON variant_locations (updated_at DESC);

      CREATE OR REPLACE FUNCTION record_catalog_tombstone()
      RETURNS TRIGGER AS $$
      BEGIN
        INSERT INTO catalog_tombstones (entity_type, entity_id, deleted_at)
        VALUES (TG_ARGV[0], OLD.id, CURRENT_TIMESTAMP);
        RETURN OLD;
      END;
      $$ LANGUAGE plpgsql;

      DROP TRIGGER IF EXISTS trg_products_catalog_tombstone ON products;
      CREATE TRIGGER trg_products_catalog_tombstone
        AFTER DELETE ON products
        FOR EACH ROW
        EXECUTE PROCEDURE record_catalog_tombstone('product');

      DROP TRIGGER IF EXISTS trg_product_variants_catalog_tombstone ON product_variants;
      CREATE TRIGGER trg_product_variants_catalog_tombstone
        AFTER DELETE ON product_variants
        FOR EACH ROW
        EXECUTE PROCEDURE record_catalog_tombstone('variant');

      CREATE OR REPLACE FUNCTION touch_parent_variant_updated_at()
      RETURNS TRIGGER AS $$
      BEGIN
        UPDATE product_variants SET updated_at = CURRENT_TIMESTAMP WHERE id = OLD.variant_id;
        RETURN OLD;
      END;
      $$ LANGUAGE plpgsql;

      DROP TRIGGER IF EXISTS trg_variant_units_delete_touch ON variant_units;
      CREATE TRIGGER trg_variant_units_delete_touch
        AFTER DELETE ON variant_units
        FOR EACH ROW
        EXECUTE PROCEDURE touch_parent_variant_updated_at();

      DROP TRIGGER IF EXISTS trg_variant_locations_delete_touch ON variant_locations;
      CREATE TRIGGER trg_variant_locations_delete_touch
        AFTER DELETE ON variant_locations
        FOR EACH ROW
        EXECUTE PROCEDURE touch_parent_variant_updated_at();
    `);

    // 8l. Goods Issues & Goods Issue Items (Modul Barang Keluar / Outbound Multi-Item — Issue #22)
    await client.query(`
      CREATE TABLE IF NOT EXISTS goods_issues (
        id UUID PRIMARY KEY,
        issue_code VARCHAR(40) UNIQUE NOT NULL,
        issue_type VARCHAR(30) NOT NULL DEFAULT 'SALE_MANUAL',
        status VARCHAR(20) NOT NULL DEFAULT 'COMPLETED',
        recipient_name VARCHAR(150),
        manual_invoice_no VARCHAR(100),
        vehicle_plate VARCHAR(40),
        driver_name VARCHAR(100),
        notes TEXT,
        photo_url TEXT,
        signature_url TEXT,
        external_sale_id UUID,
        external_delivery_id UUID,
        issued_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        issued_by_name VARCHAR(100) NOT NULL DEFAULT 'Admin',
        issued_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        voided_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        voided_by_name VARCHAR(100),
        voided_at TIMESTAMPTZ,
        void_reason TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_goods_issues_code_lower
        ON goods_issues (LOWER(BTRIM(issue_code)));
      CREATE INDEX IF NOT EXISTS idx_goods_issues_status_issued
        ON goods_issues (status, issued_at DESC);
      CREATE INDEX IF NOT EXISTS idx_goods_issues_type_issued
        ON goods_issues (issue_type, issued_at DESC);
      CREATE INDEX IF NOT EXISTS idx_goods_issues_invoice_lower
        ON goods_issues (LOWER(BTRIM(manual_invoice_no)))
        WHERE manual_invoice_no IS NOT NULL AND BTRIM(manual_invoice_no) <> '';

      CREATE TABLE IF NOT EXISTS goods_issue_items (
        id UUID PRIMARY KEY,
        goods_issue_id UUID NOT NULL REFERENCES goods_issues(id) ON DELETE CASCADE,
        product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
        variant_id UUID NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
        unit_name VARCHAR(50) NOT NULL,
        conversion_factor NUMERIC(12, 4) NOT NULL DEFAULT 1,
        qty_input NUMERIC(12, 2) NOT NULL,
        qty_base NUMERIC(12, 2) NOT NULL,
        stock_before NUMERIC(12, 2) NOT NULL,
        stock_after NUMERIC(12, 2) NOT NULL,
        notes TEXT,
        stock_movement_id UUID REFERENCES stock_movements(id) ON DELETE SET NULL,
        void_stock_movement_id UUID REFERENCES stock_movements(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_goods_issue_items_issue
        ON goods_issue_items (goods_issue_id);
      CREATE INDEX IF NOT EXISTS idx_goods_issue_items_variant_created
        ON goods_issue_items (variant_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_goods_issue_items_void_movement
        ON goods_issue_items (void_stock_movement_id)
        WHERE void_stock_movement_id IS NOT NULL;
    `);

    // 8m. Composite Index untuk Analisa Stock Velocity, Durasi Stok Kosong & Tren Mutasi (Issue #23)
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_stock_movements_variant_type_created
        ON stock_movements (variant_id, movement_type, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_stock_movements_created_type
        ON stock_movements (created_at DESC, movement_type);
    `);

    // 8n. Titik Lokasi Penyimpanan (Toko Utama & Multi-Gudang) & Saldo Stok per Lokasi (Issue #28)
    await client.query(`
      CREATE TABLE IF NOT EXISTS storage_sites (
        id UUID PRIMARY KEY,
        code VARCHAR(50) UNIQUE NOT NULL,
        name VARCHAR(150) NOT NULL,
        site_type VARCHAR(20) NOT NULL CHECK (site_type IN ('MAIN_STORE', 'WAREHOUSE')),
        is_default BOOLEAN NOT NULL DEFAULT FALSE,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        allow_auto_allocation BOOLEAN NOT NULL DEFAULT TRUE,
        address TEXT,
        notes TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_storage_sites_code_upper
        ON storage_sites (UPPER(BTRIM(code)));
      CREATE UNIQUE INDEX IF NOT EXISTS uq_storage_sites_single_default
        ON storage_sites (is_default)
        WHERE is_default = TRUE;
      CREATE INDEX IF NOT EXISTS idx_storage_sites_type ON storage_sites(site_type);
      CREATE INDEX IF NOT EXISTS idx_storage_sites_active ON storage_sites(is_active);

      CREATE TABLE IF NOT EXISTS site_variant_stocks (
        id UUID PRIMARY KEY,
        site_id UUID NOT NULL REFERENCES storage_sites(id) ON DELETE RESTRICT,
        variant_id UUID NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
        current_stock NUMERIC(12, 2) NOT NULL DEFAULT 0,
        reserved_stock NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (reserved_stock >= 0),
        soft_hold_stock NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (soft_hold_stock >= 0),
        is_stock_verified BOOLEAN NOT NULL DEFAULT FALSE,
        stock_verified_at TIMESTAMPTZ,
        stock_verified_by VARCHAR(100),
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT uq_site_variant_stock UNIQUE (site_id, variant_id),
        CONSTRAINT chk_site_variant_stocks_current_stock_verified
          CHECK (NOT is_stock_verified OR current_stock >= 0)
      );
      CREATE INDEX IF NOT EXISTS idx_site_variant_stocks_site ON site_variant_stocks(site_id);
      CREATE INDEX IF NOT EXISTS idx_site_variant_stocks_variant ON site_variant_stocks(variant_id);
    `);

    // Migrasi idempoten Issue #72: allow_auto_allocation pada storage_sites & tabel cart_soft_holds
    if (!(await columnExists(client, 'storage_sites', 'allow_auto_allocation'))) {
      await client.query(
        'ALTER TABLE storage_sites ADD COLUMN allow_auto_allocation BOOLEAN NOT NULL DEFAULT TRUE;'
      );
    }
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_storage_sites_auto_alloc
        ON storage_sites(is_active, allow_auto_allocation)
        WHERE is_active = TRUE AND allow_auto_allocation = TRUE;

      CREATE TABLE IF NOT EXISTS cart_soft_holds (
        id UUID PRIMARY KEY,
        cart_session_id VARCHAR(100) NOT NULL,
        user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        variant_id UUID NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
        site_id UUID NOT NULL REFERENCES storage_sites(id) ON DELETE RESTRICT,
        qty_base NUMERIC(12, 2) NOT NULL CHECK (qty_base > 0),
        status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE'
          CHECK (status IN ('ACTIVE', 'RELEASED', 'EXPIRED', 'COMMITTED')),
        expires_at TIMESTAMPTZ NOT NULL,
        released_at TIMESTAMPTZ,
        committed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_cart_soft_holds_availability
        ON cart_soft_holds(variant_id, site_id)
        WHERE status = 'ACTIVE';
      CREATE INDEX IF NOT EXISTS idx_cart_soft_holds_expires_active
        ON cart_soft_holds(expires_at)
        WHERE status = 'ACTIVE';
      CREATE INDEX IF NOT EXISTS idx_cart_soft_holds_session_active
        ON cart_soft_holds(cart_session_id)
        WHERE status = 'ACTIVE';
    `);

    // Migrasi idempoten Issue #64: status verifikasi stok (Belum Opname) & guardrail negatif bersyarat
    if (!(await columnExists(client, 'site_variant_stocks', 'is_stock_verified'))) {
      await client.query(
        'ALTER TABLE site_variant_stocks ADD COLUMN is_stock_verified BOOLEAN NOT NULL DEFAULT FALSE;'
      );
    }
    if (!(await columnExists(client, 'site_variant_stocks', 'stock_verified_at'))) {
      await client.query(
        'ALTER TABLE site_variant_stocks ADD COLUMN stock_verified_at TIMESTAMPTZ;'
      );
    }
    if (!(await columnExists(client, 'site_variant_stocks', 'stock_verified_by'))) {
      await client.query(
        'ALTER TABLE site_variant_stocks ADD COLUMN stock_verified_by VARCHAR(100);'
      );
    }
    const legacyStockConstraints = await client.query(`
      SELECT con.conname
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
      WHERE nsp.nspname = current_schema()
        AND rel.relname = 'site_variant_stocks'
        AND con.contype = 'c'
        AND pg_get_constraintdef(con.oid) ILIKE '%current_stock%'
        AND pg_get_constraintdef(con.oid) NOT ILIKE '%is_stock_verified%'
    `);
    for (const row of legacyStockConstraints.rows as Array<{ conname: string }>) {
      await client.query(
        `ALTER TABLE site_variant_stocks DROP CONSTRAINT IF EXISTS "${row.conname}"`
      );
    }
    const hasVerifiedStockConstraint = await client.query(`
      SELECT 1
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
      WHERE nsp.nspname = current_schema()
        AND rel.relname = 'site_variant_stocks'
        AND con.contype = 'c'
        AND pg_get_constraintdef(con.oid) ILIKE '%is_stock_verified%'
      LIMIT 1
    `);
    if ((hasVerifiedStockConstraint.rowCount ?? 0) === 0) {
      await client.query(`
        ALTER TABLE site_variant_stocks
        ADD CONSTRAINT chk_site_variant_stocks_current_stock_verified
        CHECK (NOT is_stock_verified OR current_stock >= 0);
      `);
    }
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_site_variant_stocks_unverified
        ON site_variant_stocks (site_id, variant_id)
        WHERE is_stock_verified = FALSE;
    `);

    // Tautan opsional warehouse_locations -> storage_sites (kompatibel PostgreSQL 9.5+)
    if (!(await columnExists(client, 'warehouse_locations', 'site_id'))) {
      await client.query(
        'ALTER TABLE warehouse_locations ADD COLUMN site_id UUID REFERENCES storage_sites(id) ON DELETE SET NULL;'
      );
      await client.query(
        'CREATE INDEX IF NOT EXISTS idx_warehouse_locations_site ON warehouse_locations(site_id);'
      );
    }

    // Seed lokasi default Toko Utama & Gudang 1 bila tabel storage_sites masih kosong
    const sitesCountRes = await client.query('SELECT COUNT(*)::int AS count FROM storage_sites');
    if (sitesCountRes.rows[0].count === 0) {
      const defaultSitesSeed = [
        {
          code: 'TOKO-UTAMA',
          name: 'Toko Utama',
          site_type: 'MAIN_STORE',
          is_default: false,
          address: null,
          notes: 'Titik display & transaksi utama toko',
        },
        {
          code: 'GUDANG-1',
          name: 'Gudang 1',
          site_type: 'WAREHOUSE',
          is_default: true,
          address: null,
          notes: 'Gudang utama penyimpan stok & operasional default',
        },
      ];
      for (const s of defaultSitesSeed) {
        await client.query(
          `INSERT INTO storage_sites (
             id, code, name, site_type, is_default, is_active, address, notes, created_at, updated_at
           ) VALUES ($1, $2, $3, $4, $5, TRUE, $6, $7, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
           ON CONFLICT (code) DO NOTHING`,
          [generateUUIDv7(), s.code, s.name, s.site_type, s.is_default, s.address, s.notes]
        );
      }
    }

    // Pastikan selalu ada tepat 1 lokasi default aktif
    let defaultSiteRes = await client.query(
      `SELECT id FROM storage_sites WHERE is_default = TRUE LIMIT 1`
    );
    if (defaultSiteRes.rowCount === 0) {
      await client.query(`
        UPDATE storage_sites
        SET is_default = TRUE, is_active = TRUE, updated_at = CURRENT_TIMESTAMP
        WHERE id = (
          SELECT id FROM storage_sites
          ORDER BY (UPPER(code) = 'GUDANG-1') DESC, is_active DESC, created_at ASC
          LIMIT 1
        )
      `);
      defaultSiteRes = await client.query(
        `SELECT id FROM storage_sites WHERE is_default = TRUE LIMIT 1`
      );
    }

    // Backfill idempoten: salin saldo product_variants yang belum tercatat di site_variant_stocks ke lokasi default
    const defaultSiteId = defaultSiteRes.rows[0]?.id as string | undefined;
    if (defaultSiteId) {
      const unmappedVariantsRes = await client.query(`
        SELECT pv.id AS variant_id,
               GREATEST(COALESCE(pv.current_stock, 0), 0) AS current_stock,
               GREATEST(COALESCE(pv.reserved_stock, 0), 0) AS reserved_stock
        FROM product_variants pv
        WHERE NOT EXISTS (
          SELECT 1 FROM site_variant_stocks svs WHERE svs.variant_id = pv.id
        )
      `);
      for (const row of unmappedVariantsRes.rows as Array<{
        variant_id: string;
        current_stock: string | number;
        reserved_stock: string | number;
      }>) {
        await client.query(
          `INSERT INTO site_variant_stocks (
             id, site_id, variant_id, current_stock, reserved_stock, soft_hold_stock, created_at, updated_at
           ) VALUES ($1, $2, $3, $4, $5, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
           ON CONFLICT (site_id, variant_id) DO NOTHING`,
          [generateUUIDv7(), defaultSiteId, row.variant_id, row.current_stock, row.reserved_stock]
        );
      }
    }

    // 8o. Tautan site_id pada tabel mutasi & dokumen stok eksisting (Issue #29, kompatibel PostgreSQL 9.5+)
    if (!(await columnExists(client, 'stock_movements', 'site_id'))) {
      await client.query(
        'ALTER TABLE stock_movements ADD COLUMN site_id UUID REFERENCES storage_sites(id) ON DELETE SET NULL;'
      );
      if (defaultSiteId) {
        await client.query('UPDATE stock_movements SET site_id = $1 WHERE site_id IS NULL;', [
          defaultSiteId,
        ]);
      }
    }
    await client.query(
      'CREATE INDEX IF NOT EXISTS idx_stock_movements_site_created ON stock_movements(site_id, created_at DESC);'
    );

    if (!(await columnExists(client, 'goods_receipts', 'site_id'))) {
      await client.query(
        'ALTER TABLE goods_receipts ADD COLUMN site_id UUID REFERENCES storage_sites(id) ON DELETE SET NULL;'
      );
      if (defaultSiteId) {
        await client.query('UPDATE goods_receipts SET site_id = $1 WHERE site_id IS NULL;', [
          defaultSiteId,
        ]);
      }
    }
    await client.query(
      'CREATE INDEX IF NOT EXISTS idx_goods_receipts_site ON goods_receipts(site_id);'
    );

    if (!(await columnExists(client, 'goods_issues', 'site_id'))) {
      await client.query(
        'ALTER TABLE goods_issues ADD COLUMN site_id UUID REFERENCES storage_sites(id) ON DELETE SET NULL;'
      );
      if (defaultSiteId) {
        await client.query('UPDATE goods_issues SET site_id = $1 WHERE site_id IS NULL;', [
          defaultSiteId,
        ]);
      }
    }
    await client.query(
      'CREATE INDEX IF NOT EXISTS idx_goods_issues_site ON goods_issues(site_id);'
    );

    if (!(await columnExists(client, 'stock_reservations', 'site_id'))) {
      await client.query(
        'ALTER TABLE stock_reservations ADD COLUMN site_id UUID REFERENCES storage_sites(id) ON DELETE SET NULL;'
      );
      if (defaultSiteId) {
        await client.query('UPDATE stock_reservations SET site_id = $1 WHERE site_id IS NULL;', [
          defaultSiteId,
        ]);
      }
    }
    await client.query(
      'CREATE INDEX IF NOT EXISTS idx_stock_reservations_site ON stock_reservations(site_id);'
    );

    if (!(await columnExists(client, 'stock_opname_sessions', 'site_id'))) {
      await client.query(
        'ALTER TABLE stock_opname_sessions ADD COLUMN site_id UUID REFERENCES storage_sites(id) ON DELETE SET NULL;'
      );
      if (defaultSiteId) {
        await client.query(
          `UPDATE stock_opname_sessions s
           SET site_id = COALESCE(
             (SELECT wl.site_id FROM warehouse_locations wl WHERE wl.id = s.warehouse_location_id),
             $1
           )
           WHERE s.site_id IS NULL;`,
          [defaultSiteId]
        );
      }
    }
    await client.query(
      'CREATE INDEX IF NOT EXISTS idx_stock_opname_sessions_site ON stock_opname_sessions(site_id);'
    );

    // 8p. Tabel transfer stok antar-lokasi (Issue #30: 1-langkah saat ini, skema siap 2-langkah)
    await client.query(`
      CREATE TABLE IF NOT EXISTS stock_transfers (
        id UUID PRIMARY KEY,
        transfer_code VARCHAR(50) NOT NULL UNIQUE,
        from_site_id UUID NOT NULL REFERENCES storage_sites(id) ON DELETE RESTRICT,
        to_site_id UUID NOT NULL REFERENCES storage_sites(id) ON DELETE RESTRICT,
        status VARCHAR(20) NOT NULL DEFAULT 'COMPLETED'
          CHECK (status IN ('IN_TRANSIT', 'COMPLETED', 'CANCELLED')),
        notes TEXT,
        sent_by UUID REFERENCES users(id) ON DELETE SET NULL,
        received_by UUID REFERENCES users(id) ON DELETE SET NULL,
        receive_notes TEXT,
        sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        received_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT chk_stock_transfers_distinct_sites CHECK (from_site_id <> to_site_id)
      );
    `);

    if (!(await columnExists(client, 'stock_transfers', 'status'))) {
      await client.query(`
        ALTER TABLE stock_transfers
        ADD COLUMN status VARCHAR(20) NOT NULL DEFAULT 'COMPLETED'
          CHECK (status IN ('IN_TRANSIT', 'COMPLETED', 'CANCELLED'));
      `);
    }
    if (!(await columnExists(client, 'stock_transfers', 'sent_by'))) {
      await client.query(
        'ALTER TABLE stock_transfers ADD COLUMN sent_by UUID REFERENCES users(id) ON DELETE SET NULL;'
      );
      if (await columnExists(client, 'stock_transfers', 'transferred_by_user_id')) {
        await client.query(
          'UPDATE stock_transfers SET sent_by = transferred_by_user_id WHERE sent_by IS NULL;'
        );
      }
    }
    if (!(await columnExists(client, 'stock_transfers', 'received_by'))) {
      await client.query(
        'ALTER TABLE stock_transfers ADD COLUMN received_by UUID REFERENCES users(id) ON DELETE SET NULL;'
      );
      await client.query(
        "UPDATE stock_transfers SET received_by = sent_by WHERE status = 'COMPLETED' AND received_by IS NULL;"
      );
    }
    if (!(await columnExists(client, 'stock_transfers', 'receive_notes'))) {
      await client.query('ALTER TABLE stock_transfers ADD COLUMN receive_notes TEXT;');
    }
    if (!(await columnExists(client, 'stock_transfers', 'sent_at'))) {
      await client.query(
        'ALTER TABLE stock_transfers ADD COLUMN sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW();'
      );
      if (await columnExists(client, 'stock_transfers', 'transferred_at')) {
        await client.query(
          'UPDATE stock_transfers SET sent_at = COALESCE(transferred_at, created_at, NOW());'
        );
      }
    }
    if (!(await columnExists(client, 'stock_transfers', 'received_at'))) {
      await client.query('ALTER TABLE stock_transfers ADD COLUMN received_at TIMESTAMPTZ;');
      if (await columnExists(client, 'stock_transfers', 'transferred_at')) {
        await client.query(
          "UPDATE stock_transfers SET received_at = COALESCE(transferred_at, sent_at) WHERE status = 'COMPLETED' AND received_at IS NULL;"
        );
      }
    }
    if (!(await columnExists(client, 'stock_transfers', 'updated_at'))) {
      await client.query(
        'ALTER TABLE stock_transfers ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();'
      );
    }
    if (await columnExists(client, 'stock_transfers', 'transferred_by_name')) {
      await client.query(
        'ALTER TABLE stock_transfers ALTER COLUMN transferred_by_name DROP NOT NULL;'
      );
    }
    if (await columnExists(client, 'stock_transfers', 'transferred_at')) {
      await client.query(
        'ALTER TABLE stock_transfers ALTER COLUMN transferred_at DROP NOT NULL;'
      );
    }

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_stock_transfers_status ON stock_transfers(status);
      CREATE INDEX IF NOT EXISTS idx_stock_transfers_from_site ON stock_transfers(from_site_id, sent_at DESC);
      CREATE INDEX IF NOT EXISTS idx_stock_transfers_to_site ON stock_transfers(to_site_id, sent_at DESC);
      CREATE INDEX IF NOT EXISTS idx_stock_transfers_sent_at ON stock_transfers(sent_at DESC);

      CREATE TABLE IF NOT EXISTS stock_transfer_items (
        id UUID PRIMARY KEY,
        transfer_id UUID NOT NULL REFERENCES stock_transfers(id) ON DELETE CASCADE,
        variant_id UUID NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
        unit_name VARCHAR(50) NOT NULL,
        conversion_factor NUMERIC(18, 6) NOT NULL DEFAULT 1,
        qty_unit NUMERIC(18, 6) NOT NULL CHECK (qty_unit > 0),
        qty_base NUMERIC(18, 6) NOT NULL CHECK (qty_base > 0),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    if (!(await columnExists(client, 'stock_transfer_items', 'qty_unit'))) {
      if (await columnExists(client, 'stock_transfer_items', 'qty_input')) {
        await client.query(
          'ALTER TABLE stock_transfer_items RENAME COLUMN qty_input TO qty_unit;'
        );
      } else {
        await client.query(
          'ALTER TABLE stock_transfer_items ADD COLUMN qty_unit NUMERIC(18, 6) NOT NULL DEFAULT 1 CHECK (qty_unit > 0);'
        );
      }
    }
    if (await columnExists(client, 'stock_transfer_items', 'product_id')) {
      await client.query(
        'ALTER TABLE stock_transfer_items ALTER COLUMN product_id DROP NOT NULL;'
      );
    }

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_stock_transfer_items_transfer ON stock_transfer_items(transfer_id);
      CREATE INDEX IF NOT EXISTS idx_stock_transfer_items_variant ON stock_transfer_items(variant_id);
    `);

    // 8q. Nota Pesanan Pelayanan (P-...), Soft-Hold Auto-Expire & Tiket Ambil Gudang (PKP-...) (Issue #33)
    await client.query(`
      CREATE TABLE IF NOT EXISTS service_orders (
        id UUID PRIMARY KEY,
        queue_code VARCHAR(30) NOT NULL,
        queue_date DATE NOT NULL DEFAULT ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date),
        customer_name VARCHAR(150),
        customer_phone VARCHAR(50),
        status VARCHAR(25) NOT NULL DEFAULT 'WAITING_CASHIER'
          CHECK (status IN ('WAITING_CASHIER', 'CONFIRMED', 'CANCELLED', 'EXPIRED')),
        fulfillment_mode VARCHAR(25)
          CHECK (fulfillment_mode IN ('PICKUP_NOW', 'RESERVATION')),
        expires_at TIMESTAMPTZ NOT NULL,
        notes TEXT,
        cancel_reason TEXT,
        reservation_refs JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_by UUID REFERENCES users(id) ON DELETE SET NULL,
        confirmed_by UUID REFERENCES users(id) ON DELETE SET NULL,
        confirmed_at TIMESTAMPTZ,
        cancelled_by UUID REFERENCES users(id) ON DELETE SET NULL,
        cancelled_at TIMESTAMPTZ,
        expired_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT uq_service_orders_daily_queue_code UNIQUE (queue_date, queue_code)
      );
      CREATE INDEX IF NOT EXISTS idx_service_orders_status_expires
        ON service_orders(status, expires_at);
      CREATE INDEX IF NOT EXISTS idx_service_orders_queue_date_created
        ON service_orders(queue_date DESC, created_at DESC);

      CREATE TABLE IF NOT EXISTS service_order_items (
        id UUID PRIMARY KEY,
        order_id UUID NOT NULL REFERENCES service_orders(id) ON DELETE CASCADE,
        variant_id UUID NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
        fulfillment_site_id UUID NOT NULL REFERENCES storage_sites(id) ON DELETE RESTRICT,
        unit_name VARCHAR(50) NOT NULL,
        conversion_factor NUMERIC(18, 6) NOT NULL DEFAULT 1,
        qty_unit NUMERIC(18, 6) NOT NULL CHECK (qty_unit > 0),
        qty_base NUMERIC(12, 2) NOT NULL CHECK (qty_base > 0),
        notes TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_service_order_items_order
        ON service_order_items(order_id);
      CREATE INDEX IF NOT EXISTS idx_service_order_items_variant_site
        ON service_order_items(variant_id, fulfillment_site_id);

      CREATE TABLE IF NOT EXISTS warehouse_pickup_tickets (
        id UUID PRIMARY KEY,
        ticket_code VARCHAR(50) NOT NULL UNIQUE,
        order_id UUID NOT NULL REFERENCES service_orders(id) ON DELETE RESTRICT,
        site_id UUID NOT NULL REFERENCES storage_sites(id) ON DELETE RESTRICT,
        status VARCHAR(25) NOT NULL DEFAULT 'PENDING_PICKUP'
          CONSTRAINT chk_warehouse_pickup_tickets_status
          CHECK (status IN ('PENDING_PICKUP', 'PARTIAL_PICKUP', 'COMPLETED', 'CANCELLED')),
        items JSONB NOT NULL DEFAULT '[]'::jsonb,
        notes TEXT,
        receiver_name VARCHAR(150),
        photo_url TEXT,
        picked_up_at TIMESTAMPTZ,
        handed_by UUID REFERENCES users(id) ON DELETE SET NULL,
        converted_reservation_id UUID REFERENCES stock_reservations(id) ON DELETE SET NULL,
        converted_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      ALTER TABLE warehouse_pickup_tickets
        ADD COLUMN IF NOT EXISTS receiver_name VARCHAR(150);
      ALTER TABLE warehouse_pickup_tickets
        ADD COLUMN IF NOT EXISTS photo_url TEXT;
    `);

    // Migrasi idempoten Issue #53: kolom konversi EOD & status PARTIAL_PICKUP pada warehouse_pickup_tickets
    if (!(await columnExists(client, 'warehouse_pickup_tickets', 'converted_reservation_id'))) {
      await client.query(
        'ALTER TABLE warehouse_pickup_tickets ADD COLUMN converted_reservation_id UUID REFERENCES stock_reservations(id) ON DELETE SET NULL;'
      );
    }
    if (!(await columnExists(client, 'warehouse_pickup_tickets', 'converted_at'))) {
      await client.query(
        'ALTER TABLE warehouse_pickup_tickets ADD COLUMN converted_at TIMESTAMPTZ;'
      );
    }

    const legacyTicketStatusConstraints = await client.query(`
      SELECT con.conname
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
      WHERE nsp.nspname = current_schema()
        AND rel.relname = 'warehouse_pickup_tickets'
        AND con.contype = 'c'
        AND pg_get_constraintdef(con.oid) ILIKE '%status%'
        AND pg_get_constraintdef(con.oid) NOT ILIKE '%PARTIAL_PICKUP%'
    `);
    for (const row of legacyTicketStatusConstraints.rows as Array<{ conname: string }>) {
      await client.query(
        `ALTER TABLE warehouse_pickup_tickets DROP CONSTRAINT IF EXISTS "${row.conname}"`
      );
    }

    const hasPartialPickupConstraint = await client.query(`
      SELECT 1
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
      WHERE nsp.nspname = current_schema()
        AND rel.relname = 'warehouse_pickup_tickets'
        AND con.contype = 'c'
        AND pg_get_constraintdef(con.oid) ILIKE '%PARTIAL_PICKUP%'
      LIMIT 1
    `);
    if ((hasPartialPickupConstraint.rowCount ?? 0) === 0) {
      await client.query(`
        ALTER TABLE warehouse_pickup_tickets
        ADD CONSTRAINT chk_warehouse_pickup_tickets_status
        CHECK (status IN ('PENDING_PICKUP', 'PARTIAL_PICKUP', 'COMPLETED', 'CANCELLED'))
      `);
    }

    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_warehouse_pickup_tickets_code_upper
        ON warehouse_pickup_tickets (UPPER(BTRIM(ticket_code)));
      CREATE INDEX IF NOT EXISTS idx_warehouse_pickup_tickets_order
        ON warehouse_pickup_tickets(order_id);
      CREATE INDEX IF NOT EXISTS idx_warehouse_pickup_tickets_site_status
        ON warehouse_pickup_tickets(site_id, status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_warehouse_pickup_tickets_active_eod
        ON warehouse_pickup_tickets(status, created_at ASC)
        WHERE status IN ('PENDING_PICKUP', 'PARTIAL_PICKUP');
      CREATE INDEX IF NOT EXISTS idx_warehouse_pickup_tickets_converted_res
        ON warehouse_pickup_tickets(converted_reservation_id)
        WHERE converted_reservation_id IS NOT NULL;

      CREATE TABLE IF NOT EXISTS warehouse_pickup_handovers (
        id UUID PRIMARY KEY,
        ticket_id UUID NOT NULL REFERENCES warehouse_pickup_tickets(id) ON DELETE CASCADE,
        trip_number INT NOT NULL CHECK (trip_number >= 1),
        receiver_name VARCHAR(150),
        photo_url TEXT,
        notes TEXT,
        handed_by UUID REFERENCES users(id) ON DELETE SET NULL,
        handed_by_name VARCHAR(100),
        handed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT uq_warehouse_pickup_handovers_ticket_trip UNIQUE (ticket_id, trip_number)
      );
      CREATE INDEX IF NOT EXISTS idx_warehouse_pickup_handovers_handed_at
        ON warehouse_pickup_handovers(handed_at DESC);

      CREATE TABLE IF NOT EXISTS warehouse_pickup_handover_items (
        id UUID PRIMARY KEY,
        handover_id UUID NOT NULL REFERENCES warehouse_pickup_handovers(id) ON DELETE CASCADE,
        order_item_id UUID NOT NULL REFERENCES service_order_items(id) ON DELETE CASCADE,
        variant_id UUID NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
        unit_name VARCHAR(50) NOT NULL,
        conversion_factor NUMERIC(18, 6) NOT NULL DEFAULT 1,
        qty_unit NUMERIC(18, 6) NOT NULL CHECK (qty_unit > 0),
        qty_base NUMERIC(12, 2) NOT NULL CHECK (qty_base > 0),
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT uq_warehouse_pickup_handover_items_order_item UNIQUE (handover_id, order_item_id)
      );
      CREATE INDEX IF NOT EXISTS idx_warehouse_pickup_handover_items_order_item
        ON warehouse_pickup_handover_items(order_item_id);
      CREATE INDEX IF NOT EXISTS idx_warehouse_pickup_handover_items_variant
        ON warehouse_pickup_handover_items(variant_id);
    `);

    // 8r. Kupon Pengambilan Titipan Gudang (KPT-YYYYMMDD-XXXX) (Issue #42)
    await client.query(`
      CREATE TABLE IF NOT EXISTS reservation_pickup_coupons (
        id UUID PRIMARY KEY,
        coupon_code VARCHAR(50) NOT NULL UNIQUE,
        reservation_id UUID NOT NULL REFERENCES stock_reservations(id) ON DELETE CASCADE,
        site_id UUID NOT NULL REFERENCES storage_sites(id) ON DELETE RESTRICT,
        status VARCHAR(25) NOT NULL DEFAULT 'PENDING_PICKUP'
          CHECK (status IN ('PENDING_PICKUP', 'COMPLETED', 'EXPIRED', 'CANCELLED')),
        receiver_name VARCHAR(150) NOT NULL,
        vehicle_plate VARCHAR(50),
        notes TEXT,
        expires_at TIMESTAMPTZ NOT NULL,
        issued_by UUID REFERENCES users(id) ON DELETE SET NULL,
        issued_by_name VARCHAR(100) NOT NULL DEFAULT 'Kasir',
        handed_by UUID REFERENCES users(id) ON DELETE SET NULL,
        handed_by_name VARCHAR(100),
        picked_up_at TIMESTAMPTZ,
        pickup_log_id UUID REFERENCES stock_reservation_pickups(id) ON DELETE SET NULL,
        photo_url TEXT,
        signature_url TEXT,
        cancel_reason TEXT,
        cancelled_by UUID REFERENCES users(id) ON DELETE SET NULL,
        cancelled_by_name VARCHAR(100),
        cancelled_at TIMESTAMPTZ,
        expired_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_reservation_pickup_coupons_code_upper
        ON reservation_pickup_coupons (UPPER(BTRIM(coupon_code)));
      CREATE INDEX IF NOT EXISTS idx_reservation_coupons_status_expires
        ON reservation_pickup_coupons(status, expires_at);
      CREATE INDEX IF NOT EXISTS idx_reservation_coupons_site_status
        ON reservation_pickup_coupons(site_id, status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_reservation_coupons_reservation
        ON reservation_pickup_coupons(reservation_id, status);

      CREATE TABLE IF NOT EXISTS reservation_pickup_coupon_items (
        id UUID PRIMARY KEY,
        coupon_id UUID NOT NULL REFERENCES reservation_pickup_coupons(id) ON DELETE CASCADE,
        reservation_item_id UUID NOT NULL REFERENCES stock_reservation_items(id) ON DELETE CASCADE,
        product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
        variant_id UUID NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
        unit_name VARCHAR(50) NOT NULL,
        conversion_factor NUMERIC(12, 4) NOT NULL DEFAULT 1,
        qty_coupon_base NUMERIC(12, 2) NOT NULL CHECK (qty_coupon_base > 0),
        qty_actual_loaded_base NUMERIC(12, 2)
          CHECK (qty_actual_loaded_base IS NULL OR (qty_actual_loaded_base >= 0 AND qty_actual_loaded_base <= qty_coupon_base)),
        notes TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT uq_reservation_coupon_item UNIQUE (coupon_id, reservation_item_id)
      );
      CREATE INDEX IF NOT EXISTS idx_reservation_coupon_items_coupon
        ON reservation_pickup_coupon_items(coupon_id);
      CREATE INDEX IF NOT EXISTS idx_reservation_coupon_items_res_item
        ON reservation_pickup_coupon_items(reservation_item_id);
    `);

    // 8s. Feature Flags (toggle fitur operasional secara remote — Issue #48)
    await client.query(`
      CREATE TABLE IF NOT EXISTS feature_flags (
        key VARCHAR(100) PRIMARY KEY,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        message TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_by UUID REFERENCES users(id) ON DELETE SET NULL
      );
    `);
    for (const key of FEATURE_FLAG_KEYS) {
      await client.query(
        `INSERT INTO feature_flags (key, enabled)
         VALUES ($1, $2)
         ON CONFLICT (key) DO NOTHING`,
        [key, DEFAULT_FEATURE_FLAGS[key]]
      );
    }

    // 8t. Import Data Batches & Snapshot Rollback (batas rollback 30 menit)
    await client.query(`
      CREATE TABLE IF NOT EXISTS import_batches (
        id UUID PRIMARY KEY,
        entity VARCHAR(30) NOT NULL CHECK (entity IN ('products', 'suppliers', 'categories', 'brands')),
        mode VARCHAR(20) NOT NULL CHECK (mode IN ('skip', 'upsert')),
        file_name VARCHAR(255),
        status VARCHAR(20) NOT NULL DEFAULT 'committed' CHECK (status IN ('committed', 'rolled_back')),
        summary JSONB NOT NULL,
        user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        created_by VARCHAR(100) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        expires_at TIMESTAMPTZ NOT NULL DEFAULT (CURRENT_TIMESTAMP + INTERVAL '30 minutes'),
        rolled_back_at TIMESTAMPTZ,
        rolled_back_by VARCHAR(100),
        rolled_back_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        rollback_summary JSONB,
        snapshots_purged_at TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS idx_import_batches_created_at
        ON import_batches(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_import_batches_entity_created_at
        ON import_batches(entity, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_import_batches_unpurged_expires
        ON import_batches(expires_at)
        WHERE snapshots_purged_at IS NULL;

      CREATE TABLE IF NOT EXISTS import_batch_items (
        id BIGSERIAL PRIMARY KEY,
        batch_id UUID NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        table_name VARCHAR(40) NOT NULL,
        record_id UUID NOT NULL,
        action VARCHAR(20) NOT NULL CHECK (action IN ('create', 'update', 'auto_create')),
        identifier VARCHAR(255),
        label VARCHAR(255),
        before_data JSONB,
        after_data JSONB,
        CONSTRAINT uq_import_batch_items_seq UNIQUE (batch_id, seq)
      );
      CREATE INDEX IF NOT EXISTS idx_import_batch_items_batch_seq_desc
        ON import_batch_items(batch_id, seq DESC);
    `);

    // 9. Bootstrap akun Owner awal jika tabel users masih kosong
    await ensureBootstrapOwner(client);

    await client.query('COMMIT');

    // 10. Sinkronisasi cache in-memory peran & hak akses (Dynamic RBAC)
    await syncRolesCacheFromDb();

    console.log('✅ Toko Bangunan database schema created successfully!');
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ Failed to initialize database schema:', error);
    throw error;
  } finally {
    client.release();
  }
}

// Run if called directly
if (process.argv[1]?.includes('init.ts') || process.argv[1]?.includes('init.js')) {
  initializeDatabase()
    .then(() => pool.end())
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
