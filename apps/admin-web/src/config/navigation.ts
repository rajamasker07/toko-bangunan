import {
  AlertTriangle,
  ArrowLeftRight,
  Award,
  BarChart3,
  BookOpen,
  Boxes,
  ClipboardCheck,
  Database,
  Download,
  FileBarChart2,
  FileUp,
  FolderKanban,
  FolderTree,
  LayoutDashboard,
  LucideIcon,
  MapPin,
  Package,
  PackageMinus,
  PackagePlus,
  QrCode,
  Settings,
  ShoppingBag,
  SlidersHorizontal,
  Ticket,
  ToggleRight,
  TrendingUp,
  Truck,
  Users,
  Warehouse,
} from 'lucide-react';
import type { Permission } from '../types';
import type { AppTab } from '../utils/rbac';

export interface NavBadgeCounts {
  lowStockCount?: number;
  alertCount?: number;
  criticalMarginCount?: number;
  activeReceiptCount?: number;
  pendingOpnameApprovalCount?: number;
  inTransitTransferCount?: number;
  pendingPickupTicketCount?: number;
  pendingReservationCouponCount?: number;
}

export type BadgeSeverity = 'rose' | 'amber' | 'sky' | 'blue';

export interface ResolvedNavLeaf {
  id: AppTab;
  label: string;
  groupId: string | null;
  groupLabel: string | null;
  icon: LucideIcon;
  keywords: readonly string[];
  badgeText: string | null;
  badgeCount: number;
  badgeIcon?: LucideIcon;
  badgeTitle?: string;
  badgeSeverity?: BadgeSeverity;
  badgeClass?: string;
}

export interface ResolvedNavGroup {
  type: 'group';
  id: string;
  label: string;
  icon: LucideIcon;
  defaultOpen: boolean;
  children: ResolvedNavLeaf[];
  numericBadgeTotal: number;
  badgeSeverity?: BadgeSeverity;
  badgeClass?: string;
  badgeTitle?: string;
}

export interface ResolvedNavSingle {
  type: 'single';
  item: ResolvedNavLeaf;
}

export type ResolvedNavNode = ResolvedNavSingle | ResolvedNavGroup;

export interface ActiveBreadcrumbInfo {
  groupId: string | null;
  groupLabel: string | null;
  itemId: AppTab;
  itemLabel: string;
  itemIcon: LucideIcon;
}

interface RawLeafDef {
  id: AppTab;
  label: string;
  getLabel?: (can: (p: Permission) => boolean) => string;
  icon: LucideIcon;
  keywords: readonly string[];
  getBadge?: (counts: NavBadgeCounts) => {
    text: string;
    count: number;
    severity: BadgeSeverity;
    icon?: LucideIcon;
    title?: string;
  } | null;
}

interface RawGroupDef {
  id: string;
  label: string;
  icon: LucideIcon;
  defaultOpen: boolean;
  children: RawLeafDef[];
}

export const formatNavBadgeCount = (count: number): string =>
  count > 99 ? '99+' : String(count);

const BADGE_STYLE_BY_SEVERITY: Record<BadgeSeverity, string> = {
  rose: 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-400',
  amber: 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-400',
  sky: 'bg-sky-100 text-sky-700 dark:bg-sky-950/60 dark:text-sky-400',
  blue: 'bg-blue-100 text-blue-700 dark:bg-blue-950/60 dark:text-blue-400',
};

const SEVERITY_PRIORITY: Record<BadgeSeverity, number> = {
  rose: 4,
  amber: 3,
  sky: 2,
  blue: 1,
};

const DASHBOARD_LEAF: RawLeafDef = {
  id: 'dashboard',
  label: 'Dashboard',
  icon: LayoutDashboard,
  keywords: ['beranda', 'ringkasan', 'home', 'utama', 'overview'],
};

