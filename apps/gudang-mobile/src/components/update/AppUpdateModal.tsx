import React from 'react';
import {
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../context/ThemeContext';
import { useAppUpdate } from '../../context/AppUpdateContext';
import { useOfflineSync } from '../../context/OfflineSyncContext';
import { FieldButton } from '../ui/FieldButton';
import { formatFileSizeLabel } from '../../utils/appUpdater';
import { RADII } from '../../theme/tokens';

function formatPublishedDate(iso: string | null): string | null {
  if (!iso) return null;
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return null;
    return dt.toLocaleDateString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return null;
  }
}

export const AppUpdateModal: React.FC = () => {
  const { colors } = useAppTheme();
  const { pendingCount } = useOfflineSync();
  const {
    availableUpdate,
    isModalVisible,
    downloadPhase,
    downloadProgress,
    downloadedApkUri,
    errorMessage,
    canInstallPackages,
    dismissUpdateModal,
    startDownloadAndInstall,
    installReadyApk,
    cancelDownload,
    openUnknownSourcesSettings,
  } = useAppUpdate();

  if (!availableUpdate || !isModalVisible) {
    return null;
  }

  const isForce = availableUpdate.isForceUpdate;
  const isBusy = downloadPhase === 'downloading' || downloadPhase === 'verifying';
  const isReadyToInstall = downloadPhase === 'ready_to_install' && Boolean(downloadedApkUri);
  const publishedLabel = formatPublishedDate(availableUpdate.publishedAt);
  const sizeLabel = formatFileSizeLabel(availableUpdate.apk.sizeBytes);
  const percent = downloadProgress?.percent ?? 0;

  return (
    <Modal
      visible={isModalVisible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => {
        if (!isForce && !isBusy) {
          dismissUpdateModal();
        }
      }}
    >
      <View style={styles.backdrop}>
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.surface,
              borderColor: isForce ? colors.dangerBorder : colors.borderStrong,
              borderWidth: colors.borderWidth,
            },
          ]}
        >
          {/* Header Status & Ikon */}
          <View style={styles.headerRow}>
            <View
              style={[
                styles.iconBadge,
                {
                  backgroundColor: isForce ? colors.dangerSoft : colors.primarySoft,
                  borderColor: isForce ? colors.dangerBorder : colors.primaryBorder,
                  borderWidth: colors.borderWidth,
                },
              ]}
            >
              <Ionicons
                name={isForce ? 'shield-checkmark' : 'cloud-download-outline'}
                size={26}
                color={isForce ? colors.danger : colors.primary}
              />
            </View>

            <View style={styles.headerTextCol}>
              <View style={styles.pillRow}>
                <View
                  style={[
                    styles.statusPill,
                    {
                      backgroundColor: isForce ? colors.dangerSoft : colors.primarySoft,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.statusPillText,
                      { color: isForce ? colors.danger : colors.primary },
                    ]}
                  >
                    {isForce ? 'PEMBARUAN WAJIB' : 'PEMBARUAN TERSEDIA'}
                  </Text>
                </View>
                {availableUpdate.apk.matchedAbi ? (
                  <View
                    style={[
                      styles.abiPill,
                      {
                        backgroundColor: colors.surfaceAlt,
                        borderColor: colors.border,
                        borderWidth: 1,
                      },
                    ]}
                  >
                    <Text style={[styles.abiPillText, { color: colors.textMuted }]}>
                      {availableUpdate.apk.matchedAbi}
                    </Text>
                  </View>
                ) : null}
              </View>

              <Text style={[styles.title, { color: colors.text }]}>
                {availableUpdate.releaseTitle}
              </Text>
            </View>
          </View>

          {/* Info Versi & Ukuran APK */}
          <View
            style={[
              styles.versionBox,
              {
                backgroundColor: colors.surfaceAlt,
                borderColor: colors.border,
                borderWidth: colors.borderWidth,
              },
            ]}
          >
            <View style={styles.versionTransitionRow}>
              <Text style={[styles.versionOld, { color: colors.textMuted }]}>
                v{availableUpdate.currentVersion}
              </Text>
              <Ionicons name="arrow-forward" size={15} color={colors.primary} />
              <Text style={[styles.versionNew, { color: colors.success }]}>
                v{availableUpdate.latestVersion}
              </Text>
            </View>
            <Text style={[styles.metaSub, { color: colors.textSecondary }]}>
              {sizeLabel}
              {publishedLabel ? ` • ${publishedLabel}` : ''}
              {availableUpdate.apk.sha256 ? ' • SHA-256 Verified' : ''}
            </Text>
          </View>

          {isForce ? (
            <View
              style={[
                styles.noticeBox,
                {
                  backgroundColor: colors.dangerSoft,
                  borderColor: colors.dangerBorder,
                  borderWidth: 1,
                },
              ]}
            >
              <Ionicons name="alert-circle" size={18} color={colors.danger} />
              <Text style={[styles.noticeText, { color: colors.danger }]}>
                Versi saat ini sudah tidak didukung. Perbarui aplikasi sekarang untuk melanjutkan
                operasional gudang.
              </Text>
            </View>
          ) : null}

          {/* Catatan Rilis (Changelog) */}
          <Text style={[styles.changelogLabel, { color: colors.text }]}>
            Apa yang baru di v{availableUpdate.latestVersion}:
          </Text>
          <ScrollView
            style={[
              styles.changelogScroll,
              {
                backgroundColor: colors.surfaceAlt,
                borderColor: colors.border,
                borderWidth: colors.borderWidth,
              },
            ]}
            contentContainerStyle={styles.changelogContent}
            nestedScrollEnabled
          >
            <Text style={[styles.changelogText, { color: colors.textSecondary }]}>
              {availableUpdate.changelog}
            </Text>
          </ScrollView>

          {/* Panduan izin sumber tidak dikenal Android bila terdeteksi belum aktif */}
          {Platform.OS === 'android' && !canInstallPackages ? (
            <View
              style={[
                styles.noticeBox,
                {
                  backgroundColor: colors.warningSoft,
                  borderColor: colors.warningBorder,
                  borderWidth: 1,
                },
              ]}
            >
              <Ionicons name="settings-outline" size={18} color={colors.warning} />
              <View style={styles.flex}>
                <Text style={[styles.noticeText, { color: colors.warning }]}>
                  Android memerlukan izin &ldquo;Instal aplikasi tidak dikenal&rdquo; untuk memasang
                  pembaruan langsung dari dalam aplikasi.
                </Text>
                <Text
                  onPress={() => void openUnknownSourcesSettings()}
                  style={[styles.inlineLink, { color: colors.primary }]}
                >
                  Buka Pengaturan Izin Android →
                </Text>
              </View>
            </View>
          ) : null}

          {/* Progress Bar Unduhan / Verifikasi */}
          {isBusy || isReadyToInstall ? (
            <View style={styles.progressSection}>
              <View style={styles.progressHeader}>
                <Text style={[styles.progressLabel, { color: colors.text }]}>
                  {downloadPhase === 'verifying'
                    ? 'Memverifikasi tanda tangan SHA-256...'
                    : isReadyToInstall
                      ? 'Berkas APK siap dipasang'
                      : 'Mengunduh paket pembaruan...'}
                </Text>
                <Text style={[styles.progressPercent, { color: colors.primary }]}>{percent}%</Text>
              </View>

              <View
                style={[
                  styles.progressTrack,
                  { backgroundColor: colors.surfaceAlt, borderColor: colors.border },
                ]}
              >
                <View
                  style={[
                    styles.progressFill,
                    {
                      width: `${Math.min(100, Math.max(0, percent))}%`,
                      backgroundColor: isReadyToInstall ? colors.success : colors.primary,
                    },
                  ]}
                />
              </View>

              {downloadProgress && downloadProgress.totalBytes > 0 ? (
                <Text style={[styles.progressBytes, { color: colors.textMuted }]}>
                  {formatFileSizeLabel(downloadProgress.bytesWritten)} dari{' '}
                  {formatFileSizeLabel(downloadProgress.totalBytes)}
                </Text>
              ) : null}
            </View>
          ) : null}

          {/* Pesan Error */}
          {errorMessage ? (
            <View
              style={[
                styles.noticeBox,
                {
                  backgroundColor: colors.dangerSoft,
                  borderColor: colors.dangerBorder,
                  borderWidth: 1,
                },
              ]}
            >
              <Ionicons name="warning-outline" size={18} color={colors.danger} />
              <Text style={[styles.noticeText, { color: colors.danger }]}>{errorMessage}</Text>
            </View>
          ) : null}

          {/* Jaminan Keamanan Data Sesi & Offline */}
          <Text style={[styles.safeNote, { color: colors.textMuted }]}>
            {pendingCount > 0
              ? `Catatan: ${pendingCount} antrean mutasi offline & sesi login Anda tetap tersimpan aman selama proses update.`
              : 'Sesi login, PIN cepat, dan cermin katalog lokal tidak akan terhapus saat update.'}
          </Text>

          {/* Tombol Aksi */}
          <View style={styles.actionsStack}>
            {isBusy ? (
              !isForce ? (
                <FieldButton
                  label="Batalkan Unduhan"
                  variant="outline"
                  onPress={cancelDownload}
                  icon={<Ionicons name="close-circle-outline" size={19} color={colors.text} />}
                />
              ) : (
                <FieldButton label="Sedang Mengunduh..." loading disabled onPress={() => {}} />
              )
            ) : isReadyToInstall ? (
              <>
                <FieldButton
                  label="Pasang Pembaruan Sekarang"
                  onPress={() => void installReadyApk()}
                  icon={<Ionicons name="download-outline" size={20} color={colors.primaryText} />}
                />
                {!isForce ? (
                  <FieldButton
                    label="Tutup Sementara"
                    variant="outline"
                    compact
                    onPress={dismissUpdateModal}
                  />
                ) : null}
              </>
            ) : (
              <>
                <FieldButton
                  label={
                    Platform.OS === 'android'
                      ? `Unduh & Pasang (${sizeLabel})`
                      : 'Unduh Paket Rilis'
                  }
                  onPress={() => void startDownloadAndInstall()}
                  icon={
                    <Ionicons
                      name="cloud-download-outline"
                      size={20}
                      color={colors.primaryText}
                    />
                  }
                />
                {!isForce ? (
                  <FieldButton
                    label="Nanti Saja"
                    variant="outline"
                    compact
                    onPress={dismissUpdateModal}
                  />
                ) : null}
              </>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(2, 6, 23, 0.72)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 18,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    borderRadius: RADII.xl,
    padding: 18,
    gap: 12,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  iconBadge: {
    width: 50,
    height: 50,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTextCol: {
    flex: 1,
    gap: 4,
  },
  pillRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  statusPill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: RADII.pill,
  },
  statusPillText: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  abiPill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: RADII.pill,
  },
  abiPillText: {
    fontSize: 10,
    fontWeight: '700',
  },
  title: {
    fontSize: 17,
    fontWeight: '800',
  },
  versionBox: {
    borderRadius: RADII.lg,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
  },
  versionTransitionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  versionOld: {
    fontSize: 13,
    fontWeight: '700',
  },
  versionNew: {
    fontSize: 14,
    fontWeight: '800',
  },
  metaSub: {
    fontSize: 12,
    fontWeight: '600',
  },
  changelogLabel: {
    fontSize: 13,
    fontWeight: '700',
  },
  changelogScroll: {
    maxHeight: 175,
    borderRadius: RADII.lg,
  },
  changelogContent: {
    padding: 12,
  },
  changelogText: {
    fontSize: 13,
    lineHeight: 19,
  },
  noticeBox: {
    borderRadius: RADII.md,
    padding: 10,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  noticeText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '600',
  },
  inlineLink: {
    marginTop: 4,
    fontSize: 12,
    fontWeight: '800',
  },
  progressSection: {
    gap: 6,
  },
  progressHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  progressLabel: {
    fontSize: 12,
    fontWeight: '700',
  },
  progressPercent: {
    fontSize: 13,
    fontWeight: '800',
  },
  progressTrack: {
    height: 10,
    borderRadius: RADII.pill,
    borderWidth: 1,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: RADII.pill,
  },
  progressBytes: {
    fontSize: 11,
    textAlign: 'right',
  },
  safeNote: {
    fontSize: 11,
    lineHeight: 16,
    textAlign: 'center',
  },
  actionsStack: {
    gap: 8,
    marginTop: 2,
  },
});
