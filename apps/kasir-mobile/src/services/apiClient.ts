import type { FeatureFlag } from '@sahabat/shared/feature-flags';
import { KASIR_SECURE_KEYS, secureStorage } from '../storage/secureStorage';
import { getFriendlyErrorMessage } from '../utils/errorMessage';
import type {
  AuthMePayload,
  AuthSessionPayload,
  BarcodeLookupPayload,
  CartSoftHold,
  CartSoftHoldMutationResponse,
  CashierReservation,
  CatalogProduct,
  ClearCartSoftHoldsRequest,
  ConfirmServiceOrderRequest,
  CreateServiceOrderRequest,
  IssueReservationPickupCouponRequest,
  PickupReservationInput,
  ProductListFilters,
  ReleaseCartSoftHoldRequest,
  ReleaseCartSoftHoldResponse,
  ReservationAlertStats,
  ReservationListFilters,
  ReservationListPayload,
  ReservationPickupCoupon,
  ReservationPickupCouponListFilters,
  ReservationPickupCouponListResponse,
  ReserveCartSoftHoldRequest,
  ServiceOrder,
  ServiceOrderConfig,
  ServiceOrderListFilters,
  ServiceOrderListResponse,
  ShiftOperatorItem,
  ShiftPinStatusPayload,
  StockTransfer,
  StockTransferListFilters,
  StockTransferListResponse,
  StorageSite,
  UpdateCartSoftHoldQtyRequest,
  UpdateServiceOrderRequest,
} from '../types';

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

let inMemoryApiOrigin: string | null = null;
let refreshPromise: Promise<AuthSessionPayload | null> | null = null;
const authFailureListeners = new Set<() => void>();

export function onSessionExpired(listener: () => void): () => void {
  authFailureListeners.add(listener);
  return () => {
    authFailureListeners.delete(listener);
  };
}

function notifySessionExpired(): void {
  for (const listener of authFailureListeners) {
    try {
      listener();
    } catch {
      // ignore listener errors
    }
  }
}

export function normalizeServerOrigin(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

export function getDefaultPlatformServerUrl(): string {
  const envUrl =
    typeof process !== 'undefined' ? process.env?.EXPO_PUBLIC_API_URL?.trim() : undefined;
  if (envUrl) return normalizeServerOrigin(envUrl);

  if (
    typeof document !== 'undefined' &&
    typeof window !== 'undefined' &&
    window.location?.origin
  ) {
    if (window.location.port === '8081') {
      return normalizeServerOrigin(window.location.origin);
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
      const cleanHost = hostUri.trim().replace(/^https?:\/\//, '').split('/')[0];
      if (cleanHost && !cleanHost.startsWith('localhost') && !cleanHost.startsWith('127.0.0.1')) {
        return cleanHost.includes(':') ? `http://${cleanHost}` : `http://${cleanHost}:5000`;
      }
    }
  } catch {
    // ignore outside Expo runtime
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rn = require('react-native');
    if (rn?.Platform?.OS === 'android') {
      return 'http://10.0.2.2:5000';
    }
  } catch {
    // ignore in Node tests
  }

  return 'http://127.0.0.1:5000';
}

export async function loadSavedApiOrigin(): Promise<string> {
  const saved = await secureStorage.getItem(KASIR_SECURE_KEYS.API_BASE_URL);
  if (saved && saved.trim()) {
    inMemoryApiOrigin = normalizeServerOrigin(saved);
    return inMemoryApiOrigin;
  }
  inMemoryApiOrigin = getDefaultPlatformServerUrl();
  return inMemoryApiOrigin;
}

export function getServerOrigin(): string {
  return inMemoryApiOrigin || getDefaultPlatformServerUrl();
}

export async function setApiBaseUrl(rawUrl: string): Promise<string> {
  const normalized = normalizeServerOrigin(rawUrl);
  if (!normalized) {
    await secureStorage.deleteItem(KASIR_SECURE_KEYS.API_BASE_URL);
    inMemoryApiOrigin = getDefaultPlatformServerUrl();
    return inMemoryApiOrigin;
  }
  inMemoryApiOrigin = normalized;
  await secureStorage.setItem(KASIR_SECURE_KEYS.API_BASE_URL, normalized);
  return normalized;
}

export function getApiBaseUrl(): string {
  const origin = getServerOrigin();
  if (origin.endsWith('/api/v1') || origin.endsWith('/api')) {
    return origin;
  }
  return `${origin}/api`;
}

async function parseJsonSafe(res: Response): Promise<any> {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { success: false, message: text };
  }
}

async function rawFetch(
  path: string,
  options: RequestInit & { token?: string; timeoutMs?: number } = {}
): Promise<Response> {
  if (!inMemoryApiOrigin) {
    await loadSavedApiOrigin();
  }
  const url = `${getApiBaseUrl()}${path.startsWith('/') ? path : `/${path}`}`;
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers as Record<string, string> | undefined),
  };

  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  try {
    return await fetch(url, {
      ...options,
      headers,
      signal: controller.signal,
    });
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new ApiError(
        'Koneksi ke server terlalu lama (timeout). Periksa jaringan toko lalu coba lagi.',
        0,
        'NETWORK_TIMEOUT'
      );
    }
    throw new ApiError(
      getFriendlyErrorMessage(
        { message: err?.message, code: 'NETWORK_ERROR' },
        'Tidak dapat terhubung ke server toko. Periksa koneksi Wi-Fi/jaringan atau alamat server.'
      ),
      0,
      'NETWORK_ERROR'
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function persistSessionTokens(payload: AuthSessionPayload): Promise<void> {
  await Promise.all([
    secureStorage.setItem(KASIR_SECURE_KEYS.ACCESS_TOKEN, payload.access_token),
    secureStorage.setItem(KASIR_SECURE_KEYS.REFRESH_TOKEN, payload.refresh_token),
    secureStorage.setItem(
      KASIR_SECURE_KEYS.USER_CACHE,
      JSON.stringify({ user: payload.user, permissions: payload.permissions })
    ),
  ]);
}

export async function clearSessionTokens(): Promise<void> {
  await Promise.all([
    secureStorage.deleteItem(KASIR_SECURE_KEYS.ACCESS_TOKEN),
    secureStorage.deleteItem(KASIR_SECURE_KEYS.REFRESH_TOKEN),
    secureStorage.deleteItem(KASIR_SECURE_KEYS.USER_CACHE),
  ]);
}

async function refreshSessionSingleFlight(explicitRefreshToken?: string): Promise<AuthSessionPayload | null> {
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    const refreshToken =
      explicitRefreshToken ?? (await secureStorage.getItem(KASIR_SECURE_KEYS.REFRESH_TOKEN));
    if (!refreshToken) {
      return null;
    }

    const res = await rawFetch('/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
    const body = await parseJsonSafe(res);
    if (!res.ok || !body?.success || !body?.data?.access_token) {
      await clearSessionTokens();
      notifySessionExpired();
      return null;
    }

    const session = body.data as AuthSessionPayload;
    await persistSessionTokens(session);
    return session;
  })();

  try {
    return await refreshPromise;
  } finally {
    refreshPromise = null;
  }
}

