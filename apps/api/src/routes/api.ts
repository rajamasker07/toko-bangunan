import { Router } from 'express';
import { env } from '../config/env.js';
import { AuthController } from '../controllers/authController.js';
import { BrandController } from '../controllers/brandController.js';
import { CategoryController } from '../controllers/categoryController.js';
import { DashboardController } from '../controllers/dashboardController.js';
import { ExportController } from '../controllers/exportController.js';
import { ImportController } from '../controllers/importController.js';
import { ProductController } from '../controllers/productController.js';
import { StockController } from '../controllers/stockController.js';
import { SupplierController } from '../controllers/supplierController.js';
import { UnitController } from '../controllers/unitController.js';
import { ReservationController } from '../controllers/reservationController.js';
import { ReservationCouponController } from '../controllers/reservationCouponController.js';
import { RoleController } from '../controllers/roleController.js';
import { SupplierInvoiceController } from '../controllers/supplierInvoiceController.js';
import { UserController } from '../controllers/userController.js';
import { VariantController } from '../controllers/variantController.js';
import { GoodsReceiptController } from '../controllers/goodsReceiptController.js';
import { GoodsIssueController } from '../controllers/goodsIssueController.js';
import { StockTransferService } from '../services/stockTransferService.js';
import { InventoryAnalyticsController } from '../controllers/inventoryAnalyticsController.js';
import { StockOpnameController } from '../controllers/stockOpnameController.js';
import { WarehouseLocationController } from '../controllers/warehouseLocationController.js';
import { NotificationController } from '../controllers/notificationController.js';
import { MediaController } from '../controllers/mediaController.js';
import { PriceHistoryController } from '../controllers/priceHistoryController.js';
import { LogController } from '../controllers/logController.js';
import { StorageSiteController } from '../controllers/storageSiteController.js';
import { ServiceOrderController } from '../controllers/serviceOrderController.js';
import { CartSoftHoldController } from '../controllers/cartSoftHoldController.js';
import { AppUpdateController } from '../controllers/appUpdateController.js';
import { FeatureFlagController } from '../controllers/featureFlagController.js';
import { FEATURE_FLAGS } from '@sahabat/shared/feature-flags';
import { requireFeature } from '../middleware/requireFeature.js';
import { sendErrorResponse } from '../utils/errors.js';
import { getAppVersionInfo } from '../utils/version.js';
import {
  requireAnyPermission,
  requireAuth,
  requirePermission,
} from '../middleware/auth.js';
import { createLoginRateLimiter, loginRateLimiter } from '../middleware/rateLimit.js';
import { importFileUpload, podImageUpload, sqlFileUpload } from '../middleware/upload.js';

const router = Router();
const shiftPinRateLimiter = createLoginRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxFailedPerAccount: 5,
  maxFailedPerIp: 25,
});

// ==========================================
// PUBLIC SYSTEM METADATA & AUTH ROUTES
// ==========================================
router.get('/version', (_req, res) => {
  res.json({ success: true, data: getAppVersionInfo() });
});
router.get('/app-update/releases', AppUpdateController.listReleases);
router.get('/app-update/assets/:assetId', AppUpdateController.downloadAsset);
router.post('/auth/login', loginRateLimiter, AuthController.login);
router.post('/auth/refresh', AuthController.refresh);
// Penyajian file bukti POD (memvalidasi HMAC signed query ?exp=&sig= ATAU Bearer JWT di controller)
router.get('/media/:id/file', MediaController.serveFile);

// ==========================================
// FAIL-CLOSED AUTH GATE (All routes below require valid active session)
// ==========================================
router.use(requireAuth);

// Feature Flags (remote toggle untuk fitur mobile — Issue #48)
router.get('/features', FeatureFlagController.list);
router.patch(
  '/admin/features/:key',
  requirePermission('roles:manage'),
  FeatureFlagController.update
);

