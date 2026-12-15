import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { CatalogStockBrowser } from '../../src/components/CatalogStockBrowser';
import { kasirApi } from '../../src/services/apiClient';
import { sortStorageSites } from '../../src/utils/siteStock';

export default function KasirStockCheckScreen() {
  const { data: sites = [] } = useQuery({
    queryKey: ['sites'],
    queryFn: () => kasirApi.getSites(),
  });

  const sortedSites = useMemo(
    () => sortStorageSites(sites.filter((s) => s.is_active !== false)),
    [sites]
  );

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <View style={styles.iconBox}>
          <Ionicons name="layers" size={18} color="#f59e0b" />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Cek Stok Gudang &amp; Toko Utama</Text>
          <Text style={styles.subtitle}>
            Pantau stok fisik, barang titipan (TTP), soft-hold nota (P-...), dan Stok Bebas Jual di{' '}
            {sortedSites.length || 1} lokasi aktif.
          </Text>
        </View>
      </View>

      <View style={styles.browserCard}>
        <CatalogStockBrowser
          sites={sortedSites}
          canAddToOrder={false}
          showSiteFilterBar
          showPhysicalDetail
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 12, gap: 10 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#ffffff',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  iconBox: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: '#0f172a',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { fontSize: 16, fontWeight: '800', color: '#0f172a' },
  subtitle: { fontSize: 12, color: '#64748b', marginTop: 1 },
  browserCard: {
    flex: 1,
    backgroundColor: '#ffffff',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    overflow: 'hidden',
  },
});