const NAV_GROUPS: readonly RawGroupDef[] = [
  {
    id: 'produk-analisa',
    label: 'Produk & Analisa',
    icon: Boxes,
    defaultOpen: true,
    children: [
      {
        id: 'products',
        label: 'Daftar Produk',
        icon: Package,
        keywords: ['katalog', 'barang', 'varian', 'sku', 'barcode', 'material'],
      },
      {
        id: 'inventory-analytics',
        label: 'Stok Kritis',
        icon: BarChart3,
        keywords: ['stok kosong', 'habis', 'velocity', 'dead stock', 'belanja supplier', 'restock', 'analisa'],
        getBadge: (c) =>
          (c.lowStockCount || 0) > 0
            ? {
                text: formatNavBadgeCount(c.lowStockCount || 0),
                count: c.lowStockCount || 0,
                severity: 'amber',
                icon: AlertTriangle,
                title: `${c.lowStockCount} varian dengan stok kosong / menipis`,
              }
            : null,
      },
      {
        id: 'price-analytics',
        label: 'Harga & Margin',
        icon: TrendingUp,
        keywords: ['analitik harga', 'profit', 'laba', 'rugi', 'inflasi', 'ubah harga massal'],
        getBadge: (c) =>
          (c.criticalMarginCount || 0) > 0
            ? {
                text: formatNavBadgeCount(c.criticalMarginCount || 0),
                count: c.criticalMarginCount || 0,
                severity: 'rose',
                icon: AlertTriangle,
                title: `${c.criticalMarginCount} produk dengan margin kritis`,
              }
            : null,
      },
    ],
  },
  {
    id: 'gudang',
    label: 'Gudang',
    icon: Warehouse,
    defaultOpen: true,
    children: [
      {
        id: 'goods-receipts',
        label: 'Barang Masuk',
        icon: PackagePlus,
        keywords: ['penerimaan', 'goods receipt', 'truk', 'bongkar', 'surat jalan', 'inbound'],
        getBadge: (c) =>
          (c.activeReceiptCount || 0) > 0
            ? {
                text: formatNavBadgeCount(c.activeReceiptCount || 0),
                count: c.activeReceiptCount || 0,
                severity: 'sky',
                title: `${c.activeReceiptCount} dokumen penerimaan truk aktif`,
              }
            : null,
      },
      {
        id: 'goods-issues',
        label: 'Barang Keluar',
        icon: PackageMinus,
        keywords: ['outbound', 'goods issue', 'pengiriman', 'proyek', 'penjualan'],
      },
      {
        id: 'stock-transfers',
        label: 'Transfer Lokasi',
        icon: ArrowLeftRight,
        keywords: ['transfer stok', 'pindah gudang', 'toko utama', 'in_transit', 'muatan', 'trf'],
        getBadge: (c) =>
          (c.inTransitTransferCount || 0) > 0
            ? {
                text: formatNavBadgeCount(c.inTransitTransferCount || 0),
                count: c.inTransitTransferCount || 0,
                severity: 'amber',
                icon: ArrowLeftRight,
                title: `${c.inTransitTransferCount} pengiriman transfer stok sedang IN_TRANSIT`,
              }
            : null,
      },
      {
        id: 'pickup-tickets',
        label: 'Struk Ambil Gudang',
        icon: QrCode,
        keywords: ['pkp', 'struk ambil', 'tiket gudang', 'kasir', 'belum diambil', 'muat', 'pending_pickup'],
        getBadge: (c) =>
          (c.pendingPickupTicketCount || 0) > 0
            ? {
                text: formatNavBadgeCount(c.pendingPickupTicketCount || 0),
                count: c.pendingPickupTicketCount || 0,
                severity: 'amber',
                icon: QrCode,
                title: `${c.pendingPickupTicketCount} struk ambil gudang (PKP) belum diambil`,
              }
            : null,
      },
      {
        id: 'reservations',
        label: 'Titip Barang',
        icon: ShoppingBag,
        keywords: ['reservasi', 'ambil nanti', 'titipan', 'pelanggan', 'booking'],
        getBadge: (c) =>
          (c.alertCount || 0) > 0
            ? {
                text: formatNavBadgeCount(c.alertCount || 0),
                count: c.alertCount || 0,
                severity: 'rose',
                icon: AlertTriangle,
                title: `${c.alertCount} titip barang jatuh tempo / lewat batas`,
              }
            : null,
      },
      {
        id: 'reservation-coupons',
        label: 'Kupon Titipan Gudang',
        icon: Ticket,
        keywords: ['kpt', 'kupon titipan', 'kupon ambil', 'ttl', 'expire', 'belum diambil', 'pending_pickup'],
        getBadge: (c) =>
          (c.pendingReservationCouponCount || 0) > 0
            ? {
                text: formatNavBadgeCount(c.pendingReservationCouponCount || 0),
                count: c.pendingReservationCouponCount || 0,
                severity: 'amber',
                icon: Ticket,
                title: `${c.pendingReservationCouponCount} kupon titipan gudang (KPT) menunggu diambil`,
              }
            : null,
      },
      {
        id: 'stock-opnames',
        label: 'Stok Opname',
        icon: ClipboardCheck,
        keywords: ['cek fisik', 'opname', 'cycle count', 'selisih', 'approval'],
        getBadge: (c) =>
          (c.pendingOpnameApprovalCount || 0) > 0
            ? {
                text: formatNavBadgeCount(c.pendingOpnameApprovalCount || 0),
                count: c.pendingOpnameApprovalCount || 0,
                severity: 'rose',
                icon: AlertTriangle,
                title: `${c.pendingOpnameApprovalCount} sesi opname menunggu approval`,
              }
            : null,
      },
      {
        id: 'adjust',
        label: 'Mutasi Stok',
        getLabel: (can) => (can('stock:adjust') ? 'Mutasi Stok' : 'Riwayat Stok'),
        icon: SlidersHorizontal,
        keywords: ['penyesuaian stok', 'kartu stok', 'log mutasi', 'riwayat', 'adjust'],
      },
    ],
  },
  {
    id: 'laporan',
    label: 'Laporan',
    icon: FileBarChart2,
    defaultOpen: false,
    children: [
      {
        id: 'reports',
        label: 'Operasional Gudang',
        icon: FileBarChart2,
        keywords: ['laporan', 'report', 'rekap', 'barang masuk', 'barang keluar', 'kartu stok', 'opname', 'aging', 'pdf', 'excel'],
      },
    ],
  },
  {
    id: 'data-master',
    label: 'Data Master',
    icon: FolderKanban,
    defaultOpen: false,
    children: [
      {
        id: 'categories',
        label: 'Kategori',
        icon: FolderTree,
        keywords: ['kategori bertingkat', 'sub kategori', 'kelompok produk'],
      },
      {
        id: 'brands',
        label: 'Merek',
        icon: Award,
        keywords: ['brand', 'merk', 'produsen'],
      },
      {
        id: 'suppliers',
        label: 'Supplier',
        icon: Truck,
        keywords: ['pemasok', 'distributor', 'sales', 'hutang', 'faktur', 'invoice'],
      },
      {
        id: 'storage-sites',
        label: 'Titik Lokasi',
        icon: MapPin,
        keywords: ['lokasi', 'gudang', 'toko utama', 'warehouse', 'storage site', 'cabang'],
      },
    ],
  },
  {
    id: 'kelola-data',
    label: 'Kelola Data',
    icon: Database,
    defaultOpen: false,
    children: [
      {
        id: 'import',
        label: 'Import Data',
        icon: FileUp,
        keywords: ['impor', 'excel', 'csv', 'upload massal', 'template'],
      },
      {
        id: 'export',
        label: 'Backup & Export',
        icon: Download,
        keywords: ['ekspor', 'cadangan', 'restore', 'sql', 'database'],
      },
    ],
  },
  {
    id: 'pengaturan',
    label: 'Pengaturan',
    icon: Settings,
    defaultOpen: false,
    children: [
      {
        id: 'users',
        label: 'Pengguna & Akses',
        icon: Users,
        keywords: ['user', 'akun', 'staff', 'karyawan', 'role', 'rbac', 'izin'],
      },
      {
        id: 'feature-flags',
        label: 'Kontrol Fitur',
        icon: ToggleRight,
        keywords: ['feature flag', 'fitur', 'maintenance', 'toggle', 'kasir', 'gudang'],
      },
      {
        id: 'docs',
        label: 'Panduan',
        icon: BookOpen,
        keywords: ['dokumentasi', 'bantuan', 'help', 'api', 'versi'],
        getBadge: () => ({
          text: 'Info',
          count: 0,
          severity: 'blue',
          title: 'Panduan & Dokumentasi Sistem',
        }),
      },
    ],
  },
];