// Self-service Auth & Profile
router.post('/auth/logout', AuthController.logout);
router.post('/auth/logout-all', AuthController.logoutAll);
router.get('/auth/me', AuthController.me);
router.patch('/auth/profile', AuthController.updateProfile);
router.post('/auth/change-password', AuthController.changePassword);
router.get('/auth/pin', AuthController.getShiftPinStatus);
router.put('/auth/pin', AuthController.setShiftPin);
router.delete('/auth/pin', AuthController.removeShiftPin);
router.get('/auth/shift-operators', AuthController.listShiftOperators);
router.post(
  '/auth/switch-operator',
  shiftPinRateLimiter,
  AuthController.switchOperatorByPin
);

// User Management (RBAC + hierarchy checks enforced in service)
router.get('/users', requirePermission('users:read'), UserController.list);
router.get('/users/:id', requirePermission('users:read'), UserController.getById);
router.post('/users', requirePermission('users:manage'), UserController.create);
router.put('/users/:id', requirePermission('users:manage'), UserController.update);
router.patch(
  '/users/:id/toggle-status',
  requirePermission('users:manage'),
  UserController.toggleStatus
);
router.post(
  '/users/:id/reset-password',
  requirePermission('users:manage'),
  UserController.resetPassword
);
router.put(
  '/users/:id/pin',
  requirePermission('users:manage'),
  UserController.setPin
);
router.delete(
  '/users/:id/pin',
  requirePermission('users:manage'),
  UserController.removePin
);
router.delete('/users/:id', requirePermission('users:delete'), UserController.delete);

// Role & Permission Management (Dynamic RBAC)
router.get(
  '/roles',
  requireAnyPermission('roles:manage', 'users:read'),
  RoleController.list
);
router.get(
  '/roles/permissions',
  requireAnyPermission('roles:manage', 'users:read'),
  RoleController.getPermissions
);
router.get(
  '/roles/:code',
  requireAnyPermission('roles:manage', 'users:read'),
  RoleController.getByCode
);
router.post('/roles', requirePermission('roles:manage'), RoleController.create);
router.put('/roles/:code', requirePermission('roles:manage'), RoleController.update);
router.delete('/roles/:code', requirePermission('roles:manage'), RoleController.delete);

// Dashboard summary
router.get('/dashboard/summary', requirePermission('dashboard:read'), DashboardController.summary);

// Inventory Analytics: Pusat Stok Kosong/Kritis & Stock Velocity / Dead Stock (Issue #23)
router.get(
  '/inventory-analytics/stock-alerts',
  requireAnyPermission('stock:read', 'dashboard:read', 'products:read'),
  InventoryAnalyticsController.getStockAlerts
);
router.get(
  '/inventory-analytics/store-replenishment',
  requireAnyPermission('stock:read', 'dashboard:read', 'products:read'),
  InventoryAnalyticsController.getStoreReplenishmentAlerts
);
router.get(
  '/inventory-analytics/velocity',
  requireAnyPermission('stock:read', 'dashboard:read', 'products:read'),
  InventoryAnalyticsController.getVelocityOverview
);
router.get(
  '/inventory-analytics/variants/:variantId',
  requireAnyPermission('stock:read', 'dashboard:read', 'products:read'),
  InventoryAnalyticsController.getVariantVelocity
);
router.get(
  '/inventory-analytics/export/restock',
  requireAnyPermission('data:export', 'stock:read', 'dashboard:read'),
  InventoryAnalyticsController.exportRestock
);
router.get(
  '/inventory-analytics/export/velocity',
  requireAnyPermission('data:export', 'stock:read', 'dashboard:read'),
  InventoryAnalyticsController.exportVelocity
);

// Master Units (Satuan Barang, anti-duplikat & searchable)
router.get('/units', requirePermission('master:read'), UnitController.list);
router.post(
  '/units',
  requireAnyPermission('master:write', 'products:create'),
  UnitController.create
);

