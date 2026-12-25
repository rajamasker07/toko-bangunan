export const DEFAULT_USER_ROLES = ['owner', 'admin', 'gudang', 'kasir', 'pelayanan'] as const;
export const USER_ROLES = DEFAULT_USER_ROLES;
export const ROLE_ORDER = DEFAULT_USER_ROLES;
export type DefaultUserRole = (typeof DEFAULT_USER_ROLES)[number];
export type UserRole = DefaultUserRole | (string & {});

export type Permission =
  | 'dashboard:read'
  | 'products:read'
  | 'products:create'
  | 'products:update'
  | 'products:delete'
  | 'products:view_buy_price'
  | 'pricing:write'
  | 'pricing:analytics'
  | 'pricing:threshold'
  | 'master:read'
  | 'suppliers:read'
  | 'master:write'
  | 'master:delete'
  | 'stock:read'
  | 'stock:adjust'
  | 'reservations:read'
  | 'reservations:create'
  | 'reservations:pickup'
  | 'reservations:cancel'
  | 'orders:read'
  | 'orders:create'
  | 'orders:confirm'
  | 'orders:cancel'
  | 'transfers:create'
  | 'transfers:receive'
  | 'users:read'
  | 'users:manage'
  | 'users:delete'
  | 'roles:manage'
  | 'data:import'
  | 'data:export'
  | 'reports:read'
  | 'logs:read'
  | 'logs:manage';

export const ALL_PERMISSIONS: readonly Permission[] = [
  'dashboard:read',
  'products:read',
  'products:create',
  'products:update',
  'products:delete',
  'products:view_buy_price',
  'pricing:write',
  'pricing:analytics',
  'pricing:threshold',
  'master:read',
  'suppliers:read',
  'master:write',
  'master:delete',
  'stock:read',
  'stock:adjust',
  'reservations:read',
  'reservations:create',
  'reservations:pickup',
  'reservations:cancel',
  'orders:read',
  'orders:create',
  'orders:confirm',
  'orders:cancel',
  'transfers:create',
  'transfers:receive',
  'users:read',
  'users:manage',
  'users:delete',
  'roles:manage',
  'data:import',
  'data:export',
  'reports:read',
  'logs:read',
  'logs:manage',
] as const;

export type BadgeColor =
  | 'purple'
  | 'blue'
  | 'amber'
  | 'emerald'
  | 'rose'
  | 'indigo'
  | 'cyan'
  | 'slate';

export interface RoleDefinition {
  id: string;
  code: string;
  name: string;
  short_name: string;
  description?: string | null;
  badge_color: string;
  hierarchy_level: number;
  is_system: boolean;
  permissions: Permission[];
  user_count?: number;
  created_at?: string;
  updated_at?: string;
}

export interface PermissionCatalogItem {
  id: Permission;
  label: string;
  description: string;
  module: string;
}

export interface PermissionGroup {
  module: string;
  permissions: PermissionCatalogItem[];
}

export const ROLE_RANK: Record<string, number> = {
  owner: 100,
  admin: 80,
  gudang: 50,
  kasir: 30,
  pelayanan: 25,
};

export const DEFAULT_ROLE_PERMISSIONS: Record<string, readonly Permission[]> = {
  owner: ALL_PERMISSIONS,
  admin: ALL_PERMISSIONS.filter((p) => p !== 'users:delete'),
  gudang: [
    'dashboard:read',
    'products:read',
    'products:create',
    'products:update',
    'master:read',
    'suppliers:read',
    'stock:read',
    'stock:adjust',
    'reservations:read',
    'reservations:pickup',
    'orders:read',
    'transfers:create',
    'transfers:receive',
  ],
  kasir: [
    'dashboard:read',
    'products:read',
    'master:read',
    'stock:read',
    'reservations:read',
    'reservations:create',
    'reservations:pickup',
    'reservations:cancel',
    'orders:read',
    'orders:create',
    'orders:confirm',
    'orders:cancel',
  ],
  pelayanan: [
    'products:read',
    'master:read',
    'stock:read',
    'orders:read',
    'orders:create',
    'orders:cancel',
  ],
};

export const ROLE_PERMISSIONS = DEFAULT_ROLE_PERMISSIONS;

