import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { useAuth } from './AuthContext';
import { useOfflineSync } from './OfflineSyncContext';
import { appUpdateCacheStore } from '../storage/preferences';
import { triggerFieldFeedback } from '../utils/feedback';
import type { AvailableAppUpdate } from '../utils/appUpdater';
import {
  checkCanRequestPackageInstalls,
  cleanupStaleCachedApks,
  fetchLatestUpdateInfo,
  getInstalledAppMetadata,
  getVerifiedCachedApkUri,
  launchAndroidApkInstaller,
  openInstallUnknownAppsSettings,
  startApkDownloadTask,
  type ApkDownloadProgress,
} from '../services/apkUpdateService';

export type UpdateDownloadPhase =
  | 'idle'
  | 'downloading'
  | 'verifying'
  | 'ready_to_install'
  | 'error';

export type ManualUpdateCheckOutcome =
  | { status: 'update_available'; update: AvailableAppUpdate }
  | { status: 'up_to_date'; currentVersion: string; githubRepo: string }
  | { status: 'error'; message: string };

interface AppUpdateContextValue {
  installedVersion: string;
  githubRepo: string;
  availableUpdate: AvailableAppUpdate | null;
  lastCheckedAt: number | null;
  lastCheckSource: 'github' | 'github-cache' | 'backend-proxy' | null;
  isChecking: boolean;
  isModalVisible: boolean;
  downloadPhase: UpdateDownloadPhase;
  downloadProgress: ApkDownloadProgress | null;
  downloadedApkUri: string | null;
  errorMessage: string | null;
  canInstallPackages: boolean;
  checkForUpdate: (options?: { manual?: boolean }) => Promise<ManualUpdateCheckOutcome>;
  openUpdateModal: () => void;
  dismissUpdateModal: () => void;
  startDownloadAndInstall: () => Promise<void>;
  installReadyApk: () => Promise<void>;
  cancelDownload: () => void;
  openUnknownSourcesSettings: () => Promise<void>;
}

const AppUpdateContext = createContext<AppUpdateContextValue | null>(null);

