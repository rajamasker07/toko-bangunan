import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { hasPermission } from '@sahabat/shared/rbac';
import {
  clearSessionTokens,
  kasirApi,
  loadSavedApiOrigin,
  onSessionExpired,
  persistSessionTokens,
} from '../services/apiClient';
import { KASIR_SECURE_KEYS, secureStorage } from '../storage/secureStorage';
import type { AuthSessionPayload, AuthUser, Permission } from '../types';

interface AuthContextValue {
  user: AuthUser | null;
  permissions: Permission[];
  isAuthenticated: boolean;
  isBootstrapping: boolean;
  can: (permission: Permission) => boolean;
  login: (identifier: string, password: string) => Promise<AuthSessionPayload>;
  switchOperatorByPin: (username: string, pin: string) => Promise<AuthSessionPayload>;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [isBootstrapping, setIsBootstrapping] = useState(true);

  const applySessionState = useCallback((nextUser: AuthUser | null, nextPermissions: Permission[]) => {
    setUser(nextUser);
    setPermissions(nextPermissions);
  }, []);

  useEffect(() => {
    const unsubscribe = onSessionExpired(() => {
      applySessionState(null, []);
      queryClient.clear();
    });
    return unsubscribe;
  }, [applySessionState, queryClient]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        await loadSavedApiOrigin();
        const [accessToken, cachedRaw] = await Promise.all([
          secureStorage.getItem(KASIR_SECURE_KEYS.ACCESS_TOKEN),
          secureStorage.getItem(KASIR_SECURE_KEYS.USER_CACHE),
        ]);

        if (!accessToken) {
          if (active) applySessionState(null, []);
          return;
        }

        if (cachedRaw && active) {
          try {
            const parsed = JSON.parse(cachedRaw);
            if (parsed?.user) {
              applySessionState(parsed.user, parsed.permissions || []);
            }
          } catch {
            // ignore stale cache parse error
          }
        }

        const me = await kasirApi.getMe();
        if (active) {
          applySessionState(me.user, me.permissions || []);
          await secureStorage.setItem(
            KASIR_SECURE_KEYS.USER_CACHE,
            JSON.stringify({ user: me.user, permissions: me.permissions || [] })
          );
        }
      } catch {
        await clearSessionTokens();
        if (active) applySessionState(null, []);
      } finally {
        if (active) setIsBootstrapping(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [applySessionState]);

  const login = useCallback(
    async (identifier: string, password: string) => {
      const session = await kasirApi.login(identifier, password);
      await persistSessionTokens(session);
      applySessionState(session.user, session.permissions || []);
      queryClient.clear();
      return session;
    },
    [applySessionState, queryClient]
  );

  const switchOperatorByPin = useCallback(
    async (username: string, pin: string) => {
      const session = await kasirApi.switchOperatorByPin(username, pin);
      await persistSessionTokens(session);
      applySessionState(session.user, session.permissions || []);
      await queryClient.invalidateQueries();
      return session;
    },
    [applySessionState, queryClient]
  );

  const logout = useCallback(async () => {
    try {
      await kasirApi.logout();
    } catch {
      // tetap bersihkan token lokal meski server tidak terjangkau
    } finally {
      await clearSessionTokens();
      applySessionState(null, []);
      queryClient.clear();
    }
  }, [applySessionState, queryClient]);

  const refreshProfile = useCallback(async () => {
    const me = await kasirApi.getMe();
    applySessionState(me.user, me.permissions || []);
    await secureStorage.setItem(
      KASIR_SECURE_KEYS.USER_CACHE,
      JSON.stringify({ user: me.user, permissions: me.permissions || [] })
    );
  }, [applySessionState]);

  const can = useCallback(
    (permission: Permission) => {
      if (!user) return false;
      return hasPermission(permissions, user.role, permission);
    },
    [permissions, user]
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      permissions,
      isAuthenticated: Boolean(user),
      isBootstrapping,
      can,
      login,
      switchOperatorByPin,
      logout,
      refreshProfile,
    }),
    [user, permissions, isBootstrapping, can, login, switchOperatorByPin, logout, refreshProfile]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth wajib digunakan di dalam AuthProvider');
  }
  return ctx;
}
