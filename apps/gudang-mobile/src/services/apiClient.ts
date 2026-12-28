import { SECURE_KEYS, secureStorage } from '../storage/secureStorage';
import { preferencesStore } from '../storage/preferences';
import type { FeatureFlag } from '@sahabat/shared/feature-flags';
import type {
  AddGoodsReceiptItemRequest,
  AdjustStockRequest,
  AdjustStockResponse,
  ApproveStockOpnameRequest,
  AssignVariantToLocationRequest,
  AuthMePayload,
  AuthSessionPayload,
  BarcodeLookupPayload,
  BrandItem,
  CatalogDeltaSyncPayload,
  CatalogProductItem,
  CategoryTreeNode,
  CompletePickupTicketRequest,
  HandoverPickupTicketRequest,
  CreateGoodsReceiptRequest,
  CreateGoodsIssueRequest,
  CreateStockOpnameSessionRequest,
  CreateStockTransferRequest,
  CreateWarehouseLocationRequest,
  DashboardSummaryPayload,
  GoodsIssueDetailPayload,
  GoodsIssueListFilters,
  GoodsIssueListResponse,
  GoodsIssueSummaryStats,
  GoodsReceiptDetailPayload,
  GoodsReceiptListFilters,
  GoodsReceiptListResponse,
  GoodsReceiptSummaryStats,
  MediaUploadPurpose,
  MoveVariantLocationRequest,
  NotificationListFilters,
  NotificationListResponse,
  NotificationPreferencesPayload,
  NotificationUnreadCountPayload,
  OpnameApprovalConfig,
  PickupReservationRequest,
  PickupTicketListFilters,
  PickupTicketListResponse,
  ProductListFilters,
  ReceiveGoodsReceiptRequest,
  RecordOpnameItemCountRequest,
  RegisterPushTokenRequest,
  RegisteredPushTokenItem,
  RejectStockOpnameRequest,
  ReservationAlertStats,
  ReservationDetailPayload,
  ReservationListFilters,
  ReservationListResponse,
  ReservationPickupCoupon,
  ReservationPickupCouponListFilters,
  ReservationPickupCouponListResponse,
  RedeemReservationPickupCouponRequest,
  RunNotificationCheckResponse,
  SendTestNotificationResponse,
  ShiftOperatorItem,
  ShiftPinStatusPayload,
  StockAlertsResponse,
  StockMovementsFilters,
  StockMovementsListResponse,
  StockOpnameDashboardSummary,
  StockOpnameListFilters,
  StockOpnameListResponse,
  StockOpnameSessionDetail,
  StockTransfer,
  StockTransferListFilters,
  StockTransferListResponse,
  StorageSite,
  StorageSiteListFilters,
  SubmitStockOpnameRequest,
  SupplierOptionItem,
  SupplierSalesItem,
  SyncVariantLocationsRequest,
  SystemVersionPayload,
  UpdateNotificationPreferencesRequest,
  UpdateVariantRequest,
  UpdateVariantResponse,
  UpdateWarehouseLocationRequest,
  UploadedMediaResult,
  VariantDetailPayload,
  VariantLocationsResponse,
  VariantVelocityDetailResponse,
  WarehouseLocationDetail,
  WarehouseLocationListFilters,
  WarehouseLocationListResponse,
  WarehouseLocationSummaryStats,
  WarehousePickupTicket,
} from '../types';

const SESSION_ERROR_CODES = new Set([
  'TOKEN_EXPIRED',
  'TOKEN_INVALID',
  'TOKEN_MISSING',
  'TOKEN_REPLAY_DETECTED',
  'INVALID_REFRESH_TOKEN',
  'USER_NOT_FOUND',
  'SESSION_REVOKED',
  'SESSION_INVALIDATED',
  'ACCOUNT_INACTIVE',
  'UNAUTHORIZED',
]);

const DEFAULT_TIMEOUT_MS = 15_000;

export class ApiError extends Error {
  status: number;
  code?: string;
  details?: unknown;

  constructor(message: string, status: number, code?: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function isFeatureDisabledError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { status?: unknown; code?: unknown };
  return candidate.status === 503 || candidate.code === 'FEATURE_DISABLED';
}

export function isNetworkOfflineError(err: unknown): boolean {
  if (err instanceof ApiError) {
    return (
      err.status === 0 ||
      err.code === 'NETWORK_ERROR' ||
      err.code === 'NETWORK_TIMEOUT'
    );
  }
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    return (
      msg.includes('network request failed') ||
      msg.includes('failed to fetch') ||
      msg.includes('tidak dapat menjangkau server') ||
      msg.includes('timeout')
    );
  }
  return false;
}

let inFlightRefreshPromise: Promise<AuthSessionPayload> | null = null;
let authSessionEpoch = 0;
let isHandlingUnauthorized = false;
let unauthorizedHandler: ((message?: string) => void) | null = null;
let tokensRefreshedHandler: ((session: AuthSessionPayload) => void) | null = null;
let latestServerVersion: string | null = null;

