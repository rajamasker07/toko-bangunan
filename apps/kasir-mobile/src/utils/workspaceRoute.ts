import { hasPermission } from '@sahabat/shared/rbac';
import type { Permission, UserRole } from '../types';

export type WorkspaceRoute =
  | '/(workspace)/kasir'
  | '/(workspace)/pelayanan'
  | '/(workspace)/stock'
  | '/(workspace)/reservations'
  | '/(workspace)/transfers'
  | '/(workspace)/settings';

/**
 * Menentukan layar workspace awal berdasarkan role & izin user.
 * Akun `kasir` (dan akun dengan izin `orders:confirm`) otomatis masuk ke Mode Kasir.
 */
export function resolveDefaultWorkspaceRoute(
  role: UserRole | null | undefined,
  permissions: readonly Permission[] = []
): '/(workspace)/kasir' | '/(workspace)/pelayanan' {
  if (hasPermission(permissions, role, 'orders:confirm')) {
    return '/(workspace)/kasir';
  }
  const normalizedRole = typeof role === 'string' ? role.trim().toLowerCase() : '';
  if (normalizedRole === 'kasir') {
    return '/(workspace)/kasir';
  }
  return '/(workspace)/pelayanan';
}

export function isWorkspaceRouteAllowed(
  pathname: string,
  role: UserRole | null | undefined,
  permissions: readonly Permission[] = []
): boolean {
  if (pathname.includes('/kasir')) {
    return hasPermission(permissions, role, 'orders:confirm');
  }
  if (pathname.includes('/reservations')) {
    return hasPermission(permissions, role, 'reservations:read');
  }
  if (pathname.includes('/transfers') || pathname.includes('/stock')) {
    return hasPermission(permissions, role, 'stock:read');
  }
  return true;
}