// Master Titik Lokasi Penyimpanan (Toko Utama & Multi-Gudang — Issue #28)
router.get(
  '/sites',
  requireAnyPermission(
    'master:read',
    'stock:read',
    'products:read',
    'orders:read',
    'transfers:create',
    'transfers:receive'
  ),
  StorageSiteController.list
);
router.get(
  '/sites/:id',
  requireAnyPermission(
    'master:read',
    'stock:read',
    'products:read',
    'orders:read',
    'transfers:create',
    'transfers:receive'
  ),
  StorageSiteController.getById
);
router.get(
  '/sites/:id/stocks',
  requireAnyPermission('stock:read', 'products:read', 'master:read'),
  StorageSiteController.listStocks
);
router.post('/sites', requirePermission('master:write'), StorageSiteController.create);
router.put('/sites/:id', requirePermission('master:write'), StorageSiteController.update);

// Categories
router.get('/categories', requirePermission('master:read'), CategoryController.list);
router.get('/categories/:id', requirePermission('master:read'), CategoryController.getById);
router.post('/categories', requirePermission('master:write'), CategoryController.create);
router.put('/categories/:id', requirePermission('master:write'), CategoryController.update);
router.delete('/categories/:id', requirePermission('master:delete'), CategoryController.delete);

// Brands (master merek, anti-duplikat)
router.get('/brands', requirePermission('master:read'), BrandController.list);
router.post('/brands', requirePermission('master:write'), BrandController.create);
router.put('/brands/:id', requirePermission('master:write'), BrandController.update);
router.delete('/brands/:id', requirePermission('master:delete'), BrandController.delete);

// Suppliers (master pemasok / distributor)
router.get('/suppliers', requirePermission('suppliers:read'), SupplierController.list);
router.get('/suppliers/:id', requirePermission('suppliers:read'), SupplierController.getById);
router.post('/suppliers', requirePermission('master:write'), SupplierController.create);
router.put('/suppliers/:id', requirePermission('master:write'), SupplierController.update);
router.delete('/suppliers/:id', requirePermission('master:delete'), SupplierController.delete);

// Supplier Sales (Tim Sales per Supplier)
router.get(
  '/suppliers/:supplierId/sales',
  requirePermission('suppliers:read'),
  SupplierController.listSales
);
router.post(
  '/suppliers/:supplierId/sales',
  requirePermission('master:write'),
  SupplierController.createSales
);
router.get('/sales/:id', requirePermission('suppliers:read'), SupplierController.getSalesById);
router.put('/sales/:id', requirePermission('master:write'), SupplierController.updateSales);
router.put(
  '/suppliers/:supplierId/sales/:id',
  requirePermission('master:write'),
  SupplierController.updateSales
);
router.patch(
  '/sales/:id/toggle',
  requirePermission('master:write'),
  SupplierController.toggleSalesStatus
);
router.delete('/sales/:id', requirePermission('master:delete'), SupplierController.deleteSales);
router.delete(
  '/suppliers/:supplierId/sales/:id',
  requirePermission('master:delete'),
  SupplierController.deleteSales
);

// Supplier Invoices & Due Dates (Nota Hutang & Jatuh Tempo Pembelian)
router.get(
  '/suppliers/:supplierId/invoices',
  requirePermission('suppliers:read'),
  SupplierInvoiceController.listBySupplier
);
router.get(
  '/suppliers/:supplierId/invoices/summary',
  requirePermission('suppliers:read'),
  SupplierInvoiceController.getSummaryBySupplier
);
router.post(
  '/suppliers/:supplierId/invoices',
  requirePermission('master:write', 'products:view_buy_price'),
  SupplierInvoiceController.create
);
router.put(
  '/supplier-invoices/:id',
  requirePermission('master:write', 'products:view_buy_price'),
  SupplierInvoiceController.update
);
router.post(
  '/supplier-invoices/:id/payment',
  requirePermission('master:write', 'products:view_buy_price'),
  SupplierInvoiceController.recordPayment
);
router.delete(
  '/supplier-invoices/:id',
  requirePermission('master:delete', 'products:view_buy_price'),
  SupplierInvoiceController.delete
);

