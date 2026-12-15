export interface SoftHoldRemainingInfo {
  remainingMs: number;
  totalSeconds: number;
  isExpired: boolean;
  isUrgent: boolean;
  formattedLabel: string;
}

export function getSoftHoldRemainingInfo(
  expiresAtIso: string | null | undefined,
  nowMs: number = Date.now()
): SoftHoldRemainingInfo {
  if (!expiresAtIso) {
    return {
      remainingMs: 0,
      totalSeconds: 0,
      isExpired: true,
      isUrgent: false,
      formattedLabel: 'HABIS WAKTU',
    };
  }

  const targetMs = new Date(expiresAtIso).getTime();
  if (!Number.isFinite(targetMs)) {
    return {
      remainingMs: 0,
      totalSeconds: 0,
      isExpired: true,
      isUrgent: false,
      formattedLabel: 'HABIS WAKTU',
    };
  }

  const remainingMs = Math.max(0, targetMs - nowMs);
  const totalSeconds = Math.floor(remainingMs / 1000);
  if (totalSeconds <= 0) {
    return {
      remainingMs: 0,
      totalSeconds: 0,
      isExpired: true,
      isUrgent: false,
      formattedLabel: 'HABIS WAKTU',
    };
  }

  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');

  const formattedLabel =
    hours > 0
      ? `${pad(hours)}j ${pad(minutes)}m ${pad(seconds)}d`
      : `${pad(minutes)}m ${pad(seconds)}d`;

  return {
    remainingMs,
    totalSeconds,
    isExpired: false,
    isUrgent: totalSeconds < 5 * 60,
    formattedLabel,
  };
}