async function fetchJson<T>(
  path: string,
  options: RequestInit & { skipAuth?: boolean; retried?: boolean } = {}
): Promise<T> {
  const token = options.skipAuth
    ? undefined
    : (await secureStorage.getItem(KASIR_SECURE_KEYS.ACCESS_TOKEN)) || undefined;

  const res = await rawFetch(path, {
    ...options,
    token,
  });

  if (res.status === 401 && !options.skipAuth && !options.retried) {
    const refreshed = await refreshSessionSingleFlight();
    if (refreshed?.access_token) {
      return fetchJson<T>(path, { ...options, retried: true });
    }
  }

  const body = await parseJsonSafe(res);
  if (!res.ok || body?.success === false) {
    throw new ApiError(
      getFriendlyErrorMessage(
        {
          message: body?.message,
          status: res.status,
          code: body?.code,
        },
        'Permintaan gagal diproses. Silakan coba lagi.'
      ),
      res.status,
      body?.code,
      body?.details
    );
  }

  return (body?.data !== undefined ? body.data : body) as T;
}

async function fetchRawEnvelope<T>(
  path: string,
  options: RequestInit & { retried?: boolean } = {}
): Promise<T> {
  const token = (await secureStorage.getItem(KASIR_SECURE_KEYS.ACCESS_TOKEN)) || undefined;
  const res = await rawFetch(path, { ...options, token });

  if (res.status === 401 && !options.retried) {
    const refreshed = await refreshSessionSingleFlight();
    if (refreshed?.access_token) {
      return fetchRawEnvelope<T>(path, { ...options, retried: true });
    }
  }

  const body = await parseJsonSafe(res);
  if (!res.ok || body?.success === false) {
    throw new ApiError(
      getFriendlyErrorMessage(
        {
          message: body?.message,
          status: res.status,
          code: body?.code,
        },
        'Permintaan gagal diproses. Silakan coba lagi.'
      ),
      res.status,
      body?.code,
      body?.details
    );
  }
  return body as T;
}