// Products
router.get('/catalog/sync', requirePermission('products:read'), ProductController.deltaSync);
router.get('/products', requirePermission('products:read'), ProductController.list);
router.get(
  '/products/embedding-status',
  requirePermission('products:read'),
  ProductController.getEmbeddingStatus
);
router.post(
  '/products/reindex-embeddings',
  requireAnyPermission('products:update', 'products:create', 'master:write'),
  ProductController.reindexEmbeddings
);
router.post(
  '/products/bulk-merge',
  requirePermission('products:update'),
  ProductController.bulkMerge
);
router.get(
  '/products/by-barcode/:code',
  requirePermission('products:read'),
  ProductController.getByBarcode
);
router.get('/products/:id', requirePermission('products:read'), ProductController.getById);
router.post('/products', requirePermission('products:create'), ProductController.create);
router.put('/products/:id', requirePermission('products:update'), ProductController.update);
router.patch(
  '/products/:id/toggle-status',
  requirePermission('products:update'),
  ProductController.toggleStatus
);
router.delete('/products/:id', requirePermission('products:delete'), ProductController.delete);
router.post(
  '/products/:id/move-variants',
  requirePermission('products:update'),
  ProductController.moveVariants
);
router.post(
  '/products/:id/merge',
  requirePermission('products:update'),
  ProductController.mergeProduct
);

// Product Variants
router.post(
  '/products/:productId/variants',
  requirePermission('products:create'),
  VariantController.addVariant
);
router.put(
  '/products/:productId/variants/bulk-attributes',
  requirePermission('products:update'),
  VariantController.bulkUpdateAttributes
);
router.get('/variants/:id', requirePermission('products:read'), VariantController.getById);
router.put('/variants/:id', requirePermission('products:update'), VariantController.updateVariant);
router.patch(
  '/variants/:id/toggle-status',
  requirePermission('products:update'),
  VariantController.toggleStatus
);
router.delete('/variants/:id', requirePermission('products:delete'), VariantController.deleteVariant);
router.post(
  '/variants/:id/move',
  requirePermission('products:update'),
  VariantController.moveVariant
);
router.post(
  '/variants/:id/promote',
  requireAnyPermission('products:create', 'products:update'),
  VariantController.promoteVariant
);

// Variant Units (Satuan Harga bertingkat)
router.post(
  '/variants/:variantId/units',
  requirePermission('pricing:write'),
  VariantController.addUnit
);
router.put('/units/:id', requirePermission('pricing:write'), VariantController.updateUnit);
router.delete('/units/:id', requirePermission('pricing:write'), VariantController.deleteUnit);

// Price History & Analytics (Histori Perubahan Harga & Margin)
router.get(
  '/price-history',
  requireAnyPermission('pricing:analytics', 'pricing:write', 'products:read'),
  PriceHistoryController.getHistory
);
router.get(
  '/price-analytics/overview',
  requireAnyPermission('pricing:analytics', 'pricing:write'),
  PriceHistoryController.getOverviewAnalytics
);
router.get(
  '/pricing/threshold',
  requireAnyPermission('pricing:analytics', 'pricing:write', 'pricing:threshold'),
  PriceHistoryController.getThreshold
);
router.put(
  '/pricing/threshold',
  requirePermission('pricing:threshold'),
  PriceHistoryController.updateThreshold
);
router.post(
  '/pricing/bulk-update/preview',
  requirePermission('pricing:write'),
  PriceHistoryController.previewBulkUpdate
);
router.post(
  '/pricing/bulk-update/commit',
  requirePermission('pricing:write'),
  PriceHistoryController.commitBulkUpdate
);
router.get(
  '/products/:id/price-analytics',
  requireAnyPermission('pricing:analytics', 'pricing:write', 'products:read'),
  PriceHistoryController.getProductAnalytics
);
router.get(
  '/variants/:id/price-analytics',
  requireAnyPermission('pricing:analytics', 'pricing:write', 'products:read'),
  PriceHistoryController.getVariantAnalytics
);

// Stock Adjustments & Movement Logs
router.post('/stock/adjust', requirePermission('stock:adjust'), StockController.adjust);
router.post(
  '/stock/reset-verification',
  requirePermission('stock:adjust'),
  StockController.resetVerification
);
router.post(
  '/stocks/reset-verification',
  requirePermission('stock:adjust'),
  StockController.resetVerification
);
router.get(
  '/stock/movements',
  requireAnyPermission('stock:read', 'reports:read'),
  StockController.movements
);

