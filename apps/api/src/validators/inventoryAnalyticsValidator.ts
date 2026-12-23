import { z } from 'zod';

const isoDateOnlyRegex = /^\d{4}-\d{2}-\d{2}$/;

const optionalTrimmedString = z
  .string()
  .trim()
  .optional()
  .transform((val) => (val && val.length > 0 ? val : undefined));

export const stockAlertSeverityValues = [
  'ALL',
  'OUT_OF_STOCK',
  'RESERVED_DEPLETED',
  'LOW_STOCK',
] as const;

export type StockAlertSeverityFilter = (typeof stockAlertSeverityValues)[number];

export const movementClassValues = [
  'ALL',
  'FAST_MOVING',
  'MEDIUM_MOVING',
  'SLOW_MOVING',
  'DEAD_STOCK',
  'NO_STOCK_NO_HISTORY',
] as const;

export type MovementClassFilter = (typeof movementClassValues)[number];

export const velocitySortByValues = [
  'avg_daily_outflow',
  'adjusted_daily_outflow',
  'days_of_supply',
  'net_demand_qty',
  'days_since_last_outbound',
  'tied_up_capital_value',
  'suggested_reorder_qty',
  'current_stock',
  'product_name',
] as const;

export type VelocitySortBy = (typeof velocitySortByValues)[number];

export const stockAlertsQuerySchema = z.object({
  severity: z.enum(stockAlertSeverityValues).optional().default('ALL'),
  siteId: optionalTrimmedString,
  supplierId: optionalTrimmedString,
  categoryId: optionalTrimmedString,
  brand: optionalTrimmedString,
  search: optionalTrimmedString,
  targetCoverDays: z.coerce.number().int().min(1).max(180).optional().default(14),
  limit: z.coerce.number().int().min(1).max(1000).optional().default(500),
  offset: z.coerce.number().int().min(0).optional().default(0),
});

export type StockAlertsQueryInput = z.infer<typeof stockAlertsQuerySchema>;

export const velocityQuerySchema = z
  .object({
    days: z.coerce.number().int().min(1).max(365).optional().default(30),
    dateFrom: z
      .string()
      .trim()
      .regex(isoDateOnlyRegex, 'Format dateFrom harus YYYY-MM-DD')
      .optional(),
    dateTo: z
      .string()
      .trim()
      .regex(isoDateOnlyRegex, 'Format dateTo harus YYYY-MM-DD')
      .optional(),
    targetCoverDays: z.coerce.number().int().min(1).max(180).optional().default(14),
    movementClass: z.enum(movementClassValues).optional().default('ALL'),
    siteId: optionalTrimmedString,
    supplierId: optionalTrimmedString,
    categoryId: optionalTrimmedString,
    brand: optionalTrimmedString,
    search: optionalTrimmedString,
    sortBy: z.enum(velocitySortByValues).optional().default('adjusted_daily_outflow'),
    sortDir: z.enum(['asc', 'desc']).optional().default('desc'),
    limit: z.coerce.number().int().min(1).max(1000).optional().default(500),
    offset: z.coerce.number().int().min(0).optional().default(0),
  })
  .refine(
    (val) => {
      if (val.dateFrom && val.dateTo) {
        return val.dateFrom <= val.dateTo;
      }
      return true;
    },
    { message: 'dateFrom tidak boleh lebih besar dari dateTo', path: ['dateFrom'] }
  );

export type VelocityQueryInput = z.infer<typeof velocityQuerySchema>;

export const variantVelocityQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).optional().default(30),
  targetCoverDays: z.coerce.number().int().min(1).max(180).optional().default(14),
});

export type VariantVelocityQueryInput = z.infer<typeof variantVelocityQuerySchema>;

export const storeReplenishmentSeverityValues = [
  'ALL',
  'STORE_OUT_OF_STOCK',
  'STORE_LOW_STOCK',
] as const;

export const storeReplenishmentQuerySchema = z.object({
  severity: z.enum(storeReplenishmentSeverityValues).optional().default('ALL'),
  warehouseSiteId: optionalTrimmedString,
  categoryId: optionalTrimmedString,
  brand: optionalTrimmedString,
  search: optionalTrimmedString,
  targetCoverDays: z.coerce.number().int().min(1).max(180).optional().default(14),
  limit: z.coerce.number().int().min(1).max(1000).optional().default(500),
  offset: z.coerce.number().int().min(0).optional().default(0),
});

export type StoreReplenishmentQueryInput = z.infer<typeof storeReplenishmentQuerySchema>;
