/**
 * Utilitas pengambilan & kompresi otomatis foto bukti muatan (POD) — Issue #17.
 * Menargetkan ukuran akhir ~150–250 KB (JPEG) sebelum diunggah ke server LAN.
 * Dirancang aman untuk Node (unit test), Expo Go SDK 58, Expo Dev Build, dan Web.
 */

export const POD_PHOTO_TARGET_MAX_BYTES = 250 * 1024; // 250 KB
export const POD_PHOTO_MAX_DIMENSION = 1280;

export interface CompressionAttemptPlan {
  maxWidth: number;
  quality: number;
}

export interface CompressedPodPhoto {
  uri: string;
  width: number;
  height: number;
  sizeBytes: number | null;
  mimeType: 'image/jpeg';
  fileName: string;
}

export interface PickPodPhotoOutcome {
  status: 'ok' | 'cancelled' | 'permission-denied' | 'error';
  photo?: CompressedPodPhoto;
  message?: string;
}

/**
 * Menghitung dimensi resize proporsional dengan batas sisi terpanjang `maxDimension`.
 */
export function computeResizeDimensions(
  width: number,
  height: number,
  maxDimension: number = POD_PHOTO_MAX_DIMENSION
): { width: number; height: number } | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  const longest = Math.max(width, height);
  if (longest <= maxDimension) {
    return { width: Math.round(width), height: Math.round(height) };
  }
  const ratio = maxDimension / longest;
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
  };
}

/**
 * Rencana kompresi bertahap agar ukuran akhir tetap tajam namun efisien (~150–250 KB).
 */
export function getPodCompressionPlans(): CompressionAttemptPlan[] {
  return [
    { maxWidth: 1280, quality: 0.7 },
    { maxWidth: 1080, quality: 0.56 },
    { maxWidth: 960, quality: 0.44 },
  ];
}

export function formatBytesCompact(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) {
    return '-';
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${Math.round(kb)} KB`;
  }
  return `${(kb / 1024).toFixed(2)} MB`;
}

function safeRequire(name: 'expo-image-picker' | 'expo-image-manipulator' | 'expo-file-system'): any {
  try {
    if (name === 'expo-image-picker') return require('expo-image-picker');
    if (name === 'expo-image-manipulator') return require('expo-image-manipulator');
    if (name === 'expo-file-system') return require('expo-file-system');
    return null;
  } catch {
    return null;
  }
}

async function measureLocalFileSize(uri: string): Promise<number | null> {
  const FileSystem = safeRequire('expo-file-system');
  try {
    // Expo SDK 58 mendukung File class baru maupun getInfoAsync legacy
    if (FileSystem?.File) {
      const f = new FileSystem.File(uri);
      if (typeof f.size === 'number' && Number.isFinite(f.size) && f.size > 0) {
        return f.size;
      }
    }
    if (typeof FileSystem?.getInfoAsync === 'function') {
      const info = await FileSystem.getInfoAsync(uri);
      if (info?.exists && typeof info.size === 'number') {
        return info.size;
      }
    }
  } catch {
    // Fallback ke fetch blob (mis. di Web)
  }

  try {
    const resp = await fetch(uri);
    const blob = await resp.blob();
    return typeof blob?.size === 'number' ? blob.size : null;
  } catch {
    return null;
  }
}

/**
 * Mengompresi gambar sumber secara adaptif ke format JPEG dengan target <= 250 KB.
 */
export async function compressPodPhoto(
  sourceUri: string,
  origWidth?: number,
  origHeight?: number
): Promise<CompressedPodPhoto> {
  const Manipulator = safeRequire('expo-image-manipulator');
  const fileName = `pod-photo-${Date.now()}.jpg`;

  if (!Manipulator?.manipulateAsync) {
    const sizeBytes = await measureLocalFileSize(sourceUri);
    return {
      uri: sourceUri,
      width: origWidth || 0,
      height: origHeight || 0,
      sizeBytes,
      mimeType: 'image/jpeg',
      fileName,
    };
  }

  const plans = getPodCompressionPlans();
  let bestResult: CompressedPodPhoto | null = null;

  for (const plan of plans) {
    const actions: Array<Record<string, unknown>> = [];
    if (origWidth && origHeight) {
      const resized = computeResizeDimensions(origWidth, origHeight, plan.maxWidth);
      if (resized && (resized.width < origWidth || resized.height < origHeight)) {
        actions.push({ resize: { width: resized.width, height: resized.height } });
      }
    } else {
      actions.push({ resize: { width: plan.maxWidth } });
    }

    const manipulated = await Manipulator.manipulateAsync(sourceUri, actions, {
      compress: plan.quality,
      format: Manipulator.SaveFormat?.JPEG ?? 'jpeg',
    });

    const sizeBytes = await measureLocalFileSize(manipulated.uri);
    bestResult = {
      uri: manipulated.uri,
      width: manipulated.width || origWidth || 0,
      height: manipulated.height || origHeight || 0,
      sizeBytes,
      mimeType: 'image/jpeg',
      fileName,
    };

    if (sizeBytes !== null && sizeBytes <= POD_PHOTO_TARGET_MAX_BYTES) {
      return bestResult;
    }
  }

  return bestResult!;
}

/**
 * Membuka kamera atau galeri untuk memilih foto bukti muatan (opsional) dan otomatis mengompresinya.
 */
export async function pickAndCompressPodPhoto(
  source: 'camera' | 'gallery'
): Promise<PickPodPhotoOutcome> {
  const ImagePicker = safeRequire('expo-image-picker');
  if (!ImagePicker) {
    return {
      status: 'error',
      message: 'Modul kamera/galeri belum tersedia pada build aplikasi ini.',
    };
  }

  try {
    if (source === 'camera') {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm?.granted) {
        return {
          status: 'permission-denied',
          message: 'Izin kamera ditolak. Aktifkan izin kamera di Pengaturan HP untuk memotret muatan.',
        };
      }
    } else {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm?.granted) {
        return {
          status: 'permission-denied',
          message: 'Izin galeri ditolak. Aktifkan izin foto di Pengaturan HP untuk memilih gambar.',
        };
      }
    }

    const pickerOptions = {
      mediaTypes: ImagePicker.MediaTypeOptions?.Images ?? ['images'],
      allowsEditing: false,
      quality: 0.85,
      exif: false,
    };

    const result =
      source === 'camera'
        ? await ImagePicker.launchCameraAsync(pickerOptions)
        : await ImagePicker.launchImageLibraryAsync(pickerOptions);

    if (result?.canceled || !Array.isArray(result?.assets) || result.assets.length === 0) {
      return { status: 'cancelled' };
    }

    const asset = result.assets[0];
    if (!asset?.uri) {
      return { status: 'error', message: 'Gagal membaca gambar yang dipilih.' };
    }

    const compressed = await compressPodPhoto(asset.uri, asset.width, asset.height);
    return { status: 'ok', photo: compressed };
  } catch (err: any) {
    return {
      status: 'error',
      message: err?.message || 'Gagal mengambil atau mengompresi foto muatan.',
    };
  }
}
