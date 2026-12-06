/**
 * Utilitas pengambilan & kompresi otomatis foto bukti muatan (POD) — Issue #17.
 * Menargetkan ukuran akhir ~150–250 KB (JPEG) sebelum diunggah ke server LAN.
 * Dirancang aman untuk Node (unit test), Expo Go SDK 58, Expo Dev Build, dan Web.
 */

import { hasExpoNativeModule } from './optionalNative';

export const POD_PHOTO_TARGET_MAX_BYTES = 250 * 1024; // 250 KB
export const POD_PHOTO_MAX_DIMENSION = 1280;

export interface CompressionAttemptPlan {
  maxWidth: number;
  quality: number;
}

export interface CompressedPodPhoto {
  uri: string;
  base64?: string | null;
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

/**
 * Opsi non-deprecated untuk expo-image-picker SDK 58 (memakai array MediaType `['images']`,
 * bukan `ImagePicker.MediaTypeOptions` yang sudah deprecated).
 */
export function buildGalleryPickerOptions() {
  return {
    mediaTypes: ['images'] as Array<'images'>,
    allowsEditing: false,
    quality: 0.85,
    exif: false,
  };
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
    if (name === 'expo-image-picker') {
      if (!hasExpoNativeModule('ExponentImagePicker')) return null;
      return require('expo-image-picker');
    }
    if (name === 'expo-image-manipulator') {
      if (!hasExpoNativeModule('ExpoImageManipulator')) return null;
      return require('expo-image-manipulator');
    }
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
 * Menggunakan API kontekstual modern SDK 58 (`ImageManipulator.manipulate`) dengan pelepasan
 * memori eksplisit (`release()`), serta fallback aman bila diperlukan.
 */
export async function compressPodPhoto(
  sourceUri: string,
  origWidth?: number,
  origHeight?: number,
  fallbackBase64?: string | null
): Promise<CompressedPodPhoto> {
  const ManipulatorMod = safeRequire('expo-image-manipulator');
  const fileName = `pod-photo-${Date.now()}.jpg`;
  const jpegFormat = ManipulatorMod?.SaveFormat?.JPEG ?? 'jpeg';
  const contextualApi = ManipulatorMod?.ImageManipulator;

  if (!contextualApi?.manipulate && typeof ManipulatorMod?.manipulateAsync !== 'function') {
    const cleanBase64 = typeof fallbackBase64 === 'string' && fallbackBase64 ? fallbackBase64 : null;
    const sizeBytes = cleanBase64
      ? Math.floor((cleanBase64.length * 3) / 4)
      : await measureLocalFileSize(sourceUri);
    return {
      uri: sourceUri,
      base64: cleanBase64,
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
    let targetResize: { width: number; height?: number } | null = null;
    if (origWidth && origHeight) {
      const resized = computeResizeDimensions(origWidth, origHeight, plan.maxWidth);
      if (resized && (resized.width < origWidth || resized.height < origHeight)) {
        targetResize = { width: resized.width, height: resized.height };
      }
    } else {
      targetResize = { width: plan.maxWidth };
    }

    let outUri = sourceUri;
    let outBase64: string | null = null;
    let outWidth = origWidth || 0;
    let outHeight = origHeight || 0;

    if (typeof contextualApi?.manipulate === 'function') {
      const context = contextualApi.manipulate(sourceUri);
      let imageRef: any = null;
      try {
        if (targetResize) {
          context.resize(targetResize);
        }
        imageRef = await context.renderAsync();
        const saved = await imageRef.saveAsync({
          compress: plan.quality,
          format: jpegFormat,
          base64: true,
        });
        outUri = saved.uri;
        outBase64 = typeof saved.base64 === 'string' && saved.base64 ? saved.base64 : null;
        outWidth = saved.width || outWidth;
        outHeight = saved.height || outHeight;
      } finally {
        try {
          imageRef?.release?.();
        } catch {}
        try {
          context?.release?.();
        } catch {}
      }
    } else {
      const actions = targetResize ? [{ resize: targetResize }] : [];
      const manipulated = await ManipulatorMod.manipulateAsync(sourceUri, actions, {
        compress: plan.quality,
        format: jpegFormat,
        base64: true,
      });
      outUri = manipulated.uri;
      outBase64 =
        typeof manipulated.base64 === 'string' && manipulated.base64 ? manipulated.base64 : null;
      outWidth = manipulated.width || outWidth;
      outHeight = manipulated.height || outHeight;
    }

    const sizeBytes = outBase64
      ? Math.floor((outBase64.length * 3) / 4)
      : await measureLocalFileSize(outUri);
    bestResult = {
      uri: outUri,
      base64: outBase64,
      width: outWidth,
      height: outHeight,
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
 * Memilih foto bukti muatan dari Galeri (`PickVisualMedia`) menggunakan opsi non-deprecated SDK 58,
 * lalu otomatis mengompresinya ke ~150–250 KB.
 * Catatan: Pengambilan dari Kamera menggunakan `PodCameraModal` berbasis `expo-camera` in-app
 * agar bebas dari crash `FileUriExposedException` (`ImagePickerFileProvider` ScopedContext) di Expo Go Android.
 */
export async function pickAndCompressPodPhotoFromGallery(): Promise<PickPodPhotoOutcome> {
  const ImagePicker = safeRequire('expo-image-picker');
  if (!ImagePicker?.launchImageLibraryAsync) {
    return {
      status: 'error',
      message: 'Modul galeri foto belum tersedia pada build aplikasi ini.',
    };
  }

  try {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm?.granted) {
      return {
        status: 'permission-denied',
        message: 'Izin galeri ditolak. Aktifkan izin foto di Pengaturan HP untuk memilih gambar.',
      };
    }

    const result = await ImagePicker.launchImageLibraryAsync(buildGalleryPickerOptions());

    if (result?.canceled || !Array.isArray(result?.assets) || result.assets.length === 0) {
      return { status: 'cancelled' };
    }

    const asset = result.assets[0];
    if (!asset?.uri) {
      return { status: 'error', message: 'Gagal membaca gambar yang dipilih dari galeri.' };
    }

    const compressed = await compressPodPhoto(asset.uri, asset.width, asset.height);
    return { status: 'ok', photo: compressed };
  } catch (err: any) {
    return {
      status: 'error',
      message: err?.message || 'Gagal memilih atau mengompresi foto dari galeri.',
    };
  }
}