export const AppUpdateProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isHydrating } = useAuth();
  const { isOffline } = useOfflineSync();

  const installedMeta = useMemo(() => getInstalledAppMetadata(), []);

  const [availableUpdate, setAvailableUpdate] = useState<AvailableAppUpdate | null>(null);
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(() =>
    appUpdateCacheStore.getLastCheckedAt()
  );
  const [lastCheckSource, setLastCheckSource] = useState<
    'github' | 'github-cache' | 'backend-proxy' | null
  >(null);
  const [isChecking, setIsChecking] = useState(false);
  const [isModalVisible, setIsModalVisible] = useState(false);
  const [downloadPhase, setDownloadPhase] = useState<UpdateDownloadPhase>('idle');
  const [downloadProgress, setDownloadProgress] = useState<ApkDownloadProgress | null>(null);
  const [downloadedApkUri, setDownloadedApkUri] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [canInstallPackages, setCanInstallPackages] = useState<boolean>(true);

  const hasAutoCheckedRef = useRef(false);
  const cancelDownloadRef = useRef<(() => void) | null>(null);

  const refreshInstallPermissionState = useCallback(async () => {
    const allowed = await checkCanRequestPackageInstalls();
    setCanInstallPackages(allowed);
    return allowed;
  }, []);

  // Bersihkan APK versi lama dari cache saat aplikasi baru dijalankan
  useEffect(() => {
    void cleanupStaleCachedApks(installedMeta.version);
    void refreshInstallPermissionState();
  }, [installedMeta.version, refreshInstallPermissionState]);

  // Saat pengguna kembali dari halaman pengaturan izin "Install Unknown Apps" Android, segarkan status izin
  useEffect(() => {
    const handleAppStateChange = (nextState: AppStateStatus) => {
      if (nextState === 'active') {
        void refreshInstallPermissionState();
      }
    };
    const sub = AppState.addEventListener('change', handleAppStateChange);
    return () => sub.remove();
  }, [refreshInstallPermissionState]);

  const syncCachedApkStatus = useCallback(async (update: AvailableAppUpdate | null) => {
    if (!update) {
      setDownloadedApkUri(null);
      setDownloadPhase('idle');
      setDownloadProgress(null);
      return;
    }

    const cachedUri = await getVerifiedCachedApkUri(update);
    if (cachedUri) {
      setDownloadedApkUri(cachedUri);
      setDownloadPhase('ready_to_install');
      setDownloadProgress({
        bytesWritten: update.apk.sizeBytes,
        totalBytes: update.apk.sizeBytes,
        percent: 100,
      });
    } else {
      setDownloadedApkUri(null);
      setDownloadPhase((prev) => (prev === 'downloading' || prev === 'verifying' ? prev : 'idle'));
    }
  }, []);

  const checkForUpdate = useCallback(
    async (options?: { manual?: boolean }): Promise<ManualUpdateCheckOutcome> => {
      const isManual = options?.manual === true;
      setIsChecking(true);
      if (isManual) {
        setErrorMessage(null);
      }

      try {
        const res = await fetchLatestUpdateInfo({ forceNetwork: isManual });
        setLastCheckedAt(res.checkedAt);
        setLastCheckSource(res.source);

        if (res.hasUpdate && res.update) {
          setAvailableUpdate(res.update);
          await syncCachedApkStatus(res.update);

          if (isManual) {
            appUpdateCacheStore.clearSnooze();
            setIsModalVisible(true);
            void triggerFieldFeedback('warning');
          } else if (
            res.update.isForceUpdate ||
            !appUpdateCacheStore.isVersionSnoozed(res.update.latestVersion)
          ) {
            setIsModalVisible(true);
          }

          return { status: 'update_available', update: res.update };
        }

        setAvailableUpdate(null);
        setDownloadedApkUri(null);
        setDownloadPhase('idle');
        if (res.update === null) {
          setIsModalVisible(false);
        }

        return {
          status: 'up_to_date',
          currentVersion: res.currentVersion,
          githubRepo: res.githubRepo,
        };
      } catch (err: any) {
        const msg = err?.message || 'Gagal memeriksa pembaruan dari GitHub Releases.';
        if (isManual) {
          setErrorMessage(msg);
          void triggerFieldFeedback('error');
        }
        return { status: 'error', message: msg };
      } finally {
        setIsChecking(false);
      }
    },
    [syncCachedApkStatus]
  );

  // Pengecekan otomatis satu kali saat aplikasi selesai hydrating dan sedang online
  useEffect(() => {
    if (isHydrating || isOffline || hasAutoCheckedRef.current) {
      return;
    }
    hasAutoCheckedRef.current = true;
    void checkForUpdate({ manual: false });
  }, [isHydrating, isOffline, checkForUpdate]);

  const openUpdateModal = useCallback(() => {
    if (!availableUpdate) return;
    setErrorMessage(null);
    setIsModalVisible(true);
  }, [availableUpdate]);

  const dismissUpdateModal = useCallback(() => {
    if (availableUpdate?.isForceUpdate) {
      return;
    }
    if (downloadPhase === 'downloading' || downloadPhase === 'verifying') {
      return;
    }
    if (availableUpdate) {
      appUpdateCacheStore.snoozeVersion(availableUpdate.latestVersion);
    }
    setIsModalVisible(false);
  }, [availableUpdate, downloadPhase]);

  const installReadyApk = useCallback(async () => {
    if (!availableUpdate || !downloadedApkUri) return;
    setErrorMessage(null);

    const allowed = await refreshInstallPermissionState();
    const res = await launchAndroidApkInstaller(downloadedApkUri, availableUpdate.apk.downloadUrl);

    if (!res.launched) {
      setDownloadPhase('ready_to_install');
      setErrorMessage(
        res.errorMessage ||
          (!allowed
            ? 'Aktifkan izin "Instal aplikasi tidak dikenal" untuk UD Sahabat Gudang terlebih dahulu, lalu ketuk Pasang Sekarang.'
            : 'Gagal membuka penginstal paket Android.')
      );
      void triggerFieldFeedback('error');
    } else {
      void triggerFieldFeedback('success');
    }
  }, [availableUpdate, downloadedApkUri, refreshInstallPermissionState]);

  const startDownloadAndInstall = useCallback(async () => {
    if (!availableUpdate) return;
    if (downloadPhase === 'downloading' || downloadPhase === 'verifying') return;

    setErrorMessage(null);
    setDownloadPhase('downloading');
    setDownloadProgress({
      bytesWritten: 0,
      totalBytes: availableUpdate.apk.sizeBytes,
      percent: 0,
    });

    const task = startApkDownloadTask(availableUpdate, {
      onProgress: (prog) => {
        setDownloadPhase('downloading');
        setDownloadProgress(prog);
      },
      onVerifying: () => {
        setDownloadPhase('verifying');
      },
    });

    cancelDownloadRef.current = task.cancel;

    try {
      const localUri = await task.promise;
      cancelDownloadRef.current = null;
      setDownloadedApkUri(localUri);
      setDownloadPhase('ready_to_install');
      setDownloadProgress({
        bytesWritten: availableUpdate.apk.sizeBytes,
        totalBytes: availableUpdate.apk.sizeBytes,
        percent: 100,
      });

      const allowed = await refreshInstallPermissionState();
      const installRes = await launchAndroidApkInstaller(
        localUri,
        availableUpdate.apk.downloadUrl
      );

      if (!installRes.launched) {
        setErrorMessage(
          installRes.errorMessage ||
            (!allowed
              ? 'Unduhan selesai. Aktifkan izin "Instal aplikasi tidak dikenal", lalu ketuk tombol Pasang Pembaruan Sekarang.'
              : 'Unduhan selesai. Ketuk Pasang Pembaruan Sekarang untuk melanjutkan.')
        );
      } else {
        void triggerFieldFeedback('success');
      }
    } catch (err: any) {
      cancelDownloadRef.current = null;
      const msg = String(err?.message || 'Gagal mengunduh berkas pembaruan.');
      if (/dibatalkan/i.test(msg)) {
        setDownloadPhase('idle');
        setDownloadProgress(null);
        setErrorMessage(null);
      } else {
        setDownloadPhase('error');
        setErrorMessage(msg);
        void triggerFieldFeedback('error');
      }
    }
  }, [availableUpdate, downloadPhase, refreshInstallPermissionState]);

  const cancelDownload = useCallback(() => {
    if (cancelDownloadRef.current) {
      cancelDownloadRef.current();
      cancelDownloadRef.current = null;
    }
    setDownloadPhase('idle');
    setDownloadProgress(null);
  }, []);

  const openUnknownSourcesSettings = useCallback(async () => {
    await openInstallUnknownAppsSettings();
  }, []);

  const value = useMemo<AppUpdateContextValue>(
    () => ({
      installedVersion: installedMeta.version,
      githubRepo: installedMeta.githubRepo,
      availableUpdate,
      lastCheckedAt,
      lastCheckSource,
      isChecking,
      isModalVisible,
      downloadPhase,
      downloadProgress,
      downloadedApkUri,
      errorMessage,
      canInstallPackages,
      checkForUpdate,
      openUpdateModal,
      dismissUpdateModal,
      startDownloadAndInstall,
      installReadyApk,
      cancelDownload,
      openUnknownSourcesSettings,
    }),
    [
      installedMeta.version,
      installedMeta.githubRepo,
      availableUpdate,
      lastCheckedAt,
      lastCheckSource,
      isChecking,
      isModalVisible,
      downloadPhase,
      downloadProgress,
      downloadedApkUri,
      errorMessage,
      canInstallPackages,
      checkForUpdate,
      openUpdateModal,
      dismissUpdateModal,
      startDownloadAndInstall,
      installReadyApk,
      cancelDownload,
      openUnknownSourcesSettings,
    ]
  );

  return <AppUpdateContext.Provider value={value}>{children}</AppUpdateContext.Provider>;
};

export function useAppUpdate(): AppUpdateContextValue {
  const ctx = useContext(AppUpdateContext);
  if (!ctx) {
    throw new Error('useAppUpdate harus digunakan di dalam <AppUpdateProvider>.');
  }
  return ctx;
}
