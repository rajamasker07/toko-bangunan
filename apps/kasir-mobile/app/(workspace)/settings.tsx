import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { getRoleDisplayLabel } from '@sahabat/shared/rbac';
import { PrinterSettingsContent } from '../../src/components/PrinterSettingsModal';
import { useAuth } from '../../src/context/AuthContext';
import { usePrinter } from '../../src/context/PrinterContext';
import { getServerOrigin } from '../../src/services/apiClient';

export default function SettingsScreen() {
  const { user } = useAuth();
  const { preferences, hardwareStatus } = usePrinter();
  const isPrinterReady =
    Boolean(preferences.printerAddress) && hardwareStatus.supported && hardwareStatus.enabled;

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <View style={styles.iconBox}>
          <Ionicons name="settings" size={20} color="#f59e0b" />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Konfigurasi Perangkat &amp; Aplikasi</Text>
          <Text style={styles.subtitle}>
            Atur printer thermal Bluetooth, ukuran kertas, dan cek informasi perangkat kasir.
          </Text>
        </View>
        <View
          style={[
            styles.statusPill,
            { backgroundColor: isPrinterReady ? '#dcfce7' : '#fef3c7' },
          ]}
        >
          <View
            style={[
              styles.statusDot,
              { backgroundColor: isPrinterReady ? '#16a34a' : '#d97706' },
            ]}
          />
          <Text
            style={[
              styles.statusText,
              { color: isPrinterReady ? '#166534' : '#92400e' },
            ]}
          >
            {preferences.printerName
              ? `${preferences.printerName} • ${preferences.paperWidth}mm`
              : `Printer belum dipilih (${preferences.paperWidth}mm)`}
          </Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent}>
        <View style={styles.sectionCard}>
          <View style={styles.sectionHeader}>
            <Ionicons name="print-outline" size={18} color="#0f172a" />
            <Text style={styles.sectionTitle}>Mini Thermal Printer Bluetooth</Text>
          </View>
          <PrinterSettingsContent />
        </View>

        <View style={styles.sectionCard}>
          <View style={styles.sectionHeader}>
            <Ionicons name="information-circle-outline" size={18} color="#0f172a" />
            <Text style={styles.sectionTitle}>Informasi Akun &amp; Server</Text>
          </View>
          <View style={styles.infoGrid}>
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>Operator Aktif</Text>
              <Text style={styles.infoValue}>
                {user ? `${user.full_name} (${getRoleDisplayLabel(user.role)})` : '-'}
              </Text>
            </View>
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>Username</Text>
              <Text style={styles.infoValue}>{user?.username || '-'}</Text>
            </View>
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>Server API</Text>
              <Text style={styles.infoValue}>{getServerOrigin()}</Text>
            </View>
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 12, gap: 10 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#ffffff',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexWrap: 'wrap',
  },
  iconBox: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: '#0f172a',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { fontSize: 17, fontWeight: '800', color: '#0f172a' },
  subtitle: { fontSize: 12, color: '#64748b', marginTop: 2 },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
  },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  statusText: { fontSize: 12, fontWeight: '800' },
  scrollContent: { gap: 12, paddingBottom: 24 },
  sectionCard: {
    backgroundColor: '#f8fafc',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    overflow: 'hidden',
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#ffffff',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  sectionTitle: { fontSize: 15, fontWeight: '800', color: '#0f172a' },
  infoGrid: { padding: 14, gap: 10, backgroundColor: '#ffffff' },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 4,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  infoLabel: { fontSize: 13, fontWeight: '600', color: '#64748b' },
  infoValue: { fontSize: 13, fontWeight: '700', color: '#0f172a', flexShrink: 1, textAlign: 'right' },
});
