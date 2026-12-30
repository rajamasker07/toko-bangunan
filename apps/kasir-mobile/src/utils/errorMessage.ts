const TECHNICAL_PATTERN =
  /failed to fetch|network request failed|load failed|econnrefused|enotfound|econnreset|etimedout|err_network|typeerror|syntaxerror|unexpected token|json parse|abort|socket hang up|networkerror|sql|relation "|column "|constraint|permintaan gagal \(\d+\)/i;

const CREDENTIAL_PATTERN =
  /invalid credential|wrong password|invalid password|incorrect password|invalid username|user not found|username atau password salah|password salah|kata sandi salah/i;

const PIN_PATTERN = /invalid pin|wrong pin|pin salah|pin tidak valid/i;

export function getFriendlyErrorMessage(
  err: unknown,
  fallback = 'Terjadi kendala. Silakan coba lagi.'
): string {
  const obj = (err && typeof err === 'object' ? err : null) as {
    message?: unknown;
    status?: unknown;
    code?: unknown;
    name?: unknown;
  } | null;

  const rawMessage = typeof err === 'string'
    ? err.trim()
    : typeof obj?.message === 'string'
      ? obj.message.trim()
      : '';
  const status = typeof obj?.status === 'number' ? obj.status : undefined;
  const code = typeof obj?.code === 'string' ? obj.code.trim().toUpperCase() : '';
  const errName = typeof obj?.name === 'string' ? obj.name : '';

  if (code === 'NETWORK_TIMEOUT' || errName === 'AbortError' || /timeout|timed out/i.test(rawMessage)) {
    return 'Koneksi ke server terlalu lama (timeout). Periksa jaringan toko lalu coba lagi.';
  }

  if (
    code === 'NETWORK_ERROR' ||
    /failed to fetch|network request failed|load failed|econnrefused|enotfound|econnreset|etimedout|err_network|socket hang up|networkerror/i.test(
      rawMessage
    )
  ) {
    return 'Tidak dapat terhubung ke server toko. Periksa koneksi Wi-Fi/jaringan atau alamat server.';
  }

  if (code === 'INVALID_PIN' || PIN_PATTERN.test(rawMessage)) {
    return 'PIN Shift salah atau tidak terdaftar. Silakan periksa kembali.';
  }

  if (
    code === 'INVALID_CREDENTIALS' ||
    code === 'WRONG_PASSWORD' ||
    CREDENTIAL_PATTERN.test(rawMessage)
  ) {
    return 'Username atau kata sandi salah. Silakan periksa kembali.';
  }

  if (code === 'TOKEN_EXPIRED' || code === 'SESSION_EXPIRED' || code === 'INVALID_TOKEN') {
    return 'Sesi Anda telah berakhir. Silakan masuk kembali.';
  }

  if (status === 401) {
    if (rawMessage && !TECHNICAL_PATTERN.test(rawMessage)) {
      return rawMessage;
    }
    return 'Username atau kata sandi salah, atau sesi Anda telah berakhir.';
  }

  if (code === 'ROLE_NOT_ALLOWED_FOR_POS_PIN' && rawMessage && !TECHNICAL_PATTERN.test(rawMessage)) {
    return rawMessage;
  }

  if (status === 403 || code === 'FORBIDDEN') {
    return 'Anda tidak memiliki izin untuk melakukan tindakan ini.';
  }

  if (status === 429) {
    return 'Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.';
  }

  if (status === 503 || code === 'FEATURE_DISABLED') {
    if (rawMessage && !TECHNICAL_PATTERN.test(rawMessage)) {
      return rawMessage;
    }
    return 'Fitur sedang dinonaktifkan sementara oleh admin.';
  }

  if (status !== undefined && status >= 500) {
    return 'Server toko sedang mengalami gangguan. Coba beberapa saat lagi.';
  }

  if (status === 404) {
    if (rawMessage && !TECHNICAL_PATTERN.test(rawMessage)) {
      return rawMessage;
    }
    return 'Data yang dicari tidak ditemukan.';
  }

  if (rawMessage && !TECHNICAL_PATTERN.test(rawMessage)) {
    return rawMessage;
  }

  return fallback;
}
