import { APP_BRAND } from '../config/branding';
import type {
  FeatureFlag,
  FeatureFlagKey,
  UpdateFeatureFlagPayload,
} from '@sahabat/shared/feature-flags';
import {
  AuthMePayload,
  AuthSessionPayload,
  AuthUser,
  Brand,
  Category,
  DashboardSummary,
  PaginatedUsersResponse,
  Product,
  StockMovement,
  Supplier,
  SupplierSales,
  SupplierInvoice,
  SupplierInvoiceSummary,
  UnitMaster,
  UserRole,
  StockReservation,
  ReservationAlertSummary,
  RoleDefinition,
  Permission,
  ImportEntityType,
  ImportFileFormat,
  ImportDuplicateMode,
  ImportPreviewResult,
  ImportCommitResult,
  ImportBatchListResponse,
  ImportRollbackResult,
  ExportEntityType,
  ExportFileFormat,
  ExportStatsResponse,
  RestoreDatabaseResult,
  ProductSearchMode,
  EmbeddingStatusResponse,
  ReindexEmbeddingsResponse,
  MoveVariantsPayload,
  MergeProductPayload,
  BulkMergeProductsPayload,
  BulkMergeResult,
  PromoteVariantPayload,
  RestructureResult,
  PriceHistoryEntry,
  PriceTrendPoint,
  VariantPriceAnalytics,
  ProductPriceAnalytics,
  MarginAlertItem,
  PriceOverviewAnalytics,
  BulkPriceUpdatePayload,
  BulkPricePreviewResponse,
  PriceUpdateOnRestock,
} from '../types';
import { reportServerVersion, SystemVersionPayload } from '../utils/version';

const BASE_URL = '/api';
const ACCESS_TOKEN_KEY = 'auth_access_token';
const REFRESH_TOKEN_KEY = 'auth_refresh_token';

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

export function getAuthToken(): string | null {
  return localStorage.getItem(ACCESS_TOKEN_KEY);
}

export function getRefreshToken(): string | null {
  return localStorage.getItem(REFRESH_TOKEN_KEY);
}

export function setAuthTokens(accessToken: string, refreshToken: string): void {
  localStorage.setItem(ACCESS_TOKEN_KEY, accessToken);
  localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
  isHandlingUnauthorized = false;
}

interface MasterDataCacheEntry<T> {
  data: T;
  timestamp: number;
}

const masterDataCache = new Map<string, MasterDataCacheEntry<any>>();
const inFlightMasterRequests = new Map<string, Promise<any>>();

export function getCachedMasterData<T>(
  key: string,
  fetcher: () => Promise<T>,
  ttlMs = 120000,
  force = false
): Promise<T> {
  if (!force) {
    const cached = masterDataCache.get(key);
    if (cached && Date.now() - cached.timestamp < ttlMs) {
      return Promise.resolve(cached.data);
    }
  }

  // Deduplicate in-flight requests to prevent parallel duplicate HTTP fetches
  const existing = inFlightMasterRequests.get(key);
  if (existing) {
    return existing;
  }

  const promise = fetcher()
    .then((data) => {
      masterDataCache.set(key, { data, timestamp: Date.now() });
      return data;
    })
    .finally(() => {
      inFlightMasterRequests.delete(key);
    });

  inFlightMasterRequests.set(key, promise);
  return promise;
}

export function invalidateMasterDataCache(prefix?: string): void {
  if (!prefix) {
    masterDataCache.clear();
    return;
  }
  for (const key of masterDataCache.keys()) {
    if (key.startsWith(prefix)) {
      masterDataCache.delete(key);
    }
  }
}

let unauthorizedHandler: ((message?: string) => void) | null = null;
let tokensRefreshedHandler: ((session: AuthSessionPayload) => void) | null = null;
let inFlightRefreshPromise: Promise<AuthSessionPayload> | null = null;
let authSessionEpoch = 0;
let isHandlingUnauthorized = false;

export function clearAuthTokens(): void {
  authSessionEpoch += 1;
  localStorage.removeItem(ACCESS_TOKEN_KEY);
  localStorage.removeItem(REFRESH_TOKEN_KEY);
  invalidateMasterDataCache();
}

export function setUnauthorizedHandler(handler: ((message?: string) => void) | null): void {
  unauthorizedHandler = handler;
}

export function setTokensRefreshedHandler(
  handler: ((session: AuthSessionPayload) => void) | null
): void {
  tokensRefreshedHandler = handler;
}

