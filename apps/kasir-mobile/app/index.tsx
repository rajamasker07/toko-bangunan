import React from 'react';
import { Redirect } from 'expo-router';
import { useAuth } from '../src/context/AuthContext';
import { resolveDefaultWorkspaceRoute } from '../src/utils/workspaceRoute';

export default function IndexScreen() {
  const { isAuthenticated, user, permissions } = useAuth();
  if (!isAuthenticated) {
    return <Redirect href="/(auth)/login" />;
  }
  return <Redirect href={resolveDefaultWorkspaceRoute(user?.role, permissions)} />;
}