export const kasirApi = {
  // Auth & Shift PIN
  login: (identifier: string, password: string) =>
    fetchJson<AuthSessionPayload>('/auth/login', {
      method: 'POST',
      skipAuth: true,
      body: JSON.stringify({ identifier, password }),
    }),

  refresh: (refreshToken?: string) => refreshSessionSingleFlight(refreshToken),

  logout: () =>
    fetchJson<void>('/auth/logout', { method: 'POST' }),

  getMe: () => fetchJson<AuthMePayload>('/auth/me'),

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

  // Feature Flags
  getFeatureFlags: () => fetchJson<FeatureFlag[]>('/features'),

  // Sites & Catalog (Hybrid AI Search + Barcode)
  getSites: () => fetchJson<StorageSite[]>('/sites?isActive=true'),

  getProducts: (filters?: ProductListFilters) => {
    const qs = new URLSearchParams();
    if (filters?.search?.trim()) qs.set('search', filters.search.trim());
    qs.set('mode', filters?.mode || 'hybrid');
    if (filters?.categoryId) qs.set('categoryId', filters.categoryId);
    qs.set('saleStatus', filters?.saleStatus || 'active');
    if (filters?.limit !== undefined) qs.set('limit', String(filters.limit));
    if (filters?.offset !== undefined) qs.set('offset', String(filters.offset));
    const qStr = qs.toString();
    return fetchJson<CatalogProduct[]>(`/products${qStr ? `?${qStr}` : ''}`);
  },

  getProductByBarcode: (code: string) =>
    fetchJson<BarcodeLookupPayload>(`/products/by-barcode/${encodeURIComponent(code.trim())}`),

  getProductById: (id: string) =>
    fetchJson<CatalogProduct>(`/products/${encodeURIComponent(id.trim())}`),

  // Service Orders (P-...)
  getServiceOrderConfig: () => fetchJson<ServiceOrderConfig>('/service-orders/config'),

  listServiceOrders: (filters?: ServiceOrderListFilters) => {
    const qs = new URLSearchParams();
    if (filters?.status) qs.set('status', filters.status);
    if (filters?.search?.trim()) qs.set('search', filters.search.trim());
    if (filters?.queueDate) qs.set('queueDate', filters.queueDate);
    if (filters?.dateFrom?.trim()) qs.set('dateFrom', filters.dateFrom.trim());
    if (filters?.dateTo?.trim()) qs.set('dateTo', filters.dateTo.trim());
    if (filters?.incompletePickupOnly) qs.set('incompletePickupOnly', 'true');
    if (filters?.page !== undefined) qs.set('page', String(filters.page));
    if (filters?.limit !== undefined) qs.set('limit', String(filters.limit));
    const qStr = qs.toString();
    return fetchRawEnvelope<ServiceOrderListResponse>(`/service-orders${qStr ? `?${qStr}` : ''}`);
  },

  getServiceOrderById: (id: string) =>
    fetchJson<ServiceOrder>(`/service-orders/${encodeURIComponent(id.trim())}`),

  getServiceOrderByCode: (code: string, queueDate?: string) => {
    const qs = new URLSearchParams();
    if (queueDate?.trim()) qs.set('queueDate', queueDate.trim());
    const qStr = qs.toString();
    return fetchJson<ServiceOrder>(
      `/service-orders/by-code/${encodeURIComponent(code.trim())}${qStr ? `?${qStr}` : ''}`
    );
  },

  createServiceOrder: (payload: CreateServiceOrderRequest) =>
    fetchJson<ServiceOrder>('/service-orders', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateServiceOrder: (id: string, payload: UpdateServiceOrderRequest) =>
    fetchJson<ServiceOrder>(`/service-orders/${encodeURIComponent(id.trim())}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  confirmServiceOrder: (id: string, payload: ConfirmServiceOrderRequest) =>
    fetchJson<ServiceOrder>(`/service-orders/${encodeURIComponent(id.trim())}/confirm`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  cancelServiceOrder: (id: string, cancelReason?: string) =>
    fetchJson<ServiceOrder>(`/service-orders/${encodeURIComponent(id.trim())}/cancel`, {
      method: 'POST',
      body: JSON.stringify(cancelReason ? { cancel_reason: cancelReason } : {}),
    }),

  // Reservations (TTP-...)
  listReservations: (filters?: ReservationListFilters) => {
    const qs = new URLSearchParams();
    if (filters?.status) qs.set('status', filters.status);
    if (filters?.siteId) qs.set('siteId', filters.siteId);
    if (filters?.search?.trim()) qs.set('search', filters.search.trim());
    if (filters?.deadlineStatus) qs.set('deadlineStatus', filters.deadlineStatus);
    if (filters?.limit !== undefined) qs.set('limit', String(filters.limit));
    if (filters?.offset !== undefined) qs.set('offset', String(filters.offset));
    const qStr = qs.toString();
    return fetchJson<ReservationListPayload>(`/reservations${qStr ? `?${qStr}` : ''}`);
  },

  getReservationAlerts: () => fetchJson<ReservationAlertStats>('/reservations/alerts'),

  getReservationById: (id: string) =>
    fetchJson<CashierReservation>(`/reservations/${encodeURIComponent(id.trim())}`),

  getReservationByCode: (code: string) =>
    fetchJson<CashierReservation>(`/reservations/by-code/${encodeURIComponent(code.trim())}`),

  pickupReservation: (id: string, payload: PickupReservationInput) =>
    fetchJson<CashierReservation>(`/reservations/${encodeURIComponent(id.trim())}/pickup`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  extendReservationDeadline: (id: string, pickupDeadline: string, notes?: string) =>
    fetchJson<CashierReservation>(
      `/reservations/${encodeURIComponent(id.trim())}/extend-deadline`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          pickup_deadline: pickupDeadline,
          ...(notes?.trim() ? { notes: notes.trim() } : {}),
        }),
      }
    ),

  cancelReservation: (id: string, cancelReason: string) =>
    fetchJson<CashierReservation>(`/reservations/${encodeURIComponent(id.trim())}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ cancel_reason: cancelReason }),
    }),

  // Reservation Pickup Coupons (KPT-...)
  issueReservationCoupon: (
    reservationId: string,
    payload: IssueReservationPickupCouponRequest
  ) =>
    fetchJson<ReservationPickupCoupon>(
      `/reservations/${encodeURIComponent(reservationId.trim())}/coupons`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  cancelReservationCoupon: (couponId: string, cancelReason?: string) =>
    fetchJson<ReservationPickupCoupon>(
      `/reservation-coupons/${encodeURIComponent(couponId.trim())}/cancel`,
      {
        method: 'POST',
        body: JSON.stringify(
          cancelReason?.trim() ? { cancel_reason: cancelReason.trim() } : {}
        ),
      }
    ),

  getReservationCouponById: (couponId: string) =>
    fetchJson<ReservationPickupCoupon>(
      `/reservation-coupons/${encodeURIComponent(couponId.trim())}`
    ),

  listReservationCoupons: (filters?: ReservationPickupCouponListFilters) => {
    const qs = new URLSearchParams();
    if (filters?.status) qs.set('status', filters.status);
    if (filters?.siteId) qs.set('siteId', filters.siteId);
    if (filters?.reservationId) qs.set('reservationId', filters.reservationId);
    if (filters?.search?.trim()) qs.set('search', filters.search.trim());
    if (filters?.page !== undefined) qs.set('page', String(filters.page));
    if (filters?.limit !== undefined) qs.set('limit', String(filters.limit));
    const qStr = qs.toString();
    return fetchRawEnvelope<ReservationPickupCouponListResponse>(
      `/reservation-coupons${qStr ? `?${qStr}` : ''}`
    );
  },

  // Stock Transfers (Transfer Masuk Toko Utama)
  listStockTransfers: (filters?: StockTransferListFilters) => {
    const qs = new URLSearchParams();
    if (filters?.status) qs.set('status', filters.status);
    if (filters?.fromSiteId) qs.set('fromSiteId', filters.fromSiteId);
    if (filters?.toSiteId) qs.set('toSiteId', filters.toSiteId);
    if (filters?.search?.trim()) qs.set('search', filters.search.trim());
    if (filters?.page !== undefined) qs.set('page', String(filters.page));
    if (filters?.limit !== undefined) qs.set('limit', String(filters.limit));
    const qStr = qs.toString();
    return fetchRawEnvelope<StockTransferListResponse>(`/stock-transfers${qStr ? `?${qStr}` : ''}`);
  },

  getStockTransferById: (id: string) =>
    fetchJson<StockTransfer>(`/stock-transfers/${encodeURIComponent(id.trim())}`),

  // Cart Soft Holds & Automatic Warehouse Allocation (Issue #74 / #76)
  reserveCartHold: (payload: ReserveCartSoftHoldRequest) =>
    fetchJson<CartSoftHoldMutationResponse>('/cart-holds/reserve', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateCartHoldQty: (payload: UpdateCartSoftHoldQtyRequest) =>
    fetchJson<CartSoftHoldMutationResponse>('/cart-holds/qty', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  releaseCartHold: (payload: ReleaseCartSoftHoldRequest) =>
    fetchJson<ReleaseCartSoftHoldResponse>('/cart-holds/release', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  clearCartHolds: (payload: ClearCartSoftHoldsRequest) =>
    fetchJson<ReleaseCartSoftHoldResponse>('/cart-holds/clear', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listCartHolds: (cartSessionId: string) =>
    fetchJson<CartSoftHold[]>(`/cart-holds/${encodeURIComponent(cartSessionId.trim())}`),
};
