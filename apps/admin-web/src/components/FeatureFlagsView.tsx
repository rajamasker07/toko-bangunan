import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, RefreshCw, Save, ShoppingCart, Warehouse } from 'lucide-react';
import type { FeatureFlag, FeatureFlagKey } from '@sahabat/shared/feature-flags';
import { api } from '../services/api';
import { useToast } from './Toast';

interface FlagMeta {
  label: string;
  description: string;
  group: 'kasir' | 'gudang';
}

const FLAG_META: Record<FeatureFlagKey, FlagMeta> = {
  'kasir.transaction': {
    label: 'Transaksi Kasir',
    description: 'Mengaktifkan pembuatan reservasi dan konfirmasi pesanan layanan di aplikasi Kasir.',
    group: 'kasir',
  },
  'gudang.warehouse_transfer': {
    label: 'Transfer Antar Gudang',
    description: 'Mengaktifkan pembuatan dokumen transfer stok antar lokasi di aplikasi Gudang.',
    group: 'gudang',
  },
};

const GROUPS: Array<{
  id: 'kasir' | 'gudang';
  title: string;
  subtitle: string;
  icon: typeof ShoppingCart;
}> = [
  {
    id: 'kasir',
    title: 'Aplikasi Kasir',
    subtitle: 'Kontrol ketersediaan fitur di Sahabat Kasir.',
    icon: ShoppingCart,
  },
  {
    id: 'gudang',
    title: 'Aplikasi Gudang',
    subtitle: 'Kontrol ketersediaan fitur di Sahabat Gudang.',
    icon: Warehouse,
  },
];

interface DraftState {
  enabled: boolean;
  message: string;
}

