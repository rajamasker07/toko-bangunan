import { preferencesStore } from '../storage/preferences';

export type FeedbackType = 'success' | 'error' | 'warning' | 'tap';

let successPlayer: any = null;
let errorPlayer: any = null;

async function ensureAudioPlayers() {
  if (successPlayer && errorPlayer) return;
  try {
    const expoAudio = await import('expo-audio');
    if (typeof expoAudio.createAudioPlayer !== 'function') return;

    if (!successPlayer) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const src = require('../../assets/sounds/beep-success.wav');
      successPlayer = expoAudio.createAudioPlayer(src);
    }
    if (!errorPlayer) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const src = require('../../assets/sounds/beep-error.wav');
      errorPlayer = expoAudio.createAudioPlayer(src);
    }
  } catch {
    // Abaikan di lingkungan non-native / headless
  }
}

async function playAudioTone(kind: 'success' | 'error') {
  try {
    await ensureAudioPlayers();
    const player = kind === 'success' ? successPlayer : errorPlayer;
    if (!player) return;
    if (typeof player.seekTo === 'function') {
      await player.seekTo(0);
    }
    if (typeof player.play === 'function') {
      player.play();
    }
  } catch {
    // Jangan ganggu alur operasional jika audio gagal
  }
}

async function triggerHaptic(type: FeedbackType) {
  try {
    const Haptics = await import('expo-haptics');
    if (type === 'success') {
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } else if (type === 'error') {
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    } else if (type === 'warning') {
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    } else {
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    }
  } catch {
    // Abaikan di emulator/non-native
  }
}

/**
 * Feedback ergonomi medan gudang (F2): kombinasikan audio beep lokal + getaran haptik
 * sesuai preferensi operator.
 */
export async function triggerFieldFeedback(type: FeedbackType): Promise<void> {
  const prefs = preferencesStore.getAll();
  const tasks: Promise<void>[] = [];

  if (prefs.hapticsEnabled) {
    tasks.push(triggerHaptic(type));
  }

  if (prefs.soundEnabled && (type === 'success' || type === 'error' || type === 'warning')) {
    tasks.push(playAudioTone(type === 'success' ? 'success' : 'error'));
  }

  await Promise.allSettled(tasks);
}