export const PERMISSION_CATALOG: PermissionCatalogItem[] = [
  {
    id: 'dashboard:read',
    label: 'Lihat Dashboard',
    description: 'Melihat ringkasan metrik toko, omset penjualan, dan grafik analitik',
    module: 'Dashboard',
  },
  {
    id: 'products:read',
    label: 'Lihat Katalog Produk',
    description: 'Melihat daftar produk, stok gudang, dan harga jual produk',
    module: 'Produk & Variasi',
  },
  {
    id: 'products:create',
    label: 'Tambah Produk',
    description: 'Menambahkan produk dan variasi baru ke katalog toko',
    module: 'Produk & Variasi',
  },
  {
    id: 'products:update',
    label: 'Ubah Data Produk',
    description: 'Mengubah nama produk, kategori, merek, dan spesifikasi varian',
    module: 'Produk & Variasi',
  },
  {
    id: 'products:delete',
    label: 'Hapus Produk',
    description: 'Menghapus produk dan varian dari katalog toko',
    module: 'Produk & Variasi',
  },
  {
    id: 'products:view_buy_price',
    label: 'Lihat Harga Modal / Beli',
    description: 'Melihat harga pokok pembelian (HPP) / harga beli produk dari supplier',
    module: 'Produk & Variasi',
  },
  {
    id: 'pricing:write',
    label: 'Kelola Harga Bertingkat',
    description: 'Menambah, mengubah, dan menghapus harga jual satuan bertingkat (multi-satuan)',
    module: 'Harga & Satuan',
  },
  {
    id: 'pricing:analytics',
    label: 'Lihat Analitik & Margin Harga',
    description:
      'Melihat histori perubahan harga modal/jual, grafik tren, alert margin, dan inflasi supplier',
    module: 'Harga & Satuan',
  },
  {
    id: 'pricing:threshold',
    label: 'Atur Ambang Batas Margin',
    description: 'Mengatur persentase ambang batas peringatan margin tipis/kritis untuk operasional toko',
    module: 'Harga & Satuan',
  },
  {
    id: 'master:read',
    label: 'Lihat Master Data',
    description: 'Melihat daftar satuan ukuran, kategori material, dan merek produk',
    module: 'Master Data',
  },
  {
    id: 'master:write',
    label: 'Kelola Master Data',
    description: 'Menambah dan mengubah satuan ukuran, kategori, dan merek produk',
    module: 'Master Data',
  },
  {
    id: 'master:delete',
    label: 'Hapus Master Data',
    description: 'Menghapus satuan ukuran, kategori, dan merek produk',
    module: 'Master Data',
  },
  {
    id: 'suppliers:read',
    label: 'Lihat Supplier & Sales',
    description: 'Melihat data kontak distributor, pemasok, dan tim sales supplier',
    module: 'Pemasok (Supplier)',
  },
  {
    id: 'stock:read',
    label: 'Lihat Mutasi Stok',
    description: 'Melihat buku kartu stok dan riwayat seluruh mutasi persediaan',
    module: 'Manajemen Stok',
  },
  {
    id: 'stock:adjust',
    label: 'Penyesuaian Stok (Opname)',
    description: 'Melakukan stock opname fisik dan koreksi penyesuaian jumlah stok',
    module: 'Manajemen Stok',
  },
  {
    id: 'reservations:read',
    label: 'Lihat Reservasi Titip Barang',
    description: 'Melihat daftar nota titip barang, status pengambilan, dan alert jatuh tempo',
    module: 'Titip Barang (Reservasi)',
  },
  {
    id: 'reservations:create',
    label: 'Buat Nota Reservasi',
    description: 'Membuat pesanan titipan simpan stok untuk pelanggan dengan batas tempo',
    module: 'Titip Barang (Reservasi)',
  },
  {
    id: 'reservations:pickup',
    label: 'Proses Pengambilan Titipan',
    description: 'Menyerahkan barang bertahap/penuh dan memperpanjang batas tempo titipan',
    module: 'Titip Barang (Reservasi)',
  },
  {
    id: 'reservations:cancel',
    label: 'Batal & Selesaikan Sisa',
    description: 'Membatalkan nota reservasi atau menyelesaikan sebagian serta melepas sisa stok',
    module: 'Titip Barang (Reservasi)',
  },
  {
    id: 'orders:read',
    label: 'Lihat Nota Pesanan Pelayanan',
    description: 'Melihat antrean dan detail nota pesanan pelayanan beserta lokasi pengambilan barang',
    module: 'Pesanan Pelayanan & Kasir',
  },
  {
    id: 'orders:create',
    label: 'Buat Nota Pesanan Pelayanan',
    description: 'Membuat nota pesanan pelanggan dari pramuniaga/pelayanan untuk dikirim ke kasir',
    module: 'Pesanan Pelayanan & Kasir',
  },
  {
    id: 'orders:confirm',
    label: 'Konfirmasi & Finalisasi Nota di Kasir',
    description: 'Mengonfirmasi nota pesanan pelayanan di kasir, memotong stok toko, atau menerbitkan tiket ambil gudang',
    module: 'Pesanan Pelayanan & Kasir',
  },
  {
    id: 'orders:cancel',
    label: 'Batalkan Nota Pesanan Pelayanan',
    description: 'Membatalkan nota pesanan yang belum difinalisasi dan melepaskan soft-hold stok',
    module: 'Pesanan Pelayanan & Kasir',
  },
  {
    id: 'transfers:create',
    label: 'Buat & Kirim Transfer Stok Antar-Lokasi',
    description: 'Membuat dokumen pemindahan stok antar Toko Utama dan Gudang serta mengirim muatan',
    module: 'Transfer Stok Antar-Lokasi',
  },
  {
    id: 'transfers:receive',
    label: 'Verifikasi & Terima Transfer Stok Antar-Lokasi',
    description: 'Memeriksa dan menyetujui penerimaan transfer stok yang masuk ke lokasi tujuan',
    module: 'Transfer Stok Antar-Lokasi',
  },
  {
    id: 'users:read',
    label: 'Lihat Daftar Pengguna',
    description: 'Melihat daftar staf dan akun pengguna sistem',
    module: 'Akun Pengguna',
  },
  {
    id: 'users:manage',
    label: 'Kelola Pengguna',
    description: 'Menambah akun, mengubah data, reset password, dan aktivasi akun bawahan',
    module: 'Akun Pengguna',
  },
  {
    id: 'users:delete',
    label: 'Hapus Akun Pengguna',
    description: 'Menghapus akun staf dari sistem (khusus Owner)',
    module: 'Akun Pengguna',
  },
  {
    id: 'roles:manage',
    label: 'Kelola Peran & Hak Akses (RBAC)',
    description: 'Membuat, mengubah, dan menghapus peran serta konfigurasi hak akses pengguna',
    module: 'Peran & Hak Akses',
  },
  {
    id: 'data:import',
    label: 'Import Data Massal (Excel / CSV)',
    description:
      'Mengunduh template, memvalidasi pratinjau, dan mengimpor data produk, supplier, kategori, serta merek secara massal',
    module: 'Import & Export Data',
  },
  {
    id: 'data:export',
    label: 'Export Data & Backup Database',
    description:
      'Mengekspor data master, transaksi mutasi, faktur, nota titipan ke Excel/CSV, serta mencadangkan (backup) dan memulihkan (restore) database PostgreSQL',
    module: 'Import & Export Data',
  },
  {
    id: 'reports:read',
    label: 'Lihat Laporan Operasional Gudang',
    description:
      'Melihat dan mengekspor laporan operasional gudang (rekap barang masuk/keluar, kartu stok, selisih opname, aging titipan/PKP/KPT)',
    module: 'Laporan',
  },
  {
    id: 'logs:read',
    label: 'Lihat Log Sistem & Aktivitas',
    description:
      'Melihat riwayat log server, request HTTP, database, dan peringatan error untuk monitoring & debugging',
    module: 'Sistem & Log',
  },
  {
    id: 'logs:manage',
    label: 'Kelola & Unduh Log Sistem',
    description:
      'Mengunduh file log fisik server, merotasi log file, dan membersihkan buffer log memori',
    module: 'Sistem & Log',
  },
];

