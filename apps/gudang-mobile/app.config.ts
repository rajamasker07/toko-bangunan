import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import type { ConfigContext, ExpoConfig } from 'expo/config';

function resolveRootVersionMeta() {
  let version = '1.1.0';
  let apiVersion = 'v1';

  const rootVersionCandidates = [
    path.resolve(__dirname, '../../version.json'),
    path.resolve(__dirname, '../version.json'),
  ];
  try {
    const rootVersionPath = rootVersionCandidates.find((p) => fs.existsSync(p));
    if (rootVersionPath) {
      const parsed = JSON.parse(fs.readFileSync(rootVersionPath, 'utf8'));
      if (parsed.version) version = String(parsed.version);
      if (parsed.apiVersion) apiVersion = String(parsed.apiVersion);
    }
  } catch {
    // fallback default
  }

  let commit = 'dev';
  try {
    commit = execSync('git rev-parse --short HEAD', {
      cwd: path.resolve(__dirname, '../..'),
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim();
  } catch {
    // ignore outside git
  }

  return { version, apiVersion, commit };
}

export default ({ config }: ConfigContext): ExpoConfig => {
  const meta = resolveRootVersionMeta();
  const allowCleartext = process.env.EXPO_PUBLIC_ALLOW_CLEARTEXT !== 'false';

  return {
    ...config,
    name: 'UD Sahabat Gudang',
    slug: 'udsahabat-gudang',
    version: meta.version,
    orientation: 'portrait',
    icon: './assets/icon.png',
    userInterfaceStyle: 'automatic',
    scheme: ['udsahabat', 'bangunjaya'],
    ios: {
      supportsTablet: true,
      bundleIdentifier: 'com.udsahabat.gudang',
      infoPlist: {
        NSFaceIDUsageDescription:
          'Digunakan untuk membuka kunci cepat aplikasi UD Sahabat Gudang tanpa mengetik ulang kata sandi.',
        NSAppTransportSecurity: {
          NSAllowsLocalNetworking: allowCleartext,
        },
      },
    },
    android: {
      package: 'com.udsahabat.gudang',
      adaptiveIcon: {
        foregroundImage: './assets/android-icon-foreground.png',
        backgroundImage: './assets/android-icon-background.png',
        monochromeImage: './assets/android-icon-monochrome.png',
        backgroundColor: '#0f172a',
      },
      permissions: [
        'android.permission.CAMERA',
        'android.permission.USE_BIOMETRIC',
        'android.permission.USE_FINGERPRINT',
        'android.permission.VIBRATE',
        'android.permission.WAKE_LOCK',
        'android.permission.POST_NOTIFICATIONS',
      ],
      intentFilters: [
        {
          action: 'VIEW',
          autoVerify: false,
          data: [
            { scheme: 'udsahabat', host: 'v' },
            { scheme: 'udsahabat', host: 'r' },
            { scheme: 'udsahabat', host: 'l' },
            { scheme: 'bangunjaya', host: 'v' },
            { scheme: 'bangunjaya', host: 'r' },
            { scheme: 'bangunjaya', host: 'l' },
          ],
          category: ['BROWSABLE', 'DEFAULT'],
        },
      ],
    },
    web: {
      bundler: 'metro',
      favicon: './assets/favicon.png',
    },
    plugins: [
      'expo-router',
      'expo-status-bar',
      [
        'expo-splash-screen',
        {
          image: './assets/splash-icon.png',
          imageWidth: 200,
          resizeMode: 'contain',
          backgroundColor: '#0f172a',
        },
      ],
      'expo-secure-store',
      'expo-sqlite',
      [
        'expo-local-authentication',
        {
          faceIDPermission:
            'Izinkan UD Sahabat Gudang menggunakan Face ID untuk membuka kunci cepat sesi aktif.',
        },
      ],
      [
        'expo-camera',
        {
          cameraPermission:
            'Izinkan UD Sahabat Gudang mengakses kamera untuk memindai barcode kemasan dan QR rak/tiket titipan.',
          microphonePermission: false,
          recordAudioAndroid: false,
        },
      ],
      [
        'expo-image-picker',
        {
          photosPermission:
            'Izinkan UD Sahabat Gudang mengakses galeri foto untuk melampirkan foto bukti muatan barang.',
          cameraPermission:
            'Izinkan UD Sahabat Gudang mengakses kamera untuk mengambil foto bukti muatan barang.',
        },
      ],
      [
        'expo-audio',
        {
          microphonePermission: false,
          recordAudioAndroid: false,
          enableBackgroundPlayback: false,
          enableBackgroundRecording: false,
        },
      ],
      [
        'expo-notifications',
        {
          icon: './assets/icon.png',
          color: '#d97706',
          defaultChannel: 'warehouse-alerts',
        },
      ],
      [
        'expo-build-properties',
        {
          android: {
            usesCleartextTraffic: allowCleartext,
          },
        },
      ],
    ],
    experiments: {
      typedRoutes: true,
    },
    extra: {
      appVersion: meta.version,
      apiVersion: meta.apiVersion,
      appCommit: meta.commit,
      defaultApiUrl: process.env.EXPO_PUBLIC_API_URL || '',
      allowCleartext,
      ...(process.env.EXPO_PUBLIC_EAS_PROJECT_ID
        ? { eas: { projectId: process.env.EXPO_PUBLIC_EAS_PROJECT_ID } }
        : {}),
    },
  };
};