function resolveLeaf(
  raw: RawLeafDef,
  groupId: string | null,
  groupLabel: string | null,
  can: (p: Permission) => boolean,
  counts: NavBadgeCounts
): ResolvedNavLeaf {
  const badge = raw.getBadge ? raw.getBadge(counts) : null;
  return {
    id: raw.id,
    label: raw.getLabel ? raw.getLabel(can) : raw.label,
    groupId,
    groupLabel,
    icon: raw.icon,
    keywords: raw.keywords,
    badgeText: badge ? badge.text : null,
    badgeCount: badge ? badge.count : 0,
    badgeIcon: badge?.icon,
    badgeTitle: badge?.title,
    badgeSeverity: badge?.severity,
    badgeClass: badge ? BADGE_STYLE_BY_SEVERITY[badge.severity] : undefined,
  };
}

/**
 * Membangun pohon navigasi yang sudah difilter berdasarkan RBAC dan
 * dilengkapi agregasi badge numerik di level grup induk.
 */
export function buildAuthorizedNavTree(params: {
  canAccess: (tab: AppTab) => boolean;
  can: (p: Permission) => boolean;
  counts?: NavBadgeCounts;
}): ResolvedNavNode[] {
  const counts = params.counts || {};
  const nodes: ResolvedNavNode[] = [];

  if (params.canAccess(DASHBOARD_LEAF.id)) {
    nodes.push({
      type: 'single',
      item: resolveLeaf(DASHBOARD_LEAF, null, null, params.can, counts),
    });
  }

  for (const grp of NAV_GROUPS) {
    const allowedChildren = grp.children
      .filter((child) => params.canAccess(child.id))
      .map((child) => resolveLeaf(child, grp.id, grp.label, params.can, counts));

    if (allowedChildren.length === 0) continue;

    let totalNumeric = 0;
    let highestSeverity: BadgeSeverity | undefined;
    const alertParts: string[] = [];

    for (const child of allowedChildren) {
      if (child.badgeCount > 0) {
        totalNumeric += child.badgeCount;
        alertParts.push(`${child.label}: ${child.badgeCount}`);
        if (
          child.badgeSeverity &&
          (!highestSeverity ||
            SEVERITY_PRIORITY[child.badgeSeverity] > SEVERITY_PRIORITY[highestSeverity])
        ) {
          highestSeverity = child.badgeSeverity;
        }
      }
    }

    nodes.push({
      type: 'group',
      id: grp.id,
      label: grp.label,
      icon: grp.icon,
      defaultOpen: grp.defaultOpen,
      children: allowedChildren,
      numericBadgeTotal: totalNumeric,
      badgeSeverity: highestSeverity,
      badgeClass: highestSeverity ? BADGE_STYLE_BY_SEVERITY[highestSeverity] : undefined,
      badgeTitle: alertParts.length > 0 ? alertParts.join(' • ') : undefined,
    });
  }

  return nodes;
}