export function getPermissionGroups(): PermissionGroup[] {
  const groupMap = new Map<string, PermissionCatalogItem[]>();
  for (const item of PERMISSION_CATALOG) {
    const list = groupMap.get(item.module) ?? [];
    list.push(item);
    groupMap.set(item.module, list);
  }

  return Array.from(groupMap.entries()).map(([module, permissions]) => ({
    module,
    permissions,
  }));
}

export interface ResolvePermissionsOptions {
  fallbackOnEmpty?: boolean;
}

export function getRoleLevel(
  role: string | null | undefined,
  rolesList?: readonly RoleDefinition[]
): number {
  const normalized = String(role || '').trim().toLowerCase();
  if (!normalized) return 0;
  if (normalized === 'owner') return 100;
  if (rolesList && rolesList.length > 0) {
    const found = rolesList.find((r) => String(r.code).trim().toLowerCase() === normalized);
    if (found && typeof found.hierarchy_level === 'number') {
      return found.hierarchy_level;
    }
  }
  return ROLE_RANK[normalized] ?? 10;
}

export function resolvePermissions(
  permissions: readonly Permission[] | null | undefined,
  role?: UserRole | null,
  options?: ResolvePermissionsOptions
): readonly Permission[] {
  if (!role) return [];
  const normalized = String(role).trim().toLowerCase();
  if (normalized === 'owner') {
    return ALL_PERMISSIONS;
  }
  if (Array.isArray(permissions) && permissions.length > 0) {
    return permissions;
  }
  if (options?.fallbackOnEmpty) {
    return DEFAULT_ROLE_PERMISSIONS[normalized] ?? [];
  }
  return [];
}

