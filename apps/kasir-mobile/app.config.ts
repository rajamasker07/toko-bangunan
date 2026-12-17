import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import type { ConfigContext, ExpoConfig } from 'expo/config';

function computeAndroidVersionCode(semver: string): number {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(semver.trim());
  if (!match) return 10000;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  return major * 10000 + minor * 100 + patch;
}

function resolveRootVersionMeta() {
  let version = '1.3.2';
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

  return {
    ...config,
    name: 'UD Sahabat Kasir',
    slug: 'udsahabat-kasir',
    version: meta.version,
    orientation: 'landscape',
    icon: './assets/icon.png',
    userInterfaceStyle: 'light',
    scheme: 'udsahabat-kasir',
    ios: {
      supportsTablet: true,
      bundleIdentifier: 'com.udsahabat.kasir',
      buildNumber: String(versionCode),
      infoPlist: {
        NSAppTransportSecurity: {
          NSAllowsLocalNetworking: allowCleartext,
        },
      },
    },
    android: {
      package: 'com.udsahabat.kasir',
      versionCode,
      adaptiveIcon: {
        foregroundImage: './assets/android-icon-foreground.png',
        backgroundImage: './assets/android-icon-background.png',
        monochromeImage: './assets/android-icon-monochrome.png',
        backgroundColor: '#0f172a',
      },
      permissions: [
        'android.permission.CAMERA',
        'android.permission.VIBRATE',
        'android.permission.WAKE_LOCK',
        'android.permission.BLUETOOTH',
        'android.permission.BLUETOOTH_ADMIN',
        'android.permission.BLUETOOTH_CONNECT',
        'android.permission.BLUETOOTH_SCAN',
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
      [
        'expo-camera',
        {
          cameraPermission:
            'Izinkan UD Sahabat Kasir mengakses kamera untuk memindai barcode produk.',
          microphonePermission: false,
          recordAudioAndroid: false,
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
    extra: {
      appVersion: meta.version,
      versionCode,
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
