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