// Goods Receipts (Penerimaan Barang per Nota/Truk Supplier — Issue #15)
router.get('/goods-receipts', requirePermission('stock:read'), GoodsReceiptController.list);
router.get(
  '/goods-receipts/summary',
  requirePermission('stock:read'),
  GoodsReceiptController.summary
);
router.get('/goods-receipts/:id', requirePermission('stock:read'), GoodsReceiptController.getById);
router.post('/goods-receipts', requirePermission('stock:adjust'), GoodsReceiptController.create);
router.post(
  '/goods-receipts/:id/items',
  requirePermission('stock:adjust'),
  GoodsReceiptController.addItem
);
router.post(
  '/goods-receipts/:id/receive',
  requirePermission('stock:adjust'),
  GoodsReceiptController.receive
);
router.post(
  '/goods-receipts/:id/close-partial',
  requirePermission('stock:adjust'),
  GoodsReceiptController.closePartial
);
router.post(
  '/goods-receipts/:id/cancel',
  requirePermission('stock:adjust'),
  GoodsReceiptController.cancel
);

// Goods Issues (Modul Barang Keluar / Outbound Multi-Item — Issue #22)
router.get('/goods-issues/summary', requirePermission('stock:read'), GoodsIssueController.summary);
router.get('/goods-issues', requirePermission('stock:read'), GoodsIssueController.list);
router.get('/goods-issues/:id', requirePermission('stock:read'), GoodsIssueController.getById);
router.post('/goods-issues', requirePermission('stock:adjust'), GoodsIssueController.create);
router.post('/goods-issues/:id/void', requirePermission('stock:adjust'), GoodsIssueController.voidIssue);

// Stock Transfers (1-langkah saat ini; skema siap 2-langkah)
router.get('/stock-transfers', requirePermission('stock:read'), async (req, res) => {
  try {
    const result = await StockTransferService.listTransfers({
      status: req.query.status as any,
      fromSiteId: req.query.fromSiteId as string | undefined,
      toSiteId: req.query.toSiteId as string | undefined,
      search: req.query.search as string | undefined,
      page: req.query.page ? Number(req.query.page) : undefined,
      limit: req.query.limit ? Number(req.query.limit) : undefined,
    });
    res.json({ success: true, ...result });
  } catch (error) {
    sendErrorResponse(res, error);
  }
});

router.get('/stock-transfers/:id', requirePermission('stock:read'), async (req, res) => {
  try {
    const transfer = await StockTransferService.getTransferById(String(req.params.id));
    if (!transfer) {
      res.status(404).json({ success: false, message: 'Transfer stok tidak ditemukan' });
      return;
    }
    res.json({ success: true, data: transfer });
  } catch (error) {
    sendErrorResponse(res, error);
  }
});

router.post(
  '/stock-transfers',
  requirePermission('transfers:create'),
  requireFeature(FEATURE_FLAGS.GUDANG_WAREHOUSE_TRANSFER),
  async (req, res) => {
  try {
    const user = (req as any).user;
    const transfer = await StockTransferService.createTransfer(req.body, {
      id: user.id,
      name: user.full_name || user.username || null,
    });
    res.status(201).json({ success: true, data: transfer });
  } catch (error) {
    sendErrorResponse(res, error);
  }
});