/**
 * Meratakan seluruh item navigasi yang berizin untuk Quick Menu Switcher (Ctrl+K).
 */
export function flattenAuthorizedNavLeaves(nodes: readonly ResolvedNavNode[]): ResolvedNavLeaf[] {
  const result: ResolvedNavLeaf[] = [];
  for (const node of nodes) {
    if (node.type === 'single') {
      result.push(node.item);
    } else {
      result.push(...node.children);
    }
  }
  return result;
}

/**
 * Mencari grup induk yang menaungi AppTab tertentu (untuk auto-expand Sidebar).
 */
export function findNavGroupIdForTab(tab: AppTab): string | null {
  for (const grp of NAV_GROUPS) {
    if (grp.children.some((c) => c.id === tab)) {
      return grp.id;
    }
  }
  return null;
}

/**
 * Menghasilkan informasi Breadcrumb kontekstual untuk halaman aktif.
 */
export function getActiveBreadcrumb(
  tab: AppTab,
  can?: (p: Permission) => boolean
): ActiveBreadcrumbInfo {
  if (tab === DASHBOARD_LEAF.id) {
    return {
      groupId: null,
      groupLabel: null,
      itemId: DASHBOARD_LEAF.id,
      itemLabel: DASHBOARD_LEAF.label,
      itemIcon: DASHBOARD_LEAF.icon,
    };
  }

  for (const grp of NAV_GROUPS) {
    const found = grp.children.find((c) => c.id === tab);
    if (found) {
      return {
        groupId: grp.id,
        groupLabel: grp.label,
        itemId: found.id,
        itemLabel: found.getLabel && can ? found.getLabel(can) : found.label,
        itemIcon: found.icon,
      };
    }
  }

  return {
    groupId: null,
    groupLabel: null,
    itemId: tab,
    itemLabel: tab,
    itemIcon: LayoutDashboard,
  };
}

/**
 * Daftar default status expand/collapse grup Sidebar saat pertama kali digunakan.
 */
export function getDefaultExpandedGroups(): Record<string, boolean> {
  const map: Record<string, boolean> = {};
  for (const grp of NAV_GROUPS) {
    map[grp.id] = grp.defaultOpen;
  }
  return map;
}

/**
 * Daftar seluruh AppTab yang terdaftar di pohon navigasi (untuk pengujian kelengkapan).
 */
export function getAllRegisteredNavTabs(): AppTab[] {
  return [DASHBOARD_LEAF.id, ...NAV_GROUPS.flatMap((g) => g.children.map((c) => c.id))];
}
