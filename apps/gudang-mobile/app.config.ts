import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import type { ConfigContext, ExpoConfig } from 'expo/config';
import { withAndroidManifest, type ConfigPlugin } from 'expo/config-plugins';

const DEFAULT_GITHUB_REPO = 'rajamasker07/toko-bangunan';
const APK_ARCHIVE_MIME = 'application/vnd.android.package-archive';

function computeAndroidVersionCode(semver: string): number {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(semver.trim());
  if (!match) return 10000;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  return major * 10000 + minor * 100 + patch;
}

/**
 * Menambahkan deklarasi <queries> untuk ACTION_VIEW file APK (content://)
 * agar PackageManager.queryIntentActivities di expo-file-system diizinkan
 * melihat Android Package Installer pada Android 11+ (API 30+).
 */
const withAndroidApkInstallerQueries: ConfigPlugin = (expoConfig) =>
  withAndroidManifest(expoConfig, (modConfig) => {
    const manifest = modConfig.modResults.manifest;
    if (!Array.isArray(manifest.queries)) {
      manifest.queries = [];
    }
    if (manifest.queries.length === 0) {
      manifest.queries.push({ intent: [] });
    }

    const queryBlock = manifest.queries[0];
    if (!Array.isArray(queryBlock.intent)) {
      queryBlock.intent = [];
    }

    const alreadyAdded = queryBlock.intent.some((intentItem) =>
      intentItem.data?.some((d) => d.$?.['android:mimeType'] === APK_ARCHIVE_MIME)
    );

    if (!alreadyAdded) {
      queryBlock.intent.push({
        action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
        data: [
          {
            $: {
              'android:scheme': 'content',
              'android:mimeType': APK_ARCHIVE_MIME,
            },
          },
        ],
      });
    }

    return modConfig;
  });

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
  const versionCode = computeAndroidVersionCode(meta.version);
  const githubRepo = (process.env.EXPO_PUBLIC_GITHUB_REPO || DEFAULT_GITHUB_REPO).trim();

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
      buildNumber: String(versionCode),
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
      versionCode,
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
        'android.permission.REQUEST_INSTALL_PACKAGES',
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
      withAndroidApkInstallerQueries as any,
    ],
    experiments: {
      typedRoutes: true,
    },
    extra: {
      appVersion: meta.version,
      versionCode,
      apiVersion: meta.apiVersion,
      appCommit: meta.commit,
      githubRepo,
      defaultApiUrl: process.env.EXPO_PUBLIC_API_URL || '',
      allowCleartext,
      ...(process.env.EXPO_PUBLIC_EAS_PROJECT_ID
        ? { eas: { projectId: process.env.EXPO_PUBLIC_EAS_PROJECT_ID } }
        : {}),
    },
  };
};