// Stock Opname Sessions (Cycle Count, Blind Count, Batch Commit & Approval — Issue #16)
router.get(
  '/stock-opnames/config',
  requirePermission('stock:read'),
  StockOpnameController.getConfig
);
router.put(
  '/stock-opnames/config',
  requirePermission('stock:adjust'),
  StockOpnameController.updateConfig
);
router.get(
  '/stock-opnames/summary',
  requirePermission('stock:read'),
  StockOpnameController.summary
);
router.get(
  '/stock-opnames',
  requireAnyPermission('stock:read', 'reports:read'),
  StockOpnameController.list
);
router.get(
  '/stock-opnames/variance-items',
  requireAnyPermission('stock:read', 'reports:read'),
  StockOpnameController.listVarianceItems
);
router.get(
  '/stock-opnames/:id',
  requireAnyPermission('stock:read', 'reports:read'),
  StockOpnameController.getById
);
router.post(
  '/stock-opnames/quick',
  requirePermission('stock:adjust'),
  StockOpnameController.quick
);
router.post(
  '/stock-opnames',
  requirePermission('stock:adjust'),
  StockOpnameController.create
);
router.post(
  '/stock-opnames/:id/items',
  requirePermission('stock:adjust'),
  StockOpnameController.addItem
);
router.put(
  '/stock-opnames/:id/items/:variantId',
  requirePermission('stock:adjust'),
  StockOpnameController.recordItemCount
);
router.post(
  '/stock-opnames/:id/submit',
  requirePermission('stock:adjust'),
  StockOpnameController.submit
);
router.post(
  '/stock-opnames/:id/approve',
  requirePermission('stock:adjust'),
  StockOpnameController.approve
);
router.post(
  '/stock-opnames/:id/reject',
  requirePermission('stock:adjust'),
  StockOpnameController.reject
);
router.post(
  '/stock-opnames/:id/cancel',
  requirePermission('stock:adjust'),
  StockOpnameController.cancel
);

// Warehouse Locations & Variant Locations (Manajemen Lokasi Rak / Zona Gudang — Issue #18)
router.get(
  '/warehouse-locations/summary',
  requireAnyPermission('stock:read', 'master:read', 'products:read'),
  WarehouseLocationController.summary
);
router.get(
  '/warehouse-locations',
  requireAnyPermission('stock:read', 'master:read', 'products:read'),
  WarehouseLocationController.list
);
router.get(
  '/warehouse-locations/:id',
  requireAnyPermission('stock:read', 'master:read', 'products:read'),
  WarehouseLocationController.getById
);
router.post(
  '/warehouse-locations',
  requireAnyPermission('master:write', 'stock:adjust'),
  WarehouseLocationController.create
);
router.put(
  '/warehouse-locations/:id',
  requireAnyPermission('master:write', 'stock:adjust'),
  WarehouseLocationController.update
);
router.patch(
  '/warehouse-locations/:id/toggle-status',
  requireAnyPermission('master:write', 'stock:adjust'),
  WarehouseLocationController.toggleStatus
);
router.delete(
  '/warehouse-locations/:id',
  requirePermission('master:delete'),
  WarehouseLocationController.delete
);
router.post(
  '/warehouse-locations/:id/variants',
  requireAnyPermission('stock:adjust', 'products:update', 'master:write'),
  WarehouseLocationController.assignVariant
);
router.delete(
  '/warehouse-locations/:id/variants/:variantId',
  requireAnyPermission('stock:adjust', 'products:update', 'master:write'),
  WarehouseLocationController.unassignVariant
);
router.get(
  '/variants/:variantId/locations',
  requireAnyPermission('stock:read', 'master:read', 'products:read'),
  WarehouseLocationController.getVariantLocations
);
router.put(
  '/variants/:variantId/locations',
  requireAnyPermission('stock:adjust', 'products:update', 'master:write'),
  WarehouseLocationController.syncVariantLocations
);
router.post(
  '/variants/:variantId/locations/move',
  requireAnyPermission('stock:adjust', 'products:update', 'master:write'),
  WarehouseLocationController.moveVariantLocation
);

// Push Notifications & In-App Alert Inbox (Stok Kritis, Titipan Overdue, Approval Opname — Issue #19)
router.get('/notifications', NotificationController.list);
router.get('/notifications/unread-count', NotificationController.unreadCount);
router.patch('/notifications/:id/read', NotificationController.markAsRead);
router.post('/notifications/read-all', NotificationController.markAllAsRead);
router.get('/notifications/tokens', NotificationController.listTokens);
router.post('/notifications/tokens', NotificationController.registerToken);
router.delete('/notifications/tokens', NotificationController.revokeToken);
router.get('/notifications/preferences', NotificationController.getPreferences);
router.put('/notifications/preferences', NotificationController.updatePreferences);
if (!env.isProduction) {
  router.post('/notifications/test', NotificationController.sendTest);
}
router.post('/notifications/run-check', NotificationController.runCheck);