export function hasPermission(
  permissions: readonly Permission[] | null | undefined,
  role: UserRole | null | undefined,
  permission: Permission,
  options?: ResolvePermissionsOptions
): boolean {
  if (!role) return false;
  if (String(role).trim().toLowerCase() === 'owner') return true;
  return resolvePermissions(permissions, role, options).includes(permission);
}

export function hasAnyPermission(
  permissions: readonly Permission[] | null | undefined,
  role: UserRole | null | undefined,
  required: readonly Permission[],
  options?: ResolvePermissionsOptions
): boolean {
  if (!role) return false;
  if (String(role).trim().toLowerCase() === 'owner') return true;
  const effective = resolvePermissions(permissions, role, options);
  return required.some((perm) => effective.includes(perm));
}

export function canManageTargetRole(
  actorRole: UserRole | null | undefined,
  targetRole: UserRole,
  rolesList?: readonly RoleDefinition[]
): boolean {
  if (!actorRole) return false;
  const actorNorm = String(actorRole).trim().toLowerCase();
  const targetNorm = String(targetRole).trim().toLowerCase();
  if (actorNorm === 'owner') return true;

  if (rolesList && rolesList.length > 0) {
    const actorDef = rolesList.find((r) => String(r.code).trim().toLowerCase() === actorNorm);
    const targetDef = rolesList.find((r) => String(r.code).trim().toLowerCase() === targetNorm);
    if (actorDef && targetDef) {
      return actorDef.hierarchy_level > targetDef.hierarchy_level;
    }
  }

  const actorLevel = getRoleLevel(actorNorm, rolesList);
  const targetLevel = getRoleLevel(targetNorm, rolesList);
  return actorLevel > targetLevel;
}

export function getAssignableRoles(
  actorRole: UserRole | null | undefined,
  rolesList?: readonly RoleDefinition[]
): UserRole[] {
  if (!actorRole) return [];
  const actorNorm = String(actorRole).trim().toLowerCase();

  if (rolesList && rolesList.length > 0) {
    if (actorNorm === 'owner') {
      return [...rolesList]
        .sort((a, b) => b.hierarchy_level - a.hierarchy_level)
        .map((r) => r.code);
    }

    const actorLevel = getRoleLevel(actorNorm, rolesList);
    return [...rolesList]
      .filter((r) => r.hierarchy_level < actorLevel)
      .sort((a, b) => b.hierarchy_level - a.hierarchy_level)
      .map((r) => r.code);
  }

  if (actorNorm === 'owner') return [...ROLE_ORDER];
  if (actorNorm === 'admin') return ['gudang', 'kasir', 'pelayanan'];
  return [];
}

export function canApproveOpname(
  permissions: readonly Permission[] | null | undefined,
  role: UserRole | null | undefined,
  rolesList?: readonly RoleDefinition[],
  options?: ResolvePermissionsOptions
): boolean {
  if (!role) return false;
  const normalized = String(role).trim().toLowerCase();
  if (normalized === 'owner') return true;

  const canAdjust = hasPermission(permissions, role, 'stock:adjust', options);
  if (!canAdjust) return false;

  if (getRoleLevel(normalized, rolesList) >= 80) return true;
  return hasPermission(permissions, role, 'master:write', options);
}

export function getRoleDisplayLabel(
  role?: string | null,
  rolesList?: readonly RoleDefinition[]
): string {
  const normalized = String(role || '').trim().toLowerCase();
  if (rolesList && rolesList.length > 0) {
    const found = rolesList.find((r) => String(r.code).trim().toLowerCase() === normalized);
    if (found) return found.name;
  }

  switch (normalized) {
    case 'owner':
      return 'Owner';
    case 'admin':
      return 'Admin / Kepala Toko';
    case 'gudang':
      return 'Staf Gudang';
    case 'kasir':
      return 'Kasir';
    case 'pelayanan':
      return 'Pelayanan / Pramuniaga';
    default:
      return role || 'Pengguna';
  }
}