function notifyUnauthorizedOnce(message?: string): void {
  clearAuthTokens();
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

/**
 * Single-flight refresh mutex:
 * Seluruh pemanggil (401 interceptor maupun AuthContext.hydrateSession) berbagi satu
 * promise in-flight agar request paralel hanya menembakkan 1 POST /api/auth/refresh.
 * Gangguan jaringan / 5xx TIDAK menghapus refresh_token lokal agar sesi tetap dapat pulih.
 */
export async function refreshSessionSingleFlight(
  explicitRefreshToken?: string
): Promise<AuthSessionPayload> {
  if (inFlightRefreshPromise) {
    return inFlightRefreshPromise;
  }

  const refreshToken = getRefreshToken() ?? explicitRefreshToken;
  if (!refreshToken) {
    throw new ApiError('Sesi Anda telah berakhir. Silakan login kembali.', 401, 'TOKEN_MISSING');
  }

  const epochAtStart = authSessionEpoch;
  inFlightRefreshPromise = (async () => {
    const response = await fetch(`${BASE_URL}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });

    const json = await safeParseJson(response);
    if (!response.ok || json?.success === false) {
      if (response.status === 401 || response.status === 403) {
        clearAuthTokens();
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

    // Jangan tulis ulang token jika user baru saja logout saat refresh sedang berjalan
    if (epochAtStart === authSessionEpoch) {
      setAuthTokens(session.access_token, session.refresh_token);
      tokensRefreshedHandler?.(session);
    }
    return session;
  })().finally(() => {
    inFlightRefreshPromise = null;
  });

  return inFlightRefreshPromise;
}

async function executeWithAuthRetry(
  url: string,
  buildRequestInit: (token: string | null) => RequestInit,
  _isRetry = false
): Promise<Response> {
  const token = getAuthToken();
  const response = await fetch(`${BASE_URL}${url}`, buildRequestInit(token));
  reportServerVersion(response.headers.get('X-App-Version'));

  if (response.status === 401) {
    const json = await safeParseJson(response);
    const code: string | undefined = json?.code;
    const message: string = json?.message || 'Sesi Anda telah berakhir. Silakan login kembali.';
    const isAuthCredentialEndpoint =
      url === '/auth/login' || url === '/auth/refresh' || url === '/auth/logout';
    const isChangePasswordCredentialError =
      url === '/auth/change-password' && (!code || !SESSION_ERROR_CODES.has(code));

    if (isAuthCredentialEndpoint || isChangePasswordCredentialError) {
      throw new ApiError(message, 401, code, json?.details);
    }

    if (!_isRetry) {
      // Jika request paralel lain baru saja selesai memperbarui access token,
      // langsung retry memakai token terbaru tanpa memicu POST /auth/refresh kedua.
      const latestToken = getAuthToken();
      if (latestToken && latestToken !== token) {
        return executeWithAuthRetry(url, buildRequestInit, true);
      }

      if (getRefreshToken()) {
        try {
          await refreshSessionSingleFlight();
          return executeWithAuthRetry(url, buildRequestInit, true);
        } catch (refreshErr) {
          if (
            refreshErr instanceof ApiError &&
            (refreshErr.status === 401 || refreshErr.status === 403)
          ) {
            notifyUnauthorizedOnce(refreshErr.message || message);
            throw refreshErr;
          }
          // Gangguan jaringan / 5xx server saat refresh:
          // Jangan hapus refresh_token dan jangan paksa logout!
          throw refreshErr;
        }
      }
    }

    notifyUnauthorizedOnce(message);
    throw new ApiError(message, 401, code, json?.details);
  }

  return response;
}

function throwApiErrorFromPayload(response: Response, json: any): never {
  const fallbackMessage =
    response.status === 403
      ? 'Anda tidak memiliki izin untuk melakukan aksi ini.'
      : 'Terjadi kesalahan saat memproses permintaan.';
  throw new ApiError(
    json?.message || fallbackMessage,
    response.status,
    json?.code,
    json?.details
  );
}

async function fetchJson<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await executeWithAuthRetry(url, (token) => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options?.headers as Record<string, string> | undefined),
    };

    if (token && !headers.Authorization) {
      headers.Authorization = `Bearer ${token}`;
    }

    return {
      ...options,
      headers,
    };
  });

  const json = await safeParseJson(response);

  if (!response.ok || json?.success === false) {
    throwApiErrorFromPayload(response, json);
  }

  return json?.data as T;
}

async function fetchFormData<T>(
  url: string,
  formData: FormData,
  options?: Omit<RequestInit, 'body'>
): Promise<T> {
  const response = await executeWithAuthRetry(url, (token) => {
    const headers: Record<string, string> = {
      ...(options?.headers as Record<string, string> | undefined),
    };
    delete headers['Content-Type'];
    delete headers['content-type'];

    if (token && !headers.Authorization) {
      headers.Authorization = `Bearer ${token}`;
    }

    return {
      method: 'POST',
      ...options,
      body: formData,
      headers,
    };
  });

  const json = await safeParseJson(response);

  if (!response.ok || json?.success === false) {
    throwApiErrorFromPayload(response, json);
  }

  return json?.data as T;
}

function extractFilenameFromDisposition(headerValue: string | null): string | null {
  if (!headerValue) return null;
  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(headerValue);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, ''));
    } catch {
      return utf8Match[1].trim();
    }
  }
  const asciiMatch = /filename=([^;]+)/i.exec(headerValue);
  if (asciiMatch?.[1]) {
    return asciiMatch[1].trim().replace(/^["']|["']$/g, '');
  }
  return null;
}

export function triggerBrowserBlobDownload(
  blob: Blob,
  defaultFilename: string,
  filenameHeader?: string | null
): void {
  const finalFilename = filenameHeader || defaultFilename;
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = finalFilename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
  }, 250);
}

async function fetchBlob(
  url: string,
  options?: RequestInit
): Promise<{ blob: Blob; filename: string | null }> {
  const response = await executeWithAuthRetry(url, (token) => {
    const headers: Record<string, string> = {
      ...(options?.headers as Record<string, string> | undefined),
    };

    if (token && !headers.Authorization) {
      headers.Authorization = `Bearer ${token}`;
    }

    return {
      ...options,
      headers,
    };
  });

  if (!response.ok) {
    const json = await safeParseJson(response);
    throwApiErrorFromPayload(response, json);
  }

  const blob = await response.blob();
  const filename = extractFilenameFromDisposition(response.headers.get('Content-Disposition'));
  return { blob, filename };
}

export const api = {
  // Authentication & Profile
  login: (payload: { identifier: string; password: string }) =>
    fetchJson<AuthSessionPayload>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  refresh: (refreshToken?: string) => refreshSessionSingleFlight(refreshToken),
  logout: () =>
    fetchJson<void>('/auth/logout', {
      method: 'POST',
    }),
  logoutAll: () =>
    fetchJson<void>('/auth/logout-all', {
      method: 'POST',
    }),
  getMe: () => fetchJson<AuthMePayload>('/auth/me'),
  updateProfile: (data: { full_name?: string; email?: string | null }) =>
    fetchJson<AuthUser>('/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  changePassword: (data: { current_password: string; new_password: string }) =>
    fetchJson<AuthSessionPayload>('/auth/change-password', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // User Management
  getUsers: (filters?: {
    search?: string;
    role?: string;
    isActive?: string;
    page?: number;
    limit?: number;
  }) => {
    const params = new URLSearchParams();
    if (filters?.search) params.append('search', filters.search);
    if (filters?.role && filters.role !== 'all') params.append('role', filters.role);
    if (filters?.isActive && filters.isActive !== 'all') params.append('isActive', filters.isActive);
    if (filters?.page !== undefined) params.append('page', String(filters.page));
    if (filters?.limit !== undefined) params.append('limit', String(filters.limit));
    const queryStr = params.toString() ? `?${params.toString()}` : '';
    return fetchJson<PaginatedUsersResponse>(`/users${queryStr}`);
  },
  getUserById: (id: string) => fetchJson<AuthUser>(`/users/${id}`),
  createUser: (data: {
    username: string;
    full_name: string;
    email?: string | null;
    password: string;
    role: UserRole;
    is_active?: boolean;
    must_change_password?: boolean;
  }) =>
    fetchJson<AuthUser>('/users', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateUser: (
    id: string,
    data: {
      username?: string;
      full_name?: string;
      email?: string | null;
      role?: UserRole;
      is_active?: boolean;
    }
  ) =>
    fetchJson<AuthUser>(`/users/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  toggleUserStatus: (id: string) =>
    fetchJson<AuthUser>(`/users/${id}/toggle-status`, {
      method: 'PATCH',
    }),
  resetUserPassword: (
    id: string,
    data: { new_password: string; force_change_on_login?: boolean }
  ) =>
    fetchJson<AuthUser>(`/users/${id}/reset-password`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  setUserPin: (id: string, pin: string) =>
    fetchJson<AuthUser>(`/users/${id}/pin`, {
      method: 'PUT',
      body: JSON.stringify({ pin }),
    }),
  removeUserPin: (id: string) =>
    fetchJson<AuthUser>(`/users/${id}/pin`, {
      method: 'DELETE',
    }),
  deleteUser: (id: string) =>
    fetchJson<void>(`/users/${id}`, {
      method: 'DELETE',
    }),

  // Dashboard
  getDashboardSummary: (siteId?: string) => {
    const q = siteId && siteId !== 'ALL' ? `?siteId=${encodeURIComponent(siteId)}` : '';
    return fetchJson<DashboardSummary>(`/dashboard/summary${q}`);
  },

  // Master Units (Satuan Bahan Bangunan)
  getUnits: () => fetchJson<UnitMaster[]>('/units'),
  createUnit: (data: { name: string; description?: string }) =>
    fetchJson<{ unit: UnitMaster; created: boolean }>('/units', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // Categories
  getCategories: (asTree = false, options?: { force?: boolean; signal?: AbortSignal }) =>
    getCachedMasterData(
      `categories:${asTree}`,
      () => fetchJson<Category[]>(`/categories?tree=${asTree}`, { signal: options?.signal }),
      120000,
      options?.force
    ),
  createCategory: async (data: { name: string; parent_id?: string | null; description?: string }) => {
    const res = await fetchJson<Category>('/categories', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    invalidateMasterDataCache('categories');
    return res;
  },
  updateCategory: async (id: string, data: { name: string; parent_id?: string | null; description?: string }) => {
    const res = await fetchJson<Category>(`/categories/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
    invalidateMasterDataCache('categories');
    return res;
  },
  deleteCategory: async (id: string) => {
    const res = await fetchJson<void>(`/categories/${id}`, {
      method: 'DELETE',
    });
    invalidateMasterDataCache('categories');
    return res;
  },

  // Brands (Master Merek anti-duplikat)
  getBrands: (options?: { force?: boolean; signal?: AbortSignal }) =>
    getCachedMasterData(
      'brands',
      () => fetchJson<Brand[]>('/brands', { signal: options?.signal }),
      120000,
      options?.force
    ),
  createBrand: async (data: { name: string }) => {
    const res = await fetchJson<{ brand: Brand; created: boolean }>('/brands', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    invalidateMasterDataCache('brands');
    return res;
  },
  updateBrand: async (id: string, data: { name: string }) => {
    const res = await fetchJson<Brand>(`/brands/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
    invalidateMasterDataCache('brands');
    return res;
  },
  deleteBrand: async (id: string) => {
    const res = await fetchJson<void>(`/brands/${id}`, {
      method: 'DELETE',
    });
    invalidateMasterDataCache('brands');
    return res;
  },

  // Suppliers (Master Supplier / Pemasok)
  getSuppliers: (filters?: { search?: string; isActive?: boolean; force?: boolean; signal?: AbortSignal }) => {
    const params = new URLSearchParams();
    if (filters?.search) params.append('search', filters.search);
    if (filters?.isActive !== undefined) params.append('isActive', String(filters.isActive));
    const queryStr = params.toString() ? `?${params.toString()}` : '';
    return getCachedMasterData(
      `suppliers:${queryStr}`,
      () => fetchJson<Supplier[]>(`/suppliers${queryStr}`, { signal: filters?.signal }),
      120000,
      filters?.force
    );
  },
  getSupplierById: (id: string) => fetchJson<Supplier>(`/suppliers/${id}`),
  createSupplier: async (data: Partial<Supplier>) => {
    const res = await fetchJson<Supplier>('/suppliers', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    invalidateMasterDataCache('suppliers');
    return res;
  },
  updateSupplier: async (id: string, data: Partial<Supplier>) => {
    const res = await fetchJson<Supplier>(`/suppliers/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
    invalidateMasterDataCache('suppliers');
    return res;
  },
  deleteSupplier: async (id: string) => {
    const res = await fetchJson<void>(`/suppliers/${id}`, {
      method: 'DELETE',
    });
    invalidateMasterDataCache('suppliers');
    return res;
  },

  // Supplier Sales (Tim Sales per Supplier)
  getSupplierSales: (supplierId: string, isActive?: boolean) => {
    const query = isActive !== undefined ? `?isActive=${isActive}` : '';
    return fetchJson<SupplierSales[]>(`/suppliers/${supplierId}/sales${query}`);
  },
  createSupplierSales: (supplierId: string, data: Partial<SupplierSales>) =>
    fetchJson<SupplierSales>(`/suppliers/${supplierId}/sales`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateSupplierSales: (id: string, data: Partial<SupplierSales>) =>
    fetchJson<SupplierSales>(`/sales/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  toggleSupplierSalesStatus: (id: string) =>
    fetchJson<SupplierSales>(`/sales/${id}/toggle`, {
      method: 'PATCH',
    }),
  deleteSupplierSales: (id: string) =>
    fetchJson<void>(`/sales/${id}`, {
      method: 'DELETE',
    }),

  // Supplier Invoices & Due Dates (Nota Hutang & Jatuh Tempo)
  getSupplierInvoices: (supplierId: string, filters?: { status?: string; search?: string }) => {
    const params = new URLSearchParams();
    if (filters?.status && filters.status !== 'all') params.append('status', filters.status);
    if (filters?.search) params.append('search', filters.search);
    const queryStr = params.toString() ? `?${params.toString()}` : '';
    return fetchJson<SupplierInvoice[]>(`/suppliers/${supplierId}/invoices${queryStr}`);
  },
  getSupplierInvoiceSummary: (supplierId: string) =>
    fetchJson<SupplierInvoiceSummary>(`/suppliers/${supplierId}/invoices/summary`),
  createSupplierInvoice: (
    supplierId: string,
    data: {
      invoice_number: string;
      purchase_order_no?: string | null;
      invoice_date: string;
      due_date: string;
      total_amount: number;
      paid_amount?: number;
      notes?: string | null;
    }
  ) =>
    fetchJson<SupplierInvoice>(`/suppliers/${supplierId}/invoices`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateSupplierInvoice: (
    id: string,
    data: {
      invoice_number?: string;
      purchase_order_no?: string | null;
      invoice_date?: string;
      due_date?: string;
      total_amount?: number;
      paid_amount?: number;
      notes?: string | null;
    }
  ) =>
    fetchJson<SupplierInvoice>(`/supplier-invoices/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  recordSupplierInvoicePayment: (id: string, amount: number) =>
    fetchJson<SupplierInvoice>(`/supplier-invoices/${id}/payment`, {
      method: 'POST',
      body: JSON.stringify({ amount }),
    }),
  deleteSupplierInvoice: (id: string) =>
    fetchJson<void>(`/supplier-invoices/${id}`, {
      method: 'DELETE',
    }),

  // Products
  getProducts: (filters?: {
    search?: string;
    mode?: ProductSearchMode;
    searchMode?: ProductSearchMode;
    categoryId?: string;
    brand?: string;
    stockStatus?: string;
    saleStatus?: string;
    limit?: number;
    offset?: number;
    minScore?: number;
  }, options?: RequestInit) => {
    const params = new URLSearchParams();
    if (filters?.search) params.append('search', filters.search);
    const mode = filters?.searchMode || filters?.mode;
    if (mode) params.append('mode', mode);
    if (filters?.categoryId) params.append('categoryId', filters.categoryId);
    if (filters?.brand) params.append('brand', filters.brand);
    if (filters?.stockStatus && filters.stockStatus !== 'all') params.append('stockStatus', filters.stockStatus);
    if (filters?.saleStatus && filters.saleStatus !== 'all') params.append('saleStatus', filters.saleStatus);
    if (filters?.limit) params.append('limit', String(filters.limit));
    if (filters?.offset) params.append('offset', String(filters.offset));
    if (filters?.minScore) params.append('minScore', String(filters.minScore));
    const queryStr = params.toString() ? `?${params.toString()}` : '';
    return fetchJson<Product[]>(`/products${queryStr}`, options);
  },
  getEmbeddingStatus: (options?: RequestInit) =>
    fetchJson<EmbeddingStatusResponse>('/products/embedding-status', options),
  reindexProductEmbeddings: (params?: { force?: boolean }) =>
    fetchJson<ReindexEmbeddingsResponse>('/products/reindex-embeddings', {
      method: 'POST',
      body: JSON.stringify(params || {}),
    }),
  getProductById: (id: string) => fetchJson<Product>(`/products/${id}`),
  createProduct: (data: any) =>
    fetchJson<Product>('/products', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateProduct: (id: string, data: any) =>
    fetchJson<Product>(`/products/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  toggleProductStatus: (id: string) =>
    fetchJson<{ success: boolean; data: Product; message: string }>(`/products/${id}/toggle-status`, {
      method: 'PATCH',
    }),
  deleteProduct: (id: string) =>
    fetchJson<void>(`/products/${id}`, {
      method: 'DELETE',
    }),

  // Variants & Units
  addVariant: (productId: string, data: any) =>
    fetchJson<any>(`/products/${productId}/variants`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  bulkUpdateVariantAttributes: (
    productId: string,
    data: {
      updates: Array<{ variant_id: string; attributes: Record<string, string> }>;
      variant_options?: string[];
    }
  ) =>
    fetchJson<{ success: boolean; message: string; data: any }>(
      `/products/${productId}/variants/bulk-attributes`,
      {
        method: 'PUT',
        body: JSON.stringify(data),
      }
    ),
  updateVariant: (variantId: string, data: any) =>
    fetchJson<any>(`/variants/${variantId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  toggleVariantStatus: (variantId: string) =>
    fetchJson<{ success: boolean; data: any; message: string }>(`/variants/${variantId}/toggle-status`, {
      method: 'PATCH',
    }),
  deleteVariant: (variantId: string) =>
    fetchJson<void>(`/variants/${variantId}`, {
      method: 'DELETE',
    }),
  addUnit: (variantId: string, data: any) =>
    fetchJson<any>(`/variants/${variantId}/units`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateUnit: (unitId: string, data: any) =>
    fetchJson<any>(`/units/${unitId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  deleteUnit: (unitId: string) =>
    fetchJson<void>(`/units/${unitId}`, {
      method: 'DELETE',
    }),

  // Restrukturisasi Katalog (Pindah Varian, Gabung Produk, Promosi Varian)
  moveVariant: async (
    variantId: string,
    data: {
      target_product_id: string;
      new_variant_name?: string;
      new_sku?: string;
      source_empty_action?: 'delete' | 'deactivate' | 'keep';
      notes?: string;
    }
  ) => {
    const res = await fetchJson<RestructureResult>(`/variants/${variantId}/move`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    invalidateMasterDataCache();
    return res;
  },

  moveVariants: async (productId: string, data: MoveVariantsPayload) => {
    const res = await fetchJson<RestructureResult>(`/products/${productId}/move-variants`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    invalidateMasterDataCache();
    return res;
  },

  mergeProduct: async (sourceProductId: string, data: MergeProductPayload) => {
    const res = await fetchJson<RestructureResult>(`/products/${sourceProductId}/merge`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    invalidateMasterDataCache();
    return res;
  },

  bulkMergeProducts: async (data: BulkMergeProductsPayload) => {
    const res = await fetchJson<BulkMergeResult>('/products/bulk-merge', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    invalidateMasterDataCache();
    return res;
  },

  promoteVariant: async (variantId: string, data: PromoteVariantPayload) => {
    const res = await fetchJson<RestructureResult>(`/variants/${variantId}/promote`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    invalidateMasterDataCache();
    return res;
  },

  // Stock Adjustments
  adjustStock: (data: {
    variant_id: string;
    adjustment_mode: 'SET' | 'ADD' | 'SUBTRACT';
    amount: number;
    movement_type: string;
    reference_no?: string;
    notes: string;
    price_update?: PriceUpdateOnRestock;
  }) =>
    fetchJson<any>('/stock/adjust', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  getStockMovements: (filters?: {
    variantId?: string;
    productId?: string;
    siteId?: string;
    type?: string;
    search?: string;
    dateFrom?: string;
    dateTo?: string;
    limit?: number;
    offset?: number;
  }) => {
    const params = new URLSearchParams();
    if (filters?.variantId) params.append('variantId', filters.variantId);
    if (filters?.productId) params.append('productId', filters.productId);
    if (filters?.siteId && filters.siteId !== 'ALL') params.append('siteId', filters.siteId);
    if (filters?.type && filters.type !== 'ALL') params.append('type', filters.type);
    if (filters?.search) params.append('search', filters.search);
    if (filters?.dateFrom) params.append('dateFrom', filters.dateFrom);
    if (filters?.dateTo) params.append('dateTo', filters.dateTo);
    if (filters?.limit) params.append('limit', String(filters.limit));
    if (filters?.offset !== undefined) params.append('offset', String(filters.offset));
    const queryStr = params.toString() ? `?${params.toString()}` : '';
    return fetchJson<{ total: number; items: StockMovement[] }>(`/stock/movements${queryStr}`);
  },

  // Stock Reservations (Titip Simpan Barang / Ambil Nanti)
  getReservations: (
    params?: {
      status?: string;
      siteId?: string;
      search?: string;
      deadlineStatus?: string;
      dateFrom?: string;
      dateTo?: string;
      limit?: number;
      offset?: number;
    },
    options?: RequestInit
  ) => {
    const query = new URLSearchParams();
    if (params?.status && params.status !== 'ALL') query.append('status', params.status);
    if (params?.siteId && params.siteId !== 'ALL') query.append('siteId', params.siteId);
    if (params?.search) query.append('search', params.search);
    if (params?.deadlineStatus && params.deadlineStatus !== 'all') query.append('deadlineStatus', params.deadlineStatus);
    if (params?.dateFrom) query.append('dateFrom', params.dateFrom);
    if (params?.dateTo) query.append('dateTo', params.dateTo);
    if (params?.limit) query.append('limit', String(params.limit));
    if (params?.offset !== undefined) query.append('offset', String(params.offset));
    const queryStr = query.toString() ? `?${query.toString()}` : '';
    return fetchJson<{ items: StockReservation[]; total: number }>(`/reservations${queryStr}`, options);
  },

  getReservationById: (id: string, options?: RequestInit) =>
    fetchJson<StockReservation>(`/reservations/${id}`, options),

  getReservationAlerts: (options?: RequestInit) =>
    fetchJson<ReservationAlertSummary>('/reservations/alerts', options),

  createReservation: (data: {
    customer_name: string;
    customer_phone?: string;
    customer_address?: string;
    invoice_no?: string;
    pickup_deadline: string;
    notes?: string;
    created_by?: string;
    items: Array<{
      variant_id: string;
      unit_id?: string;
      unit_name: string;
      conversion_factor: number;
      qty_ordered_unit: number;
    }>;
  }) =>
    fetchJson<StockReservation>('/reservations', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  pickupReservation: (
    id: string,
    data: {
      receiver_name: string;
      vehicle_plate?: string;
      notes?: string;
      items: Array<{
        item_id: string;
        qty_picked_up_base: number;
      }>;
    }
  ) =>
    fetchJson<StockReservation>(`/reservations/${id}/pickup`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  extendReservationDeadline: (
    id: string,
    data: {
      new_deadline: string;
      notes?: string;
    }
  ) =>
    fetchJson<any>(`/reservations/${id}/extend-deadline`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),

  cancelReservation: (
    id: string,
    data: {
      reason: string;
    }
  ) =>
    fetchJson<any>(`/reservations/${id}/cancel`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  closePartialReservation: (
    id: string,
    data: {
      settlement_type: string;
      reason: string;
    }
  ) =>
    fetchJson<StockReservation>(`/reservations/${id}/close-partial`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // Role & Permissions Management
  getRoles: (options?: RequestInit) => fetchJson<RoleDefinition[]>('/roles', options),

  getPermissionCatalog: (options?: RequestInit) =>
    fetchJson<any>('/roles/permissions', options),

  createRole: (data: {
    code: string;
    name: string;
    short_name?: string;
    description?: string;
    badge_color?: string;
    hierarchy_level?: number;
    permissions: Permission[];
  }) =>
    fetchJson<RoleDefinition>('/roles', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  updateRole: (
    code: string,
    data: {
      name?: string;
      short_name?: string;
      description?: string;
      badge_color?: string;
      hierarchy_level?: number;
      permissions?: Permission[];
    }
  ) =>
    fetchJson<RoleDefinition>(`/roles/${code}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  deleteRole: (code: string) =>
    fetchJson<void>(`/roles/${code}`, {
      method: 'DELETE',
    }),

  // Bulk Import Data (Excel & CSV)
  downloadImportTemplate: async (
    entity: ImportEntityType,
    format: ImportFileFormat = 'xlsx',
    options?: RequestInit
  ) => {
    const params = new URLSearchParams({ format });
    const { blob, filename } = await fetchBlob(
      `/import/templates/${entity}?${params.toString()}`,
      options
    );
    return {
      blob,
      filename: filename || `template-import-${entity}.${format}`,
    };
  },

  previewImport: (
    entity: ImportEntityType,
    file: File,
    mode: ImportDuplicateMode = 'skip',
    options?: Omit<RequestInit, 'body'>
  ) => {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('mode', mode);
    return fetchFormData<ImportPreviewResult>(`/import/${entity}/preview`, formData, options);
  },

  commitImport: async (
    entity: ImportEntityType,
    file: File,
    mode: ImportDuplicateMode = 'skip',
    skipInvalidRows = false,
    options?: Omit<RequestInit, 'body'>
  ) => {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('mode', mode);
    formData.append('skip_invalid_rows', String(skipInvalidRows));
    const result = await fetchFormData<ImportCommitResult>(`/import/${entity}/commit`, formData, options);
    invalidateMasterDataCache(); // Clear master data caches so subsequent views receive freshly imported data
    return result;
  },

  getImportBatches: (params?: { entity?: ImportEntityType; page?: number; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.entity) qs.set('entity', params.entity);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.limit) qs.set('limit', String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return fetchJson<ImportBatchListResponse>(`/import/batches${suffix}`);
  },

  rollbackImportBatch: async (batchId: string) => {
    const result = await fetchJson<ImportRollbackResult>(`/import/batches/${batchId}/rollback`, {
      method: 'POST',
    });
    invalidateMasterDataCache();
    return result;
  },

  // Data Export & Database Backup
  getExportStats: () => fetchJson<ExportStatsResponse>('/export/stats'),

  downloadEntityExport: async (
    entity: ExportEntityType,
    format: ExportFileFormat = 'xlsx'
  ) => {
    const { blob, filename } = await fetchBlob(`/export/${entity}?format=${format}`);
    triggerBrowserBlobDownload(blob, `${APP_BRAND.exportPrefix}-export-${entity}.${format}`, filename);
  },

  downloadFullWorkbook: async (format: 'xlsx' | 'json' = 'xlsx') => {
    const { blob, filename } = await fetchBlob(`/export/full-workbook?format=${format}`);
    triggerBrowserBlobDownload(blob, `${APP_BRAND.exportPrefix}-full-backup.${format}`, filename);
  },

  downloadDatabaseSql: async () => {
    const { blob, filename } = await fetchBlob('/export/database/sql');
    triggerBrowserBlobDownload(blob, `${APP_BRAND.exportPrefix}-database-dump.sql`, filename);
  },

  restoreDatabase: async (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    const result = await fetchFormData<RestoreDatabaseResult>(
      '/export/database/restore',
      formData
    );
    invalidateMasterDataCache();
    return result;
  },

  // Price History & Analytics
  getPriceHistory: (params?: {
    product_id?: string;
    variant_id?: string;
    unit_name?: string;
    supplier_id?: string;
    source?: string;
    direction?: string;
    search?: string;
    start_date?: string;
    end_date?: string;
    limit?: number;
    offset?: number;
  }) => {
    const query = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([k, v]) => {
        if (v !== undefined && v !== null && v !== '') {
          query.set(k, String(v));
        }
      });
    }
    const qStr = query.toString();
    return fetchJson<{
      entries: PriceHistoryEntry[];
      total: number;
      limit: number;
      offset: number;
    }>(`/price-history${qStr ? `?${qStr}` : ''}`);
  },

  getVariantPriceAnalytics: (variantId: string) =>
    fetchJson<VariantPriceAnalytics>(`/variants/${variantId}/price-analytics`),

  getProductPriceAnalytics: (productId: string) =>
    fetchJson<ProductPriceAnalytics>(`/products/${productId}/price-analytics`),

  getPriceOverviewAnalytics: () =>
    fetchJson<PriceOverviewAnalytics>('/price-analytics/overview'),

  getMarginThreshold: () =>
    fetchJson<{ margin_threshold: number }>('/pricing/threshold'),

  updateMarginThreshold: (threshold: number) =>
    fetchJson<{ success: boolean; margin_threshold: number; message: string }>('/pricing/threshold', {
      method: 'PUT',
      body: JSON.stringify({ margin_threshold: threshold }),
    }),

  previewBulkPriceUpdate: (payload: BulkPriceUpdatePayload) =>
    fetchJson<BulkPricePreviewResponse>('/pricing/bulk-update/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  commitBulkPriceUpdate: (payload: BulkPriceUpdatePayload) =>
    fetchJson<{ success: boolean; updated_count: number; message: string; batch_id?: string }>('/pricing/bulk-update/commit', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getSystemVersion: async (): Promise<SystemVersionPayload> => {
    const data = await fetchJson<SystemVersionPayload>('/version');
    reportServerVersion(data?.version);
    return data;
  },

  // Goods Issues (Modul Barang Keluar / Outbound Multi-Item — Issue #22)
  getGoodsIssueSummary: () =>
    fetchJson<import('../types').GoodsIssueSummary>('/goods-issues/summary'),

  getGoodsIssues: (filters?: {
    status?: string;
    issueType?: string;
    dateFrom?: string;
    dateTo?: string;
    search?: string;
    limit?: number;
    offset?: number;
  }) => {
    const query = new URLSearchParams();
    if (filters?.status && filters.status !== 'ALL') query.set('status', filters.status);
    if (filters?.issueType && filters.issueType !== 'ALL') query.set('issueType', filters.issueType);
    if (filters?.dateFrom) query.set('dateFrom', filters.dateFrom);
    if (filters?.dateTo) query.set('dateTo', filters.dateTo);
    if (filters?.search) query.set('search', filters.search);
    if (filters?.limit) query.set('limit', String(filters.limit));
    if (filters?.offset !== undefined) query.set('offset', String(filters.offset));
    const qStr = query.toString();
    return fetchJson<{
      items: import('../types').GoodsIssueDetail[];
      total: number;
      limit: number;
      offset: number;
    }>(`/goods-issues${qStr ? `?${qStr}` : ''}`);
  },

  getGoodsIssueById: (idOrCode: string) =>
    fetchJson<import('../types').GoodsIssueDetail>(
      `/goods-issues/${encodeURIComponent(idOrCode)}`
    ),

  createGoodsIssue: (
    payload: import('../types').CreateGoodsIssuePayload,
    idempotencyKey?: string
  ) =>
    fetchJson<import('../types').GoodsIssueDetail>('/goods-issues', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(payload),
    }),

  voidGoodsIssue: (
    idOrCode: string,
    payload: { void_reason: string },
    idempotencyKey?: string
  ) =>
    fetchJson<import('../types').GoodsIssueDetail>(
      `/goods-issues/${encodeURIComponent(idOrCode)}/void`,
      {
        method: 'POST',
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
        body: JSON.stringify(payload),
      }
    ),

  // Inventory Analytics: Pusat Stok Kosong/Kritis & Stock Velocity (Issue #23)
  getStockAlerts: (filters?: {
    severity?: string;
    siteId?: string;
    supplierId?: string;
    categoryId?: string;
    brand?: string;
    search?: string;
    targetCoverDays?: number;
    limit?: number;
    offset?: number;
  }) => {
    const query = new URLSearchParams();
    if (filters?.severity && filters.severity !== 'ALL') query.set('severity', filters.severity);
    if (filters?.siteId && filters.siteId !== 'ALL') query.set('siteId', filters.siteId);
    if (filters?.supplierId) query.set('supplierId', filters.supplierId);
    if (filters?.categoryId) query.set('categoryId', filters.categoryId);
    if (filters?.brand) query.set('brand', filters.brand);
    if (filters?.search) query.set('search', filters.search);
    if (filters?.targetCoverDays) query.set('targetCoverDays', String(filters.targetCoverDays));
    if (filters?.limit) query.set('limit', String(filters.limit));
    if (filters?.offset !== undefined) query.set('offset', String(filters.offset));
    const qStr = query.toString();
    return fetchJson<import('../types').StockAlertsResponse>(
      `/inventory-analytics/stock-alerts${qStr ? `?${qStr}` : ''}`
    );
  },

  getStockVelocity: (filters?: {
    days?: number;
    dateFrom?: string;
    dateTo?: string;
    targetCoverDays?: number;
    movementClass?: string;
    siteId?: string;
    supplierId?: string;
    categoryId?: string;
    brand?: string;
    search?: string;
    sortBy?: string;
    sortDir?: 'asc' | 'desc';
    limit?: number;
    offset?: number;
  }) => {
    const query = new URLSearchParams();
    if (filters?.days) query.set('days', String(filters.days));
    if (filters?.dateFrom) query.set('dateFrom', filters.dateFrom);
    if (filters?.dateTo) query.set('dateTo', filters.dateTo);
    if (filters?.targetCoverDays) query.set('targetCoverDays', String(filters.targetCoverDays));
    if (filters?.movementClass && filters.movementClass !== 'ALL') {
      query.set('movementClass', filters.movementClass);
    }
    if (filters?.siteId && filters.siteId !== 'ALL') query.set('siteId', filters.siteId);
    if (filters?.supplierId) query.set('supplierId', filters.supplierId);
    if (filters?.categoryId) query.set('categoryId', filters.categoryId);
    if (filters?.brand) query.set('brand', filters.brand);
    if (filters?.search) query.set('search', filters.search);
    if (filters?.sortBy) query.set('sortBy', filters.sortBy);
    if (filters?.sortDir) query.set('sortDir', filters.sortDir);
    if (filters?.limit) query.set('limit', String(filters.limit));
    if (filters?.offset !== undefined) query.set('offset', String(filters.offset));
    const qStr = query.toString();
    return fetchJson<import('../types').VelocityOverviewResponse>(
      `/inventory-analytics/velocity${qStr ? `?${qStr}` : ''}`
    );
  },

  getVariantVelocityDetail: (variantId: string, params?: { days?: number; targetCoverDays?: number }) => {
    const query = new URLSearchParams();
    if (params?.days) query.set('days', String(params.days));
    if (params?.targetCoverDays) query.set('targetCoverDays', String(params.targetCoverDays));
    const qStr = query.toString();
    return fetchJson<import('../types').VariantVelocityDetailResponse>(
      `/inventory-analytics/variants/${encodeURIComponent(variantId)}${qStr ? `?${qStr}` : ''}`
    );
  },

  downloadRestockExport: async (filters?: {
    severity?: string;
    supplierId?: string;
    categoryId?: string;
    brand?: string;
    search?: string;
    targetCoverDays?: number;
  }) => {
    const query = new URLSearchParams();
    if (filters?.severity && filters.severity !== 'ALL') query.set('severity', filters.severity);
    if (filters?.supplierId) query.set('supplierId', filters.supplierId);
    if (filters?.categoryId) query.set('categoryId', filters.categoryId);
    if (filters?.brand) query.set('brand', filters.brand);
    if (filters?.search) query.set('search', filters.search);
    if (filters?.targetCoverDays) query.set('targetCoverDays', String(filters.targetCoverDays));
    const qStr = query.toString();
    const { blob, filename } = await fetchBlob(
      `/inventory-analytics/export/restock${qStr ? `?${qStr}` : ''}`
    );
    triggerBrowserBlobDownload(blob, 'daftar-belanja-stok-kritis.xlsx', filename);
  },

  downloadVelocityExport: async (filters?: {
    days?: number;
    dateFrom?: string;
    dateTo?: string;
    targetCoverDays?: number;
    movementClass?: string;
    supplierId?: string;
    categoryId?: string;
    brand?: string;
    search?: string;
    sortBy?: string;
    sortDir?: 'asc' | 'desc';
  }) => {
    const query = new URLSearchParams();
    if (filters?.days) query.set('days', String(filters.days));
    if (filters?.dateFrom) query.set('dateFrom', filters.dateFrom);
    if (filters?.dateTo) query.set('dateTo', filters.dateTo);
    if (filters?.targetCoverDays) query.set('targetCoverDays', String(filters.targetCoverDays));
    if (filters?.movementClass && filters.movementClass !== 'ALL') {
      query.set('movementClass', filters.movementClass);
    }
    if (filters?.supplierId) query.set('supplierId', filters.supplierId);
    if (filters?.categoryId) query.set('categoryId', filters.categoryId);
    if (filters?.brand) query.set('brand', filters.brand);
    if (filters?.search) query.set('search', filters.search);
    if (filters?.sortBy) query.set('sortBy', filters.sortBy);
    if (filters?.sortDir) query.set('sortDir', filters.sortDir);
    const qStr = query.toString();
    const { blob, filename } = await fetchBlob(
      `/inventory-analytics/export/velocity${qStr ? `?${qStr}` : ''}`
    );
    triggerBrowserBlobDownload(blob, 'analisa-velocity-deadstock.xlsx', filename);
  },

  // Goods Receipts (Monitoring Barang Masuk per Nota/Truk — Issue #24 / #15)
  getGoodsReceiptSummary: () =>
    fetchJson<import('../types').GoodsReceiptSummaryStats>('/goods-receipts/summary'),

  getGoodsReceipts: (filters?: {
    status?: string;
    supplierId?: string;
    hasRejection?: boolean;
    search?: string;
    limit?: number;
    offset?: number;
  }) => {
    const query = new URLSearchParams();
    if (filters?.status && filters.status !== 'ALL') query.set('status', filters.status);
    if (filters?.supplierId) query.set('supplierId', filters.supplierId);
    if (filters?.hasRejection === true) query.set('hasRejection', 'true');
    if (filters?.search?.trim()) query.set('search', filters.search.trim());
    if (filters?.limit) query.set('limit', String(filters.limit));
    if (filters?.offset !== undefined) query.set('offset', String(filters.offset));
    const qStr = query.toString();
    return fetchJson<import('../types').GoodsReceiptListResponse>(
      `/goods-receipts${qStr ? `?${qStr}` : ''}`
    );
  },

  getGoodsReceiptById: (idOrCode: string) =>
    fetchJson<import('../types').GoodsReceiptDetail>(
      `/goods-receipts/${encodeURIComponent(idOrCode)}`
    ),

  closePartialGoodsReceipt: (id: string, payload: { notes: string }) =>
    fetchJson<import('../types').GoodsReceiptDetail>(
      `/goods-receipts/${encodeURIComponent(id)}/close-partial`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  cancelGoodsReceipt: (id: string, payload: { reason: string }) =>
    fetchJson<import('../types').GoodsReceiptDetail>(
      `/goods-receipts/${encodeURIComponent(id)}/cancel`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  // Stock Opname & Approval (Issue #24 / #16)
  getOpnameSummary: () =>
    fetchJson<import('../types').StockOpnameDashboardSummary>('/stock-opnames/summary'),

  getOpnameConfig: () =>
    fetchJson<import('../types').OpnameApprovalConfig>('/stock-opnames/config'),

  updateOpnameConfig: (payload: import('../types').OpnameApprovalConfig) =>
    fetchJson<import('../types').OpnameApprovalConfig>('/stock-opnames/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  getOpnameSessions: (
    filters?: {
      status?: string;
      siteId?: string;
      scopeType?: string;
      categoryId?: string;
      search?: string;
      dateFrom?: string;
      dateTo?: string;
      limit?: number;
      offset?: number;
    },
    options?: RequestInit
  ) => {
    const query = new URLSearchParams();
    if (filters?.status && filters.status !== 'ALL') query.set('status', filters.status);
    if (filters?.siteId && filters.siteId !== 'ALL') query.set('siteId', filters.siteId);
    if (filters?.scopeType && filters.scopeType !== 'ALL') query.set('scopeType', filters.scopeType);
    if (filters?.categoryId) query.set('categoryId', filters.categoryId);
    if (filters?.search?.trim()) query.set('search', filters.search.trim());
    if (filters?.dateFrom) query.set('dateFrom', filters.dateFrom);
    if (filters?.dateTo) query.set('dateTo', filters.dateTo);
    if (filters?.limit) query.set('limit', String(filters.limit));
    if (filters?.offset !== undefined) query.set('offset', String(filters.offset));
    const qStr = query.toString();
    return fetchJson<import('../types').StockOpnameListResponse>(
      `/stock-opnames${qStr ? `?${qStr}` : ''}`,
      options
    );
  },

  getOpnameVarianceItems: (filters?: {
    status?: string;
    siteId?: string;
    sessionId?: string;
    dateFrom?: string;
    dateTo?: string;
    onlyVariance?: boolean;
    search?: string;
    limit?: number;
    offset?: number;
  }) => {
    const query = new URLSearchParams();
    if (filters?.status) query.set('status', filters.status);
    if (filters?.siteId && filters.siteId !== 'ALL') query.set('siteId', filters.siteId);
    if (filters?.sessionId) query.set('sessionId', filters.sessionId);
    if (filters?.dateFrom) query.set('dateFrom', filters.dateFrom);
    if (filters?.dateTo) query.set('dateTo', filters.dateTo);
    if (filters?.onlyVariance !== undefined) query.set('onlyVariance', String(filters.onlyVariance));
    if (filters?.search?.trim()) query.set('search', filters.search.trim());
    if (filters?.limit) query.set('limit', String(filters.limit));
    if (filters?.offset !== undefined) query.set('offset', String(filters.offset));
    const qStr = query.toString();
    return fetchJson<import('../types').StockOpnameVarianceReportResponse>(
      `/stock-opnames/variance-items${qStr ? `?${qStr}` : ''}`
    );
  },

  getOpnameSessionById: (idOrCode: string) =>
    fetchJson<import('../types').StockOpnameSessionDetail>(
      `/stock-opnames/${encodeURIComponent(idOrCode)}`
    ),

  approveOpnameSession: (
    idOrCode: string,
    payload: { review_notes?: string },
    idempotencyKey?: string
  ) =>
    fetchJson<import('../types').StockOpnameSessionDetail>(
      `/stock-opnames/${encodeURIComponent(idOrCode)}/approve`,
      {
        method: 'POST',
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
        body: JSON.stringify(payload),
      }
    ),

  rejectOpnameSession: (
    idOrCode: string,
    payload: { review_notes: string; reopen?: boolean }
  ) =>
    fetchJson<import('../types').StockOpnameSessionDetail>(
      `/stock-opnames/${encodeURIComponent(idOrCode)}/reject`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  cancelOpnameSession: (idOrCode: string, payload: { cancel_reason: string }) =>
    fetchJson<import('../types').StockOpnameSessionDetail>(
      `/stock-opnames/${encodeURIComponent(idOrCode)}/cancel`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  // Multi-Location Storage Sites (Issue #28 / #31)
  getSites: (filters?: { search?: string; siteType?: string; isActive?: boolean }) => {
    const query = new URLSearchParams();
    if (filters?.search?.trim()) query.set('search', filters.search.trim());
    if (filters?.siteType) query.set('siteType', filters.siteType);
    if (filters?.isActive !== undefined) query.set('isActive', String(filters.isActive));
    const qStr = query.toString();
    return fetchJson<import('../types').StorageSite[]>(`/sites${qStr ? `?${qStr}` : ''}`);
  },

  getSiteById: (idOrCode: string) =>
    fetchJson<import('../types').StorageSite>(`/sites/${encodeURIComponent(idOrCode)}`),

  getSiteStocks: (
    siteIdOrCode: string,
    filters?: { search?: string; onlyInStock?: boolean; limit?: number; offset?: number }
  ) => {
    const query = new URLSearchParams();
    if (filters?.search?.trim()) query.set('search', filters.search.trim());
    if (filters?.onlyInStock) query.set('onlyInStock', 'true');
    if (filters?.limit) query.set('limit', String(filters.limit));
    if (filters?.offset !== undefined) query.set('offset', String(filters.offset));
    const qStr = query.toString();
    return fetchJson<{
      site: import('../types').StorageSite;
      total: number;
      limit: number;
      offset: number;
      items: import('../types').SiteVariantStock[];
    }>(`/sites/${encodeURIComponent(siteIdOrCode)}/stocks${qStr ? `?${qStr}` : ''}`);
  },

  createSite: (payload: import('../types').CreateStorageSiteRequest) =>
    fetchJson<import('../types').StorageSite>('/sites', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateSite: (idOrCode: string, payload: import('../types').UpdateStorageSiteRequest) =>
    fetchJson<import('../types').StorageSite>(`/sites/${encodeURIComponent(idOrCode)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  // Store Replenishment Alerts ("Stok Toko Menipis (Cadangan Gudang Tersedia)" — Issue #31)
  getStoreReplenishmentAlerts: (filters?: {
    severity?: string;
    warehouseSiteId?: string;
    categoryId?: string;
    brand?: string;
    search?: string;
    targetCoverDays?: number;
    limit?: number;
    offset?: number;
  }) => {
    const query = new URLSearchParams();
    if (filters?.severity && filters.severity !== 'ALL') query.set('severity', filters.severity);
    if (filters?.warehouseSiteId) query.set('warehouseSiteId', filters.warehouseSiteId);
    if (filters?.categoryId) query.set('categoryId', filters.categoryId);
    if (filters?.brand) query.set('brand', filters.brand);
    if (filters?.search?.trim()) query.set('search', filters.search.trim());
    if (filters?.targetCoverDays) query.set('targetCoverDays', String(filters.targetCoverDays));
    if (filters?.limit) query.set('limit', String(filters.limit));
    if (filters?.offset !== undefined) query.set('offset', String(filters.offset));
    const qStr = query.toString();
    return fetchJson<import('../types').StoreReplenishmentAlertsResponse>(
      `/inventory-analytics/store-replenishment${qStr ? `?${qStr}` : ''}`
    );
  },

  // Stock Transfers (Transfer Stok Antar-Lokasi — Issue #30 / #31)
  getStockTransfers: async (
    filters?: import('../types').StockTransferListFilters
  ): Promise<import('../types').StockTransferListResponse> => {
    const query = new URLSearchParams();
    if (filters?.status && filters.status !== 'ALL') query.set('status', filters.status);
    if (filters?.fromSiteId) query.set('fromSiteId', filters.fromSiteId);
    if (filters?.toSiteId) query.set('toSiteId', filters.toSiteId);
    if (filters?.search?.trim()) query.set('search', filters.search.trim());
    if (filters?.page) query.set('page', String(filters.page));
    if (filters?.limit) query.set('limit', String(filters.limit));
    const qStr = query.toString();
    const res = await executeWithAuthRetry(
      `/stock-transfers${qStr ? `?${qStr}` : ''}`,
      (token) => {
        const headers: Record<string, string> = {};
        if (token) headers.Authorization = `Bearer ${token}`;
        return { headers };
      }
    );
    const payload = await safeParseJson(res);
    if (!res.ok || payload?.success === false) {
      throwApiErrorFromPayload(res, payload);
    }
    return {
      data: Array.isArray(payload?.data) ? payload.data : [],
      total: Number(payload?.total || 0),
      page: Number(payload?.page || 1),
      limit: Number(payload?.limit || 20),
      summary: payload?.summary || {
        in_transit_count: 0,
        completed_today_count: 0,
        completed_count: 0,
        cancelled_count: 0,
      },
    };
  },

  getStockTransferById: (id: string) =>
    fetchJson<import('../types').StockTransfer>(`/stock-transfers/${encodeURIComponent(id)}`),

  createStockTransfer: (payload: import('../types').CreateStockTransferRequest) =>
    fetchJson<import('../types').StockTransfer>('/stock-transfers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Warehouse Pickup Tickets (Pantauan Struk Ambil Gudang PKP-... — Issue #40)
  getPickupTickets: async (
    filters?: import('../types').WarehousePickupTicketListFilters
  ): Promise<import('../types').WarehousePickupTicketListResponse> => {
    const query = new URLSearchParams();
    if (filters?.status && filters.status !== 'ALL') query.set('status', filters.status);
    if (filters?.siteId) query.set('siteId', filters.siteId);
    if (filters?.orderId) query.set('orderId', filters.orderId);
    if (filters?.search?.trim()) query.set('search', filters.search.trim());
    if (filters?.dateFrom) query.set('dateFrom', filters.dateFrom);
    if (filters?.dateTo) query.set('dateTo', filters.dateTo);
    if (filters?.page) query.set('page', String(filters.page));
    if (filters?.limit) query.set('limit', String(filters.limit));
    const qStr = query.toString();
    const res = await executeWithAuthRetry(
      `/pickup-tickets${qStr ? `?${qStr}` : ''}`,
      (token) => {
        const headers: Record<string, string> = {};
        if (token) headers.Authorization = `Bearer ${token}`;
        return { headers };
      }
    );
    const payload = await safeParseJson(res);
    if (!res.ok || payload?.success === false) {
      throwApiErrorFromPayload(res, payload);
    }
    return {
      data: Array.isArray(payload?.data) ? payload.data : [],
      total: Number(payload?.total || 0),
      page: Number(payload?.page || 1),
      limit: Number(payload?.limit || 20),
      summary: payload?.summary || {
        pending_pickup_count: 0,
        partial_pickup_count: 0,
        completed_today_count: 0,
        completed_count: 0,
        cancelled_count: 0,
        by_site: [],
      },
    };
  },

  getPickupTicketByCode: (code: string) =>
    fetchJson<import('../types').WarehousePickupTicket>(
      `/pickup-tickets/by-code/${encodeURIComponent(code)}`
    ),

  completePickupTicket: (
    idOrCode: string,
    payload: import('../types').CompletePickupTicketRequest = {}
  ) =>
    fetchJson<import('../types').WarehousePickupTicket>(
      `/pickup-tickets/${encodeURIComponent(idOrCode)}/complete`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  // Reservation Pickup Coupons (Pantauan Kupon Titipan Gudang KPT-... — Issue #44)
  getReservationCouponConfig: () =>
    fetchJson<import('../types').ReservationPickupCouponConfig>('/reservation-coupons/config'),

  updateReservationCouponConfig: (payload: import('../types').ReservationPickupCouponConfig) =>
    fetchJson<import('../types').ReservationPickupCouponConfig>('/reservation-coupons/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  getReservationCoupons: async (
    filters?: import('../types').ReservationPickupCouponListFilters
  ): Promise<import('../types').ReservationPickupCouponListResponse> => {
    const query = new URLSearchParams();
    if (filters?.status && filters.status !== 'ALL') query.set('status', filters.status);
    if (filters?.siteId) query.set('siteId', filters.siteId);
    if (filters?.reservationId) query.set('reservationId', filters.reservationId);
    if (filters?.search?.trim()) query.set('search', filters.search.trim());
    if (filters?.dateFrom) query.set('dateFrom', filters.dateFrom);
    if (filters?.dateTo) query.set('dateTo', filters.dateTo);
    if (filters?.page) query.set('page', String(filters.page));
    if (filters?.limit) query.set('limit', String(filters.limit));
    const qStr = query.toString();
    const res = await executeWithAuthRetry(
      `/reservation-coupons${qStr ? `?${qStr}` : ''}`,
      (token) => {
        const headers: Record<string, string> = {};
        if (token) headers.Authorization = `Bearer ${token}`;
        return { headers };
      }
    );
    const payload = await safeParseJson(res);
    if (!res.ok || payload?.success === false) {
      throwApiErrorFromPayload(res, payload);
    }
    return {
      data: Array.isArray(payload?.data) ? payload.data : [],
      total: Number(payload?.total || 0),
      page: Number(payload?.page || 1),
      limit: Number(payload?.limit || 20),
      summary: payload?.summary || {
        pending_pickup_count: 0,
        completed_today_count: 0,
        completed_count: 0,
        expired_count: 0,
        cancelled_count: 0,
        by_site: [],
      },
    };
  },

  getReservationCouponById: (id: string) =>
    fetchJson<import('../types').ReservationPickupCoupon>(
      `/reservation-coupons/${encodeURIComponent(id)}`
    ),

  issueReservationCoupon: (
    reservationId: string,
    payload: import('../types').IssueReservationPickupCouponRequest
  ) =>
    fetchJson<import('../types').ReservationPickupCoupon>(
      `/reservations/${encodeURIComponent(reservationId)}/coupons`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  cancelReservationCoupon: (idOrCode: string, cancelReason?: string) =>
    fetchJson<import('../types').ReservationPickupCoupon>(
      `/reservation-coupons/${encodeURIComponent(idOrCode)}/cancel`,
      {
        method: 'POST',
        body: JSON.stringify({ cancel_reason: cancelReason?.trim() || undefined }),
      }
    ),

  getFeatureFlags: () => fetchJson<FeatureFlag[]>('/features'),

  updateFeatureFlag: (key: FeatureFlagKey, payload: UpdateFeatureFlagPayload) =>
    fetchJson<FeatureFlag>(`/admin/features/${encodeURIComponent(key)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
};
