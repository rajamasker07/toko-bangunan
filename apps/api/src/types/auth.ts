import type { Permission, RoleDefinition, UserRole } from '@sahabat/shared/rbac';

export {
  DEFAULT_USER_ROLES,
  USER_ROLES,
  ALL_PERMISSIONS,
  type DefaultUserRole,
  type UserRole,
  type Permission,
  type BadgeColor,
  type RoleDefinition,
  type PermissionCatalogItem,
  type PermissionGroup,
} from '@sahabat/shared/rbac';

export interface CreateRoleInput {
  code: string;
  name: string;
  short_name: string;
  description?: string | null;
  badge_color?: string;
  hierarchy_level?: number;
  permissions: Permission[];
}

export interface UpdateRoleInput {
  name?: string;
  short_name?: string;
  description?: string | null;
  badge_color?: string;
  hierarchy_level?: number;
  permissions?: Permission[];
}

export interface UserPublic {
  id: string;
  username: string;
  email: string | null;
  full_name: string;
  role: UserRole;
  is_active: boolean;
  must_change_password: boolean;
  has_pin?: boolean;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AuthenticatedUser extends UserPublic {
  session_id: string;
  token_version: number;
  permissions: Permission[];
}

export interface JwtAccessPayload {
  sub: string;
  sid: string;
  tv: number;
  role: UserRole;
  iat: number;
  exp: number;
}

export interface AuthTokensResponse {
  access_token: string;
  refresh_token: string;
  token_type: 'Bearer';
  expires_in: number;
  user: UserPublic;
  permissions: Permission[];
}

export interface UsersSummaryMetrics {
  total: number;
  active: number;
  inactive: number;
  by_role: Record<string, number>;
}

export interface UserListResult {
  items: UserPublic[];
  total: number;
  page: number;
  limit: number;
  total_pages: number;
  summary: UsersSummaryMetrics;
}