function getDefaultPlatformServerUrl(): string {
  const envUrl =
    typeof process !== 'undefined' ? process.env?.EXPO_PUBLIC_API_URL?.trim() : undefined;
  if (envUrl) return envUrl.replace(/\/+$/, '');

  // Saat dibuka melalui Expo Web di browser pada dev server Metro (8081), gunakan origin yang sama
  // karena metro.config.js meneruskan `/api/*` langsung ke backend lokal (anti masalah firewall/CORS).
  if (
    typeof document !== 'undefined' &&
    typeof window !== 'undefined' &&
    window.location?.origin
  ) {
    if (window.location.port === '8081') {
      return window.location.origin.replace(/\/+$/, '');
    }
    if (window.location.hostname) {
      return `http://${window.location.hostname}:5000`;
    }
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ConstantsModule = require('expo-constants');
    const Constants = ConstantsModule?.default ?? ConstantsModule;
    const hostUri: string | undefined =
      Constants?.expoConfig?.hostUri ||
      Constants?.manifest2?.extra?.expoClient?.hostUri ||
      Constants?.manifest2?.extra?.expoGo?.debuggerHost ||
      Constants?.manifest?.debuggerHost;
    if (hostUri && typeof hostUri === 'string') {
      const cleanHostUri = hostUri.trim().replace(/^https?:\/\//, '').split('/')[0];
      if (cleanHostUri && !cleanHostUri.startsWith('localhost') && !cleanHostUri.startsWith('127.0.0.1')) {
        // Gunakan host:port Metro (mis. http://10.0.0.42:8081) yang sudah pasti terbuka di firewall
        // dan diproksikan ke backend 127.0.0.1:5000 oleh metro.config.js.
        return cleanHostUri.includes(':') ? `http://${cleanHostUri}` : `http://${cleanHostUri}:5000`;
      }
    }
  } catch {
    // Node CLI / Web
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rn = require('react-native');
    if (rn?.Platform?.OS === 'android') {
      return 'http://10.0.2.2:5000';
    }
  } catch {
    // Node CLI / Web
  }
  return 'http://localhost:5000';
}

export function getServerOrigin(): string {
  const saved = preferencesStore.getAll().serverUrl?.trim();
  if (saved) return saved.replace(/\/+$/, '');
  return getDefaultPlatformServerUrl();
}

export function getApiBaseUrl(): string {
  const origin = getServerOrigin();
  if (origin.endsWith('/api/v1') || origin.endsWith('/api')) {
    return origin;
  }
  return `${origin}/api/v1`;
}

/**
 * Mengubah path relatif media dari backend (`/api/v1/media/:id/file?exp=...&sig=...`)
 * menjadi URL lengkap berbasis server origin aktif (tahan perubahan IP LAN).
 */
export function resolveServerAssetUrl(
  pathOrUrl: string | null | undefined,
  overrideOrigin?: string
): string | null {
  if (typeof pathOrUrl !== 'string') return null;
  const trimmed = pathOrUrl.trim();
  if (!trimmed) return null;
  if (/^(https?:|data:|file:|blob:)/i.test(trimmed)) {
    return trimmed;
  }

  const rawOrigin = (overrideOrigin || getServerOrigin()).trim().replace(/\/+$/, '');
  const hostOrigin = rawOrigin.replace(/\/api(?:\/v1)?$/i, '');
  const normalizedPath = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return `${hostOrigin}${normalizedPath}`;
}

export function extractBase64FromDataUri(uri: string): string | null {
  if (typeof uri !== 'string') return null;
  const trimmed = uri.trim();
  if (!trimmed.startsWith('data:')) return null;
  const commaIdx = trimmed.indexOf(',');
  if (commaIdx === -1) return null;
  const raw = trimmed.slice(commaIdx + 1).trim();
  return raw || null;
}

async function resolveMediaBase64ForUpload(
  uri: string,
  inlineBase64?: string | null
): Promise<string> {
  if (typeof inlineBase64 === 'string' && inlineBase64.trim()) {
    return inlineBase64.trim();
  }

  const fromDataUri = extractBase64FromDataUri(uri);
  if (fromDataUri) {
    return fromDataUri;
  }

  // Native Android / iOS: baca base64 menggunakan JSI `expo-file-system` File
  // (tahan path ScopedContext `%2540` di Expo Go Android)
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const FileSystem = require('expo-file-system');
    const normalizedUri = uri.startsWith('/') ? `file://${uri}` : uri;
    if (typeof FileSystem?.File === 'function') {
      const fsFile = new FileSystem.File(normalizedUri);
      const b64 = await fsFile.base64();
      if (typeof b64 === 'string' && b64.length > 0) {
        return b64;
      }
    }
    if (typeof FileSystem?.readAsStringAsync === 'function') {
      const b64 = await FileSystem.readAsStringAsync(normalizedUri, { encoding: 'base64' });
      if (typeof b64 === 'string' && b64.length > 0) {
        return b64;
      }
    }
  } catch {
    // Lanjut fallback Web fetch -> arrayBuffer
  }

  const resp = await fetch(uri);
  const arrayBuffer = await resp.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function getLatestServerVersion(): string | null {
  return latestServerVersion;
}

export async function getAccessToken(): Promise<string | null> {
  return secureStorage.getItem(SECURE_KEYS.ACCESS_TOKEN);
}

export async function getRefreshToken(): Promise<string | null> {
  return secureStorage.getItem(SECURE_KEYS.REFRESH_TOKEN);
}

export async function setAuthTokens(accessToken: string, refreshToken: string): Promise<void> {
  await Promise.all([
    secureStorage.setItem(SECURE_KEYS.ACCESS_TOKEN, accessToken),
    secureStorage.setItem(SECURE_KEYS.REFRESH_TOKEN, refreshToken),
  ]);
  isHandlingUnauthorized = false;
}

export async function clearAuthTokens(): Promise<void> {
  authSessionEpoch += 1;
  await Promise.all([
    secureStorage.deleteItem(SECURE_KEYS.ACCESS_TOKEN),
    secureStorage.deleteItem(SECURE_KEYS.REFRESH_TOKEN),
  ]);
}

export function setUnauthorizedHandler(handler: ((message?: string) => void) | null): void {
  unauthorizedHandler = handler;
}

export function setTokensRefreshedHandler(
  handler: ((session: AuthSessionPayload) => void) | null
): void {
  tokensRefreshedHandler = handler;
}

export function resetApiClientStateForTest(): void {
  inFlightRefreshPromise = null;
  authSessionEpoch = 0;
  isHandlingUnauthorized = false;
  latestServerVersion = null;
}

async function notifyUnauthorizedOnce(message?: string): Promise<void> {
  await clearAuthTokens();
  if (!isHandlingUnauthorized) {
    isHandlingUnauthorized = true;
    unauthorizedHandler?.(message);
  }
}

async function safeParseJson(response: Response): Promise<any> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function throwApiErrorFromPayload(response: Response, json: any): never {
  const fallbackMessage =
    response.status === 403
      ? 'Anda tidak memiliki izin untuk melakukan aksi ini.'
      : 'Terjadi kesalahan saat berkomunikasi dengan server.';
  throw new ApiError(
    json?.message || fallbackMessage,
    response.status,
    json?.code,
    json?.details
  );
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      ...init,
      signal: init.signal ?? controller.signal,
    });
    const serverVer = response.headers?.get?.('X-App-Version');
    if (serverVer) latestServerVersion = serverVer.trim();
    return response;
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new ApiError(
        'Koneksi ke server melebihi batas waktu (timeout). Periksa sinyal Wi-Fi/LAN gudang.',
        0,
        'NETWORK_TIMEOUT'
      );
    }
    throw new ApiError(
      'Tidak dapat menjangkau server gudang. Pastikan perangkat terhubung ke jaringan LAN/server yang benar.',
      0,
      'NETWORK_ERROR'
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Single-Flight Refresh Mutex (selaras dengan grace window backend Issue #4):
 * - Seluruh request 401 paralel berbagi satu promise POST /api/v1/auth/refresh.
 * - Gangguan jaringan / 5xx TIDAK menghapus refresh_token agar sesi lapangan tetap bertahan.
 */
export function refreshSessionSingleFlight(
  explicitRefreshToken?: string
): Promise<AuthSessionPayload> {
  if (inFlightRefreshPromise) {
    return inFlightRefreshPromise;
  }

  const epochAtStart = authSessionEpoch;

  inFlightRefreshPromise = (async () => {
    const refreshToken = (await getRefreshToken()) ?? explicitRefreshToken;
    if (!refreshToken) {
      throw new ApiError('Sesi Anda telah berakhir. Silakan login kembali.', 401, 'TOKEN_MISSING');
    }

    const response = await fetchWithTimeout(`${getApiBaseUrl()}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });

    const json = await safeParseJson(response);
    if (!response.ok || json?.success === false) {
      if (response.status === 401 || response.status === 403) {
        await clearAuthTokens();
      }
      throwApiErrorFromPayload(response, json);
    }

    const session = json?.data as AuthSessionPayload | undefined;
    if (!session?.access_token || !session?.refresh_token) {
      throw new ApiError(
        json?.message || 'Respons pembaruan sesi tidak valid.',
        response.status || 502,
        json?.code
      );
    }

    // Jangan tulis ulang token jika user baru saja logout saat refresh berjalan
    if (epochAtStart === authSessionEpoch) {
      await setAuthTokens(session.access_token, session.refresh_token);
      tokensRefreshedHandler?.(session);
    }
    return session;
  })().finally(() => {
    inFlightRefreshPromise = null;
  });

  return inFlightRefreshPromise;
}

async function executeWithAuthRetry(
  path: string,
  buildRequestInit: (token: string | null) => RequestInit,
  isRetry = false,
  timeoutMs?: number
): Promise<Response> {
  const token = await getAccessToken();
  const response = await fetchWithTimeout(
    `${getApiBaseUrl()}${path}`,
    buildRequestInit(token),
    timeoutMs
  );

  if (response.status === 401) {
    const json = await safeParseJson(response);
    const code: string | undefined = json?.code;
    const message: string = json?.message || 'Sesi Anda telah berakhir. Silakan login kembali.';

    const isAuthCredentialEndpoint =
      path === '/auth/login' || path === '/auth/refresh' || path === '/auth/logout';
    const isChangePasswordCredentialError =
      path === '/auth/change-password' && (!code || !SESSION_ERROR_CODES.has(code));

    if (isAuthCredentialEndpoint || isChangePasswordCredentialError) {
      throw new ApiError(message, 401, code, json?.details);
    }

    if (!isRetry) {
      // Jika request paralel lain baru saja memperbarui access_token, langsung retry tanpa refresh ulang
      const latestToken = await getAccessToken();
      if (latestToken && latestToken !== token) {
        return executeWithAuthRetry(path, buildRequestInit, true, timeoutMs);
      }

      const storedRefresh = await getRefreshToken();
      if (storedRefresh) {
        try {
          await refreshSessionSingleFlight(storedRefresh);
          return executeWithAuthRetry(path, buildRequestInit, true, timeoutMs);
        } catch (refreshErr) {
          if (
            refreshErr instanceof ApiError &&
            (refreshErr.status === 401 || refreshErr.status === 403)
          ) {
            await notifyUnauthorizedOnce(refreshErr.message || message);
            throw refreshErr;
          }
          // Network error / 5xx: pertahankan token lokal
          throw refreshErr;
        }
      }
    }

    await notifyUnauthorizedOnce(message);
    throw new ApiError(message, 401, code, json?.details);
  }

  return response;
}

export async function fetchJson<T>(
  path: string,
  options?: RequestInit & { idempotencyKey?: string; timeoutMs?: number }
): Promise<T> {
  const { idempotencyKey, timeoutMs, ...restOptions } = options || {};

  const response = await executeWithAuthRetry(
    path,
    (token) => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(restOptions.headers as Record<string, string> | undefined),
      };

      if (token && !headers.Authorization) {
        headers.Authorization = `Bearer ${token}`;
      }
      if (idempotencyKey) {
        headers['Idempotency-Key'] = idempotencyKey;
      }

      return {
        ...restOptions,
        headers,
      };
    },
    false,
    timeoutMs
  );

  const json = await safeParseJson(response);
  if (!response.ok || json?.success === false) {
    throwApiErrorFromPayload(response, json);
  }

  return json?.data as T;
}

export function buildProductsQueryString(filters?: ProductListFilters): string {
  if (!filters) return '';
  const params = new URLSearchParams();
  const trimmedSearch = filters.search?.trim();
  if (trimmedSearch) {
    params.set('search', trimmedSearch);
  }
  if (filters.mode) {
    params.set('mode', filters.mode);
  }
  if (filters.categoryId) {
    params.set('categoryId', filters.categoryId);
  }
  if (filters.brand) {
    params.set('brand', filters.brand);
  }
  if (filters.stockStatus && filters.stockStatus !== 'all') {
    params.set('stockStatus', filters.stockStatus);
  }
  if (filters.saleStatus && filters.saleStatus !== 'all') {
    params.set('saleStatus', filters.saleStatus);
  }
  if (typeof filters.hasBarcode === 'boolean') {
    params.set('hasBarcode', String(filters.hasBarcode));
  }
  if (typeof filters.limit === 'number' && filters.limit > 0) {
    params.set('limit', String(filters.limit));
  }
  if (typeof filters.offset === 'number' && filters.offset > 0) {
    params.set('offset', String(filters.offset));
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function buildMovementsQueryString(filters?: StockMovementsFilters): string {
  if (!filters) return '';
  const params = new URLSearchParams();
  if (filters.variantId) params.set('variantId', filters.variantId);
  if (filters.productId) params.set('productId', filters.productId);
  if (filters.siteId) params.set('siteId', filters.siteId);
  if (filters.type && filters.type !== 'ALL') params.set('type', filters.type);
  const q = filters.search?.trim();
  if (q) params.set('search', q);
  if (typeof filters.limit === 'number' && filters.limit > 0) {
    params.set('limit', String(filters.limit));
  }
  if (typeof filters.offset === 'number' && filters.offset >= 0) {
    params.set('offset', String(filters.offset));
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function buildReservationsQueryString(filters?: ReservationListFilters): string {
  if (!filters) return '';
  const params = new URLSearchParams();
  if (filters.status && filters.status !== 'ALL') params.set('status', filters.status);
  if (filters.siteId) params.set('siteId', filters.siteId);
  const q = filters.search?.trim();
  if (q) params.set('search', q);
  if (filters.deadlineStatus && filters.deadlineStatus !== 'all') {
    params.set('deadlineStatus', filters.deadlineStatus);
  }
  if (typeof filters.limit === 'number' && filters.limit > 0) {
    params.set('limit', String(filters.limit));
  }
  if (typeof filters.offset === 'number' && filters.offset >= 0) {
    params.set('offset', String(filters.offset));
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function buildGoodsReceiptsQueryString(filters?: GoodsReceiptListFilters): string {
  if (!filters) return '';
  const params = new URLSearchParams();
  if (filters.status && filters.status !== 'ALL') {
    params.set('status', filters.status);
  }
  if (filters.supplierId) {
    params.set('supplierId', filters.supplierId);
  }
  if (filters.siteId) {
    params.set('siteId', filters.siteId);
  }
  if (typeof filters.hasRejection === 'boolean') {
    params.set('hasRejection', String(filters.hasRejection));
  }
  const q = filters.search?.trim();
  if (q) {
    params.set('search', q);
  }
  if (typeof filters.limit === 'number' && filters.limit > 0) {
    params.set('limit', String(filters.limit));
  }
  if (typeof filters.offset === 'number' && filters.offset >= 0) {
    params.set('offset', String(filters.offset));
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function buildOpnameSessionsQueryString(filters?: StockOpnameListFilters): string {
  if (!filters) return '';
  const params = new URLSearchParams();
  if (filters.status && filters.status !== 'ALL') {
    params.set('status', filters.status);
  }
  if (filters.siteId) {
    params.set('siteId', filters.siteId);
  }
  if (filters.scopeType && filters.scopeType !== 'ALL') {
    params.set('scopeType', filters.scopeType);
  }
  if (filters.categoryId) {
    params.set('categoryId', filters.categoryId);
  }
  const q = filters.search?.trim();
  if (q) {
    params.set('search', q);
  }
  if (typeof filters.limit === 'number' && filters.limit > 0) {
    params.set('limit', String(filters.limit));
  }
  if (typeof filters.offset === 'number' && filters.offset >= 0) {
    params.set('offset', String(filters.offset));
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function buildWarehouseLocationsQueryString(
  filters?: WarehouseLocationListFilters
): string {
  if (!filters) return '';
  const params = new URLSearchParams();
  const q = filters.search?.trim();
  if (q) {
    params.set('search', q);
  }
  if (filters.locationType && filters.locationType !== 'ALL') {
    params.set('locationType', filters.locationType);
  }
  if (filters.zoneGroup && filters.zoneGroup.trim()) {
    params.set('zoneGroup', filters.zoneGroup.trim());
  }
  if (typeof filters.isActive === 'boolean') {
    params.set('isActive', String(filters.isActive));
  }
  if (typeof filters.limit === 'number' && filters.limit > 0) {
    params.set('limit', String(filters.limit));
  }
  if (typeof filters.offset === 'number' && filters.offset >= 0) {
    params.set('offset', String(filters.offset));
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function buildNotificationsQueryString(filters?: NotificationListFilters): string {
  if (!filters) return '';
  const params = new URLSearchParams();
  if (filters.category && filters.category !== 'ALL') {
    params.set('category', filters.category);
  }
  if (filters.unreadOnly) {
    params.set('unreadOnly', 'true');
  }
  if (typeof filters.limit === 'number' && filters.limit > 0) {
    params.set('limit', String(filters.limit));
  }
  if (typeof filters.offset === 'number' && filters.offset >= 0) {
    params.set('offset', String(filters.offset));
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export const mobileApi = {
  // Public version & connectivity test
  getSystemVersion: (customOrigin?: string) => {
    if (customOrigin) {
      const clean = customOrigin.trim().replace(/\/+$/, '');
      const targetUrl =
        clean.endsWith('/api/v1') || clean.endsWith('/api')
          ? `${clean}/version`
          : `${clean}/api/v1/version`;
      return fetchWithTimeout(targetUrl, { method: 'GET' }, 8000).then(async (res) => {
        const json = await safeParseJson(res);
        if (!res.ok || json?.success === false) {
          throwApiErrorFromPayload(res, json);
        }
        return json.data as SystemVersionPayload;
      });
    }
    return fetchJson<SystemVersionPayload>('/version');
  },

  // Auth
  login: (identifier: string, password: string) =>
    fetchJson<AuthSessionPayload>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier, password }),
    }),

  refresh: (refreshToken?: string) => refreshSessionSingleFlight(refreshToken),

  getMe: () => fetchJson<AuthMePayload>('/auth/me'),

  logout: () => fetchJson<void>('/auth/logout', { method: 'POST' }),

  logoutAll: () => fetchJson<void>('/auth/logout-all', { method: 'POST' }),

  // Issue #11 Instant Scan Lookup endpoints
  getProductByBarcode: (code: string) =>
    fetchJson<BarcodeLookupPayload>(`/products/by-barcode/${encodeURIComponent(code.trim())}`),

  getVariantById: (id: string) =>
    fetchJson<VariantDetailPayload>(`/variants/${encodeURIComponent(id.trim())}`),

  getReservationByCode: (code: string) =>
    fetchJson<ReservationDetailPayload>(
      `/reservations/by-code/${encodeURIComponent(code.trim())}`
    ),

  // Issue #13 Omni-Search AI Hybrid, Filter Kategori/Merek & Tab Curah/Varian Habis
  getProducts: (filters?: ProductListFilters) =>
    fetchJson<CatalogProductItem[]>(`/products${buildProductsQueryString(filters)}`),

  getCategoriesTree: () => fetchJson<CategoryTreeNode[]>('/categories?tree=true'),

  getBrands: () => fetchJson<BrandItem[]>('/brands'),

  // Issue #14 Core Warehouse Operations endpoints
  getDashboardSummary: () => fetchJson<DashboardSummaryPayload>('/dashboard/summary'),

  adjustStock: (payload: AdjustStockRequest, idempotencyKey: string) =>
    fetchJson<AdjustStockResponse>('/stock/adjust', {
      method: 'POST',
      idempotencyKey,
      body: JSON.stringify(payload),
    }),

  getStockMovements: (filters?: StockMovementsFilters) =>
    fetchJson<StockMovementsListResponse>(`/stock/movements${buildMovementsQueryString(filters)}`),

  getSupplierSales: (supplierId: string, activeOnly = true) =>
    fetchJson<SupplierSalesItem[]>(
      `/suppliers/${encodeURIComponent(supplierId.trim())}/sales${activeOnly ? '?isActive=true' : ''}`
    ),

  getReservations: (filters?: ReservationListFilters) =>
    fetchJson<ReservationListResponse>(`/reservations${buildReservationsQueryString(filters)}`),

  getReservationAlerts: () => fetchJson<ReservationAlertStats>('/reservations/alerts'),

  pickupReservation: (
    reservationId: string,
    payload: PickupReservationRequest,
    idempotencyKey: string
  ) =>
    fetchJson<ReservationDetailPayload>(
      `/reservations/${encodeURIComponent(reservationId.trim())}/pickup`,
      {
        method: 'POST',
        idempotencyKey,
        body: JSON.stringify(payload),
      }
    ),

  // Issue #17: Upload Foto Bukti Muatan & Tanda Tangan Digital Opsional (POD)
  // Menggunakan transport JSON `data_base64` melalui pipa `fetchJson` yang sama dengan endpoint API lain,
  // sehingga bebas dari kegagalan `ContentResolver.openInputStream` (%2540 ScopedContext) dan
  // inkompatibilitas `FormData` pada Android Expo Go maupun Dev Build.
  uploadPodMedia: async (params: {
    uri: string;
    base64?: string | null;
    fileName: string;
    mimeType: string;
    purpose: MediaUploadPurpose;
  }): Promise<UploadedMediaResult> => {
    const dataBase64 = await resolveMediaBase64ForUpload(params.uri, params.base64);
    return fetchJson<UploadedMediaResult>('/media/upload', {
      method: 'POST',
      timeoutMs: 30_000,
      body: JSON.stringify({
        purpose: params.purpose,
        file_name: params.fileName,
        mime_type: params.mimeType,
        data_base64: dataBase64,
      }),
    });
  },

  // Issue #15 & #10: Goods Receipt & Quick Bind Barcode endpoints
  getSuppliers: (params?: { search?: string; isActive?: boolean }) => {
    const qs = new URLSearchParams();
    if (params?.search?.trim()) qs.set('search', params.search.trim());
    if (typeof params?.isActive === 'boolean') qs.set('isActive', String(params.isActive));
    const qStr = qs.toString();
    return fetchJson<SupplierOptionItem[]>(`/suppliers${qStr ? `?${qStr}` : ''}`);
  },

  updateVariant: (variantId: string, payload: UpdateVariantRequest) =>
    fetchJson<UpdateVariantResponse>(`/variants/${encodeURIComponent(variantId.trim())}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  getGoodsReceiptSummary: () =>
    fetchJson<GoodsReceiptSummaryStats>('/goods-receipts/summary'),

  getGoodsReceipts: (filters?: GoodsReceiptListFilters) =>
    fetchJson<GoodsReceiptListResponse>(
      `/goods-receipts${buildGoodsReceiptsQueryString(filters)}`
    ),

  getGoodsReceiptById: (idOrCode: string) =>
    fetchJson<GoodsReceiptDetailPayload>(
      `/goods-receipts/${encodeURIComponent(idOrCode.trim())}`
    ),

  createGoodsReceipt: (payload: CreateGoodsReceiptRequest, idempotencyKey: string) =>
    fetchJson<GoodsReceiptDetailPayload>('/goods-receipts', {
      method: 'POST',
      idempotencyKey,
      body: JSON.stringify(payload),
    }),

  receiveGoodsReceipt: (
    receiptId: string,
    payload: ReceiveGoodsReceiptRequest,
    idempotencyKey: string
  ) =>
    fetchJson<GoodsReceiptDetailPayload>(
      `/goods-receipts/${encodeURIComponent(receiptId.trim())}/receive`,
      {
        method: 'POST',
        idempotencyKey,
        body: JSON.stringify(payload),
      }
    ),

  addGoodsReceiptItem: (receiptId: string, payload: AddGoodsReceiptItemRequest) =>
    fetchJson<GoodsReceiptDetailPayload>(
      `/goods-receipts/${encodeURIComponent(receiptId.trim())}/items`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  closePartialGoodsReceipt: (receiptId: string, notes: string) =>
    fetchJson<GoodsReceiptDetailPayload>(
      `/goods-receipts/${encodeURIComponent(receiptId.trim())}/close-partial`,
      {
        method: 'POST',
        body: JSON.stringify({ notes }),
      }
    ),

  cancelGoodsReceipt: (receiptId: string, reason: string) =>
    fetchJson<GoodsReceiptDetailPayload>(
      `/goods-receipts/${encodeURIComponent(receiptId.trim())}/cancel`,
      {
        method: 'POST',
        body: JSON.stringify({ reason }),
      }
    ),

  // Issue #16: Sesi Stock Opname Terstruktur (Cycle Count, Blind Count & Approval)
  getOpnameConfig: () => fetchJson<OpnameApprovalConfig>('/stock-opnames/config'),

  updateOpnameConfig: (payload: OpnameApprovalConfig) =>
    fetchJson<OpnameApprovalConfig>('/stock-opnames/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  getOpnameSummary: () => fetchJson<StockOpnameDashboardSummary>('/stock-opnames/summary'),

  getOpnameSessions: (filters?: StockOpnameListFilters) =>
    fetchJson<StockOpnameListResponse>(`/stock-opnames${buildOpnameSessionsQueryString(filters)}`),

  getOpnameSessionById: (idOrCode: string) =>
    fetchJson<StockOpnameSessionDetail>(`/stock-opnames/${encodeURIComponent(idOrCode.trim())}`),

  createOpnameSession: (payload: CreateStockOpnameSessionRequest) =>
    fetchJson<StockOpnameSessionDetail>('/stock-opnames', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  addOpnameItem: (
    sessionId: string,
    payload: { variant_id: string; location_note?: string; notes?: string }
  ) =>
    fetchJson<StockOpnameSessionDetail>(
      `/stock-opnames/${encodeURIComponent(sessionId.trim())}/items`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  recordOpnameItemCount: (
    sessionId: string,
    variantId: string,
    payload: RecordOpnameItemCountRequest
  ) =>
    fetchJson<StockOpnameSessionDetail>(
      `/stock-opnames/${encodeURIComponent(sessionId.trim())}/items/${encodeURIComponent(variantId.trim())}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    ),

  quickOpname: (payload: import('../types').QuickOpnameRequest) =>
    fetchJson<import('../types').QuickOpnameResponse>('/stock-opnames/quick', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getSiteStocks: (
    siteId: string,
    opts?: { search?: string; onlyInStock?: boolean; limit?: number; offset?: number }
  ) => {
    const qs = new URLSearchParams();
    if (opts?.search) qs.set('search', opts.search);
    if (opts?.onlyInStock) qs.set('onlyInStock', 'true');
    if (opts?.limit) qs.set('limit', String(opts.limit));
    if (opts?.offset) qs.set('offset', String(opts.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return fetchJson<{
      site: import('../types').StorageSite;
      total: number;
      limit: number;
      offset: number;
      items: import('../types').SiteVariantStock[];
    }>(`/sites/${encodeURIComponent(siteId.trim())}/stocks${suffix}`);
  },

  submitOpnameSession: (
    sessionId: string,
    payload: SubmitStockOpnameRequest,
    idempotencyKey: string
  ) =>
    fetchJson<StockOpnameSessionDetail>(
      `/stock-opnames/${encodeURIComponent(sessionId.trim())}/submit`,
      {
        method: 'POST',
        idempotencyKey,
        body: JSON.stringify(payload),
      }
    ),

  approveOpnameSession: (
    sessionId: string,
    payload: ApproveStockOpnameRequest,
    idempotencyKey: string
  ) =>
    fetchJson<StockOpnameSessionDetail>(
      `/stock-opnames/${encodeURIComponent(sessionId.trim())}/approve`,
      {
        method: 'POST',
        idempotencyKey,
        body: JSON.stringify(payload),
      }
    ),

  rejectOpnameSession: (sessionId: string, payload: RejectStockOpnameRequest) =>
    fetchJson<StockOpnameSessionDetail>(
      `/stock-opnames/${encodeURIComponent(sessionId.trim())}/reject`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  cancelOpnameSession: (sessionId: string, cancelReason: string) =>
    fetchJson<StockOpnameSessionDetail>(
      `/stock-opnames/${encodeURIComponent(sessionId.trim())}/cancel`,
      {
        method: 'POST',
        body: JSON.stringify({ cancel_reason: cancelReason }),
      }
    ),

  // Issue #18: Manajemen Lokasi Rak / Zona Gudang (Relasi Many-to-Many & Scan QR Lokasi)
  getWarehouseLocationsSummary: () =>
    fetchJson<WarehouseLocationSummaryStats>('/warehouse-locations/summary'),

  getWarehouseLocations: (filters?: WarehouseLocationListFilters) =>
    fetchJson<WarehouseLocationListResponse>(
      `/warehouse-locations${buildWarehouseLocationsQueryString(filters)}`
    ),

  getWarehouseLocationById: (idOrCode: string, search?: string) => {
    const q = search?.trim();
    const qs = q ? `?search=${encodeURIComponent(q)}` : '';
    return fetchJson<WarehouseLocationDetail>(
      `/warehouse-locations/${encodeURIComponent(idOrCode.trim())}${qs}`
    );
  },

  createWarehouseLocation: (payload: CreateWarehouseLocationRequest) =>
    fetchJson<WarehouseLocationDetail>('/warehouse-locations', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateWarehouseLocation: (idOrCode: string, payload: UpdateWarehouseLocationRequest) =>
    fetchJson<WarehouseLocationDetail>(
      `/warehouse-locations/${encodeURIComponent(idOrCode.trim())}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    ),

  toggleWarehouseLocationStatus: (idOrCode: string) =>
    fetchJson<WarehouseLocationDetail>(
      `/warehouse-locations/${encodeURIComponent(idOrCode.trim())}/toggle-status`,
      {
        method: 'PATCH',
      }
    ),

  deleteWarehouseLocation: (idOrCode: string, force = false) =>
    fetchJson<{ id: string; code: string; deleted: boolean }>(
      `/warehouse-locations/${encodeURIComponent(idOrCode.trim())}${force ? '?force=true' : ''}`,
      {
        method: 'DELETE',
      }
    ),

  assignVariantToLocation: (idOrCode: string, payload: AssignVariantToLocationRequest) =>
    fetchJson<WarehouseLocationDetail>(
      `/warehouse-locations/${encodeURIComponent(idOrCode.trim())}/variants`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  unassignVariantFromLocation: (idOrCode: string, variantId: string) =>
    fetchJson<WarehouseLocationDetail>(
      `/warehouse-locations/${encodeURIComponent(idOrCode.trim())}/variants/${encodeURIComponent(variantId.trim())}`,
      {
        method: 'DELETE',
      }
    ),

  getVariantLocations: (variantId: string) =>
    fetchJson<VariantLocationsResponse>(
      `/variants/${encodeURIComponent(variantId.trim())}/locations`
    ),

  syncVariantLocations: (variantId: string, payload: SyncVariantLocationsRequest) =>
    fetchJson<VariantLocationsResponse>(
      `/variants/${encodeURIComponent(variantId.trim())}/locations`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    ),

  moveVariantLocation: (variantId: string, payload: MoveVariantLocationRequest) =>
    fetchJson<VariantLocationsResponse>(
      `/variants/${encodeURIComponent(variantId.trim())}/locations/move`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  // Issue #19: Push Notifications, In-App Alert Inbox & Multi-Operator Shift PIN
  getNotifications: (filters?: NotificationListFilters) =>
    fetchJson<NotificationListResponse>(
      `/notifications${buildNotificationsQueryString(filters)}`
    ),

  getNotificationUnreadCount: () =>
    fetchJson<NotificationUnreadCountPayload>('/notifications/unread-count'),

  markNotificationAsRead: (notificationId: string) =>
    fetchJson<{ id: string; read_at: string }>(
      `/notifications/${encodeURIComponent(notificationId.trim())}/read`,
      { method: 'PATCH' }
    ),

  markAllNotificationsAsRead: () =>
    fetchJson<{ marked_count: number }>('/notifications/read-all', {
      method: 'POST',
    }),

  getPushTokens: () => fetchJson<RegisteredPushTokenItem[]>('/notifications/tokens'),

  registerPushToken: (payload: RegisterPushTokenRequest) =>
    fetchJson<RegisteredPushTokenItem>('/notifications/tokens', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  revokePushToken: (expoPushToken: string) =>
    fetchJson<{ revoked: boolean; expo_push_token: string }>('/notifications/tokens', {
      method: 'DELETE',
      body: JSON.stringify({ expo_push_token: expoPushToken }),
    }),

  getNotificationPreferences: () =>
    fetchJson<NotificationPreferencesPayload>('/notifications/preferences'),

  updateNotificationPreferences: (payload: UpdateNotificationPreferencesRequest) =>
    fetchJson<NotificationPreferencesPayload>('/notifications/preferences', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  sendTestNotification: () =>
    fetchJson<SendTestNotificationResponse>('/notifications/test', {
      method: 'POST',
    }),

  runNotificationAlertCheck: (options?: {
    ignore_quiet_hours?: boolean;
    force_cooldown?: boolean;
  }) =>
    fetchJson<RunNotificationCheckResponse>('/notifications/run-check', {
      method: 'POST',
      body: JSON.stringify(options || { ignore_quiet_hours: true }),
    }),

  getShiftPinStatus: () => fetchJson<ShiftPinStatusPayload>('/auth/pin'),

  setShiftPin: (currentPassword: string, pin: string) =>
    fetchJson<ShiftPinStatusPayload>('/auth/pin', {
      method: 'PUT',
      body: JSON.stringify({ current_password: currentPassword, pin }),
    }),

  removeShiftPin: (currentPassword: string) =>
    fetchJson<ShiftPinStatusPayload>('/auth/pin', {
      method: 'DELETE',
      body: JSON.stringify({ current_password: currentPassword }),
    }),

  listShiftOperators: () => fetchJson<ShiftOperatorItem[]>('/auth/shift-operators'),

  switchOperatorByPin: (username: string, pin: string) =>
    fetchJson<AuthSessionPayload>('/auth/switch-operator', {
      method: 'POST',
      body: JSON.stringify({ username, pin }),
    }),

  syncCatalogDelta: (params?: {
    updatedSince?: string;
    cursor?: string;
    limit?: number;
    includeMasters?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params?.updatedSince) qs.set('updated_since', params.updatedSince);
    if (params?.cursor) qs.set('cursor', params.cursor);
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.includeMasters !== undefined) {
      qs.set('include_masters', params.includeMasters ? 'true' : 'false');
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return fetchJson<CatalogDeltaSyncPayload>(`/catalog/sync${suffix}`, {
      timeoutMs: 30_000,
    });
  },

  // Issue #22: Modul Barang Keluar (Goods Issue / Outbound Multi-Item)
  getGoodsIssueSummary: () =>
    fetchJson<GoodsIssueSummaryStats>('/goods-issues/summary'),

  getGoodsIssues: (filters?: GoodsIssueListFilters) => {
    const qs = new URLSearchParams();
    if (filters?.status && filters.status !== 'ALL') qs.set('status', filters.status);
    if (filters?.siteId) qs.set('siteId', filters.siteId);
    if (filters?.issueType && filters.issueType !== 'ALL') qs.set('issueType', filters.issueType);
    if (filters?.dateFrom) qs.set('dateFrom', filters.dateFrom);
    if (filters?.dateTo) qs.set('dateTo', filters.dateTo);
    if (filters?.search) qs.set('search', filters.search);
    if (filters?.limit) qs.set('limit', String(filters.limit));
    if (filters?.offset !== undefined) qs.set('offset', String(filters.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return fetchJson<GoodsIssueListResponse>(`/goods-issues${suffix}`);
  },

  getGoodsIssueById: (idOrCode: string) =>
    fetchJson<GoodsIssueDetailPayload>(`/goods-issues/${encodeURIComponent(idOrCode)}`),

  createGoodsIssue: (payload: CreateGoodsIssueRequest, idempotencyKey?: string) =>
    fetchJson<GoodsIssueDetailPayload>('/goods-issues', {
      method: 'POST',
      idempotencyKey,
      body: JSON.stringify(payload),
    }),

  voidGoodsIssue: (
    idOrCode: string,
    payload: { void_reason: string },
    idempotencyKey?: string
  ) =>
    fetchJson<GoodsIssueDetailPayload>(`/goods-issues/${encodeURIComponent(idOrCode)}/void`, {
      method: 'POST',
      idempotencyKey,
      body: JSON.stringify(payload),
    }),

  // Issue #23: Pusat Stok Kosong/Kritis & Analisa Kecepatan Habis Produk
  getStockAlerts: (filters?: {
    severity?: string;
    supplierId?: string;
    search?: string;
    targetCoverDays?: number;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (filters?.severity && filters.severity !== 'ALL') qs.set('severity', filters.severity);
    if (filters?.supplierId) qs.set('supplierId', filters.supplierId);
    if (filters?.search?.trim()) qs.set('search', filters.search.trim());
    if (filters?.targetCoverDays) qs.set('targetCoverDays', String(filters.targetCoverDays));
    if (filters?.limit) qs.set('limit', String(filters.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return fetchJson<StockAlertsResponse>(`/inventory-analytics/stock-alerts${suffix}`);
  },

  getVariantVelocityDetail: (
    variantId: string,
    params?: { days?: number; targetCoverDays?: number }
  ) => {
    const qs = new URLSearchParams();
    if (params?.days) qs.set('days', String(params.days));
    if (params?.targetCoverDays) qs.set('targetCoverDays', String(params.targetCoverDays));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return fetchJson<VariantVelocityDetailResponse>(
      `/inventory-analytics/variants/${encodeURIComponent(variantId.trim())}${suffix}`
    );
  },

  // Issue #32: Titik Lokasi Penyimpanan & Transfer Stok Antar-Lokasi
  getSites: (filters?: StorageSiteListFilters) => {
    const qs = new URLSearchParams();
    if (filters?.search?.trim()) qs.set('search', filters.search.trim());
    if (filters?.siteType) qs.set('siteType', filters.siteType);
    if (typeof filters?.isActive === 'boolean') qs.set('isActive', String(filters.isActive));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return fetchJson<StorageSite[]>(`/sites${suffix}`);
  },

  getStockTransfers: async (filters?: StockTransferListFilters): Promise<StockTransferListResponse> => {
    const qs = new URLSearchParams();
    if (filters?.status && filters.status !== 'ALL') qs.set('status', filters.status);
    if (filters?.fromSiteId) qs.set('fromSiteId', filters.fromSiteId);
    if (filters?.toSiteId) qs.set('toSiteId', filters.toSiteId);
    if (filters?.search?.trim()) qs.set('search', filters.search.trim());
    if (filters?.page) qs.set('page', String(filters.page));
    if (filters?.limit) qs.set('limit', String(filters.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const response = await executeWithAuthRetry(`/stock-transfers${suffix}`, (token) => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (token) headers.Authorization = `Bearer ${token}`;
      return { headers };
    });
    const json = await safeParseJson(response);
    if (!response.ok || json?.success === false) {
      throwApiErrorFromPayload(response, json);
    }
    return {
      data: Array.isArray(json?.data) ? (json.data as StockTransfer[]) : [],
      total: Number(json?.total || 0),
      page: Number(json?.page || 1),
      limit: Number(json?.limit || 20),
      summary: json?.summary || {
        in_transit_count: 0,
        completed_today_count: 0,
        completed_count: 0,
        cancelled_count: 0,
      },
    };
  },

  getFeatureFlags: () => fetchJson<FeatureFlag[]>('/features'),

  getStockTransferById: (id: string) =>
    fetchJson<StockTransfer>(`/stock-transfers/${encodeURIComponent(id.trim())}`),

  createStockTransfer: (payload: CreateStockTransferRequest, idempotencyKey?: string) =>
    fetchJson<StockTransfer>('/stock-transfers', {
      method: 'POST',
      idempotencyKey,
      body: JSON.stringify(payload),
    }),

  // Issue #39: Tiket Ambil Gudang dari Kasir (PKP-...)
  getPickupTickets: async (filters?: PickupTicketListFilters): Promise<PickupTicketListResponse> => {
    const suffix = buildPickupTicketsQueryString(filters);
    const response = await executeWithAuthRetry(`/pickup-tickets${suffix}`, (token) => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (token) headers.Authorization = `Bearer ${token}`;
      return { headers };
    });
    const json = await safeParseJson(response);
    if (!response.ok || json?.success === false) {
      throwApiErrorFromPayload(response, json);
    }
    return {
      data: Array.isArray(json?.data) ? (json.data as WarehousePickupTicket[]) : [],
      total: Number(json?.total || 0),
      page: Number(json?.page || 1),
      limit: Number(json?.limit || 20),
    };
  },

  getPickupTicketByCode: (code: string) =>
    fetchJson<WarehousePickupTicket>(
      `/pickup-tickets/by-code/${encodeURIComponent(code.trim().toUpperCase())}`
    ),

  completePickupTicket: (
    idOrCode: string,
    payload: CompletePickupTicketRequest,
    idempotencyKey?: string
  ) =>
    fetchJson<WarehousePickupTicket>(
      `/pickup-tickets/${encodeURIComponent(idOrCode.trim())}/complete`,
      {
        method: 'POST',
        idempotencyKey,
        body: JSON.stringify(payload),
      }
    ),

  handoverPickupTicket: (
    idOrCode: string,
    payload: HandoverPickupTicketRequest,
    idempotencyKey?: string
  ) =>
    fetchJson<WarehousePickupTicket>(
      `/pickup-tickets/${encodeURIComponent(idOrCode.trim())}/handover`,
      {
        method: 'POST',
        idempotencyKey,
        body: JSON.stringify(payload),
      }
    ),

  // Issue #44: Kupon Pengambilan Titipan Gudang (KPT-...)
  getReservationCoupons: async (
    filters?: ReservationPickupCouponListFilters
  ): Promise<ReservationPickupCouponListResponse> => {
    const suffix = buildReservationCouponsQueryString(filters);
    const response = await executeWithAuthRetry(`/reservation-coupons${suffix}`, (token) => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (token) headers.Authorization = `Bearer ${token}`;
      return { headers };
    });
    const json = await safeParseJson(response);
    if (!response.ok || json?.success === false) {
      throwApiErrorFromPayload(response, json);
    }
    return {
      data: Array.isArray(json?.data) ? (json.data as ReservationPickupCoupon[]) : [],
      total: Number(json?.total || 0),
      page: Number(json?.page || 1),
      limit: Number(json?.limit || 20),
      summary: json?.summary || {
        pending_pickup_count: 0,
        completed_today_count: 0,
        completed_count: 0,
        expired_count: 0,
        cancelled_count: 0,
        by_site: [],
      },
    };
  },

  getReservationCouponByCode: (code: string) =>
    fetchJson<ReservationPickupCoupon>(
      `/reservation-coupons/by-code/${encodeURIComponent(code.trim().toUpperCase())}`
    ),

  redeemReservationCoupon: (
    idOrCode: string,
    payload: RedeemReservationPickupCouponRequest,
    idempotencyKey?: string
  ) =>
    fetchJson<ReservationPickupCoupon>(
      `/reservation-coupons/${encodeURIComponent(idOrCode.trim())}/redeem`,
      {
        method: 'POST',
        idempotencyKey,
        body: JSON.stringify(payload),
      }
    ),

  cancelReservationCoupon: (idOrCode: string, cancelReason?: string) =>
    fetchJson<ReservationPickupCoupon>(
      `/reservation-coupons/${encodeURIComponent(idOrCode.trim())}/cancel`,
      {
        method: 'POST',
        body: JSON.stringify({ cancel_reason: cancelReason?.trim() || undefined }),
      }
    ),
};

export function buildReservationCouponsQueryString(
  filters?: ReservationPickupCouponListFilters
): string {
  const qs = new URLSearchParams();
  if (filters?.status && filters.status !== 'ALL') qs.set('status', filters.status);
  if (filters?.siteId?.trim()) qs.set('siteId', filters.siteId.trim());
  if (filters?.reservationId?.trim()) qs.set('reservationId', filters.reservationId.trim());
  if (filters?.search?.trim()) qs.set('search', filters.search.trim());
  if (filters?.page) qs.set('page', String(filters.page));
  if (filters?.limit) qs.set('limit', String(filters.limit));
  const raw = qs.toString();
  return raw ? `?${raw}` : '';
}

export function buildPickupTicketsQueryString(filters?: PickupTicketListFilters): string {
  const qs = new URLSearchParams();
  if (filters?.status && filters.status !== 'ALL') qs.set('status', filters.status);
  if (filters?.siteId?.trim()) qs.set('siteId', filters.siteId.trim());
  if (filters?.orderId?.trim()) qs.set('orderId', filters.orderId.trim());
  if (filters?.search?.trim()) qs.set('search', filters.search.trim());
  if (filters?.page) qs.set('page', String(filters.page));
  if (filters?.limit) qs.set('limit', String(filters.limit));
  const raw = qs.toString();
  return raw ? `?${raw}` : '';
}