// Proof-of-Delivery Media Upload (Foto Bukti Muatan & Tanda Tangan Digital Opsional — Issue #17)
// Mendukung JSON { purpose, file_name, mime_type, data_base64 } (anti bug FormData %2540 di Android)
// maupun multipart/form-data field "file".
router.post(
  '/media/upload',
  requireAnyPermission('reservations:pickup', 'stock:adjust'),
  (req, res, next) => {
    if (req.is('multipart/form-data')) {
      podImageUpload.single('file')(req, res, next);
      return;
    }
    next();
  },
  MediaController.upload
);

// Stock Reservations (Titip Barang & Alert Pengambilan Pelanggan)
router.get(
  '/reservations',
  requireAnyPermission('reservations:read', 'reports:read'),
  ReservationController.list
);
router.get(
  '/reservations/alerts',
  requireAnyPermission('reservations:read', 'reports:read'),
  ReservationController.getAlertStats
);
router.get(
  '/reservations/by-code/:code',
  requirePermission('reservations:read'),
  ReservationController.getByCode
);
router.get('/reservations/:id', requirePermission('reservations:read'), ReservationController.getById);
router.post(
  '/reservations',
  requirePermission('reservations:create'),
  requireFeature(FEATURE_FLAGS.KASIR_TRANSACTION),
  ReservationController.create
);
router.post('/reservations/:id/pickup', requirePermission('reservations:pickup'), ReservationController.pickup);
router.patch('/reservations/:id/extend-deadline', requirePermission('reservations:pickup'), ReservationController.extendDeadline);
router.post('/reservations/:id/cancel', requirePermission('reservations:cancel'), ReservationController.cancel);
router.post('/reservations/:id/close-partial', requirePermission('reservations:cancel'), ReservationController.closePartial);

// Reservation Pickup Coupons (Kupon Pengambilan Titipan Gudang KPT-... — Issue #42)
router.post(
  '/reservations/:id/coupons',
  requirePermission('reservations:pickup'),
  ReservationCouponController.issue
);
router.get(
  '/reservation-coupons/config',
  requirePermission('reservations:read'),
  ReservationCouponController.getConfig
);
router.put(
  '/reservation-coupons/config',
  requirePermission('master:write'),
  ReservationCouponController.updateConfig
);
router.get(
  '/reservation-coupons/by-code/:code',
  requirePermission('reservations:read'),
  ReservationCouponController.getByCode
);
router.get(
  '/reservation-coupons',
  requireAnyPermission('reservations:read', 'reports:read'),
  ReservationCouponController.list
);
router.get(
  '/reservation-coupons/:id',
  requirePermission('reservations:read'),
  ReservationCouponController.getById
);
router.post(
  '/reservation-coupons/:id/cancel',
  requireAnyPermission('reservations:pickup', 'reservations:cancel'),
  ReservationCouponController.cancel
);
router.post(
  '/reservation-coupons/:id/redeem',
  requireAnyPermission('reservations:pickup', 'stock:adjust'),
  ReservationCouponController.redeem
);

// Service Orders (Nota Pesanan Pelayanan P-..., Soft-Hold & Konfirmasi Kasir — Issue #33)
router.get('/service-orders/config', requirePermission('orders:read'), ServiceOrderController.getConfig);
router.put('/service-orders/config', requirePermission('master:write'), ServiceOrderController.updateConfig);
router.get('/service-orders/by-code/:code', requirePermission('orders:read'), ServiceOrderController.getByCode);
router.get('/service-orders', requirePermission('orders:read'), ServiceOrderController.list);
router.get('/service-orders/:id', requirePermission('orders:read'), ServiceOrderController.getById);
router.post('/service-orders', requirePermission('orders:create'), ServiceOrderController.create);
router.put(
  '/service-orders/:id',
  requireAnyPermission('orders:create', 'orders:confirm'),
  ServiceOrderController.update
);
router.post(
  '/service-orders/:id/confirm',
  requirePermission('orders:confirm'),
  requireFeature(FEATURE_FLAGS.KASIR_TRANSACTION),
  ServiceOrderController.confirm
);
router.post('/service-orders/:id/cancel', requirePermission('orders:cancel'), ServiceOrderController.cancel);