function formatUpdatedAt(value?: string): string {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('id-ID', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export const FeatureFlagsView: React.FC = () => {
  const { showToast } = useToast();
  const [flags, setFlags] = useState<FeatureFlag[]>([]);
  const [drafts, setDrafts] = useState<Record<string, DraftState>>({});
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<FeatureFlagKey | null>(null);

  const loadFlags = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getFeatureFlags();
      const list = Array.isArray(data) ? data : [];
      setFlags(list);
      const nextDrafts: Record<string, DraftState> = {};
      for (const flag of list) {
        nextDrafts[flag.key] = {
          enabled: flag.enabled,
          message: flag.message ?? '',
        };
      }
      setDrafts(nextDrafts);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal memuat daftar feature flags.';
      setError(msg);
      showToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadFlags();
  }, [loadFlags]);

  const handleToggle = (key: FeatureFlagKey) => {
    setDrafts((prev) => {
      const current = prev[key];
      if (!current) return prev;
      return {
        ...prev,
        [key]: { ...current, enabled: !current.enabled },
      };
    });
  };

  const handleMessageChange = (key: FeatureFlagKey, value: string) => {
    setDrafts((prev) => {
      const current = prev[key];
      if (!current) return prev;
      return {
        ...prev,
        [key]: { ...current, message: value },
      };
    });
  };

  const handleSave = async (flag: FeatureFlag) => {
    const draft = drafts[flag.key];
    if (!draft) return;

    setSavingKey(flag.key);
    try {
      const trimmedMessage = draft.message.trim();
      const updated = await api.updateFeatureFlag(flag.key, {
        enabled: draft.enabled,
        message: trimmedMessage ? trimmedMessage : null,
      });

      setFlags((prev) => prev.map((item) => (item.key === flag.key ? updated : item)));
      setDrafts((prev) => ({
        ...prev,
        [flag.key]: {
          enabled: updated.enabled,
          message: updated.message ?? '',
        },
      }));
      showToast(
        `Fitur "${FLAG_META[flag.key]?.label ?? flag.key}" berhasil ${
          updated.enabled ? 'diaktifkan' : 'dinonaktifkan'
        }.`,
        'success'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal menyimpan perubahan feature flag.';
      showToast(msg, 'error');
    } finally {
      setSavingKey(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Kontrol Fitur</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Nyalakan atau matikan fitur aplikasi mobile secara dinamis beserta pesan maintenance.
          </p>
        </div>
        <button
          type="button"
          onClick={loadFlags}
          disabled={loading}
          className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {loading && flags.length === 0 ? (
        <div className="flex items-center justify-center rounded-xl border border-slate-200 bg-white py-12 dark:border-slate-800 dark:bg-slate-900">
          <Loader2 className="h-6 w-6 animate-spin text-amber-500" />
          <span className="ml-2 text-sm text-slate-500 dark:text-slate-400">
            Memuat kontrol fitur...
          </span>
        </div>
      ) : error && flags.length === 0 ? (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-center dark:border-rose-900/60 dark:bg-rose-950/30">
          <p className="text-sm font-medium text-rose-700 dark:text-rose-300">{error}</p>
          <button
            type="button"
            onClick={loadFlags}
            className="mt-3 inline-flex items-center gap-2 rounded-lg bg-rose-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-rose-700"
          >
            Coba Lagi
          </button>
        </div>
      ) : (
        <div className="space-y-6">
          {GROUPS.map((group) => {
            const GroupIcon = group.icon;
            const groupFlags = flags.filter((f) => {
              const meta = FLAG_META[f.key];
              if (meta) return meta.group === group.id;
              return f.key.startsWith(`${group.id}.`);
            });

            if (groupFlags.length === 0) return null;

            return (
              <section
                key={group.id}
                className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900"
              >
                <div className="flex items-center gap-3 border-b border-slate-200 bg-slate-50 px-5 py-4 dark:border-slate-800 dark:bg-slate-800/50">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-400">
                    <GroupIcon className="h-5 w-5" />
                  </div>
                  <div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                      {group.title}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">{group.subtitle}</p>
                  </div>
                </div>

                <div className="divide-y divide-slate-200 dark:divide-slate-800">
                  {groupFlags.map((flag) => {
                    const meta = FLAG_META[flag.key];
                    const draft = drafts[flag.key] ?? {
                      enabled: flag.enabled,
                      message: flag.message ?? '',
                    };
                    const isDirty =
                      draft.enabled !== flag.enabled ||
                      draft.message.trim() !== (flag.message ?? '').trim();
                    const isSaving = savingKey === flag.key;

                    return (
                      <div key={flag.key} className="space-y-4 p-5">
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                                {meta?.label ?? flag.key}
                              </h3>
                              <code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                {flag.key}
                              </code>
                              <span
                                className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                                  draft.enabled
                                    ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400'
                                    : 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-400'
                                }`}
                              >
                                {draft.enabled ? 'Aktif' : 'Nonaktif'}
                              </span>
                            </div>
                            {meta?.description && (
                              <p className="text-xs text-slate-500 dark:text-slate-400">
                                {meta.description}
                              </p>
                            )}
                          </div>

                          <button
                            type="button"
                            role="switch"
                            aria-checked={draft.enabled}
                            aria-label={`Toggle ${meta?.label ?? flag.key}`}
                            onClick={() => handleToggle(flag.key)}
                            disabled={isSaving}
                            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-amber-500 focus:ring-offset-2 disabled:opacity-50 dark:focus:ring-offset-slate-900 ${
                              draft.enabled ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-700'
                            }`}
                          >
                            <span
                              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                                draft.enabled ? 'translate-x-6' : 'translate-x-1'
                              }`}
                            />
                          </button>
                        </div>

                        <div className="space-y-1.5">
                          <label
                            htmlFor={`feature-msg-${flag.key}`}
                            className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                          >
                            Pesan Maintenance (opsional)
                          </label>
                          <input
                            id={`feature-msg-${flag.key}`}
                            type="text"
                            value={draft.message}
                            onChange={(e) => handleMessageChange(flag.key, e.target.value)}
                            placeholder="Contoh: Fitur sementara dinonaktifkan untuk pemeliharaan."
                            disabled={isSaving}
                            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:placeholder-slate-500"
                          />
                        </div>

                        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                          <div className="text-xs text-slate-500 dark:text-slate-400">
                            <span>Diperbarui: {formatUpdatedAt(flag.updated_at)}</span>
                            <span className="mx-2">•</span>
                            <span>Oleh: {flag.updated_by || '-'}</span>
                          </div>

                          <button
                            type="button"
                            onClick={() => handleSave(flag)}
                            disabled={!isDirty || isSaving}
                            className="inline-flex items-center justify-center gap-2 rounded-lg bg-amber-500 px-3.5 py-2 text-sm font-medium text-white transition hover:bg-amber-600 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {isSaving ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <Save className="h-4 w-4" />
                            )}
                            Simpan
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
};
