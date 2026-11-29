import type { Permission, UserRole } from '../types';

export function hasPermission(
  permissions: readonly Permission[] | undefined,
  role: UserRole | undefined,
  required: Permission
): boolean {
  if (!role) return false;
  if (role.toLowerCase() === 'owner') return true;
  if (!Array.isArray(permissions)) return false;
  return permissions.includes(required);
}

export function hasAnyPermission(
  permissions: readonly Permission[] | undefined,
  role: UserRole | undefined,
  requiredList: readonly Permission[]
): boolean {
  if (!role) return false;
  if (role.toLowerCase() === 'owner') return true;
  if (!Array.isArray(permissions)) return false;
  return requiredList.some((p) => permissions.includes(p));
}

/**
 * Selaras dengan aturan backend `canApproveOpname(role)`:
 * Owner, Admin, atau peran kustom dengan `stock:adjust` + `master:write` berwenang
 * menyetujui / menolak selisih stock opname & mengubah ambang batas approval.
 */
export function canApproveOpname(
  permissions: readonly Permission[] | undefined,
  role: UserRole | undefined
): boolean {
  if (!role) return false;
  const normalized = role.toLowerCase();
  if (normalized === 'owner') return true;
  const canAdjust = hasPermission(permissions, role, 'stock:adjust');
  if (!canAdjust) return false;
  if (normalized === 'admin') return true;
  return hasPermission(permissions, role, 'master:write');
}

export function getRoleDisplayLabel(role?: string | null): string {
  switch ((role || '').toLowerCase()) {
    case 'owner':
      return 'Owner';
    case 'admin':
      return 'Admin / Kepala Toko';
    case 'gudang':
      return 'Staf Gudang';
    case 'kasir':
      return 'Kasir';
    default:
      return role || 'Pengguna';
  }
}