// Warehouse Pickup Tickets (Tiket Ambil Gudang PKP-... hasil konfirmasi kasir)
router.get(
  '/pickup-tickets',
  requireAnyPermission('orders:read', 'reports:read'),
  ServiceOrderController.listPickupTickets
);
router.get('/pickup-tickets/by-code/:code', requirePermission('orders:read'), ServiceOrderController.getPickupTicketByCode);
router.post(
  '/pickup-tickets/:id/handover',
  requireAnyPermission('reservations:pickup', 'stock:adjust', 'orders:confirm'),
  ServiceOrderController.handoverPickupTicket
);
router.post(
  '/pickup-tickets/:id/complete',
  requireAnyPermission('reservations:pickup', 'stock:adjust', 'orders:confirm'),
  ServiceOrderController.completePickupTicket
);

// Bulk Import Data (.xlsx / .csv)
router.get(
  '/import/batches',
  requirePermission('data:import'),
  ImportController.listBatches
);
router.post(
  '/import/batches/:id/rollback',
  requirePermission('data:import'),
  ImportController.rollbackBatch
);
router.get(
  '/import/templates/:entity',
  requirePermission('data:import'),
  ImportController.downloadTemplate
);
router.post(
  '/import/:entity/preview',
  requirePermission('data:import'),
  importFileUpload.single('file'),
  ImportController.preview
);
router.post(
  '/import/:entity/commit',
  requirePermission('data:import'),
  importFileUpload.single('file'),
  ImportController.commit
);

// ==========================================
// DATA EXPORT & DATABASE BACKUP / RESTORE
// ==========================================
router.get(
  '/export/stats',
  requirePermission('data:export'),
  ExportController.getStats
);
router.get(
  '/export/database/sql',
  requirePermission('data:export'),
  ExportController.exportDatabaseSql
);
router.get(
  '/export/full-workbook',
  requirePermission('data:export'),
  ExportController.exportFullWorkbook
);
router.post(
  '/export/database/restore',
  requirePermission('data:export'),
  sqlFileUpload.single('file'),
  ExportController.restoreDatabase
);
router.get(
  '/export/:entity',
  requirePermission('data:export'),
  ExportController.exportEntity
);

// ==========================================
// SYSTEM LOGS & AUDIT MANAGEMENT
// ==========================================
router.get(
  '/system/logs',
  requireAnyPermission('logs:read', 'users:manage', 'roles:manage'),
  LogController.listLogs
);
router.get(
  '/system/logs/stats',
  requireAnyPermission('logs:read', 'users:manage', 'roles:manage'),
  LogController.getStats
);
router.get(
  '/system/logs/files',
  requireAnyPermission('logs:read', 'users:manage', 'roles:manage'),
  LogController.listFiles
);
router.get(
  '/system/logs/files/:filename/download',
  requireAnyPermission('logs:manage', 'users:manage', 'roles:manage'),
  LogController.downloadFile
);
router.delete(
  '/system/logs/buffer',
  requireAnyPermission('logs:manage', 'users:manage', 'roles:manage'),
  LogController.clearBuffer
);
router.post(
  '/system/logs/rotate',
  requireAnyPermission('logs:manage', 'users:manage', 'roles:manage'),
  LogController.rotateFiles
);

// Cart Soft Holds & Automatic Warehouse Allocation (Issue #74)
router.post('/cart-holds/reserve', CartSoftHoldController.reserve);
router.put('/cart-holds/qty', CartSoftHoldController.updateQty);
router.post('/cart-holds/release', CartSoftHoldController.release);
router.post('/cart-holds/clear', CartSoftHoldController.clear);
router.get('/cart-holds/:cartSessionId', CartSoftHoldController.listBySession);

export default router;
