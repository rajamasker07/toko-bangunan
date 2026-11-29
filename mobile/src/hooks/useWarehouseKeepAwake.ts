import { useEffect } from 'react';
import { preferencesStore } from '../storage/preferences';

/**
 * Menjaga layar tetap menyala saat staf melakukan bongkar muat, scan, atau opname (F2).
 * Otomatis melepas wake-lock ketika layar ditinggalkan atau preferensi dimatikan.
 */
export function useWarehouseKeepAwake(tag: string, enabled = true): void {
  useEffect(() => {
    const prefEnabled = preferencesStore.getAll().keepAwakeEnabled;
    if (!enabled || !prefEnabled) return;

    let active = true;

    (async () => {
      try {
        const KeepAwake = await import('expo-keep-awake');
        if (active && typeof KeepAwake.activateKeepAwakeAsync === 'function') {
          await KeepAwake.activateKeepAwakeAsync(tag);
        }
      } catch {
        // Abaikan di lingkungan tanpa modul native
      }
    })();

    return () => {
      active = false;
      (async () => {
        try {
          const KeepAwake = await import('expo-keep-awake');
          if (typeof KeepAwake.deactivateKeepAwake === 'function') {
            await KeepAwake.deactivateKeepAwake(tag);
          }
        } catch {
          // ignore
        }
      })();
    };
  }, [tag, enabled]);
}
