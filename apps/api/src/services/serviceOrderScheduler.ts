import { logger } from '../utils/logger.js';
import { ImportRollbackService } from './importRollbackService.js';
import { ReservationCouponService } from './reservationCouponService.js';
import { ServiceOrderService } from './serviceOrderService.js';
import { WarehouseAllocationService } from './warehouseAllocationService.js';

const SWEEP_INTERVAL_MS = 60 * 1000;

class ServiceOrderSchedulerImpl {
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;

  start(): void {
    if (process.env.SERVICE_ORDER_SCHEDULER_ENABLED === 'false') {
      logger.info(
        'SERVICE_ORDER',
        'Scheduler auto-expire nota pelayanan dinonaktifkan melalui SERVICE_ORDER_SCHEDULER_ENABLED=false.'
      );
      return;
    }
    if (this.timer) return;

    this.timer = setInterval(() => {
      void this.tick();
    }, SWEEP_INTERVAL_MS);
    this.timer.unref();
    logger.info('SERVICE_ORDER', 'Scheduler auto-expire nota pelayanan aktif (interval 1 menit).');
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(): Promise<void> {
    if (this.isRunning) return;
    this.isRunning = true;
    try {
      const result = await ServiceOrderService.releaseExpiredServiceOrders();
      if (result.expired_count > 0) {
        logger.info('SERVICE_ORDER', 'Melepaskan soft-hold nota pelayanan kadaluarsa', result);
      }
    } catch (err: any) {
      logger.warn('SERVICE_ORDER', `Scheduler auto-expire nota pelayanan gagal: ${err?.message || err}`);
    }
    try {
      const eodResult = await ServiceOrderService.convertOverduePickupTicketsEod();
      if (eodResult.converted_count > 0) {
        logger.info('SERVICE_ORDER', 'Auto-convert EOD tiket PKP ke Reservasi TTP', eodResult);
      }
    } catch (err: any) {
      logger.warn('SERVICE_ORDER', `Scheduler auto-convert EOD tiket PKP gagal: ${err?.message || err}`);
    }
    try {
      const couponResult = await ReservationCouponService.releaseExpiredCoupons();
      if (couponResult.expired_count > 0) {
        logger.info('RESERVATION_COUPON', 'Melepaskan kunci saldo kupon KPT kadaluarsa', couponResult);
      }
    } catch (err: any) {
      logger.warn('RESERVATION_COUPON', `Scheduler auto-expire kupon KPT gagal: ${err?.message || err}`);
    }
    try {
      const purgeResult = await ImportRollbackService.purgeExpiredSnapshots();
      if (purgeResult.purged_batches > 0) {
        logger.info('IMPORT_ROLLBACK', 'Membersihkan snapshot import kadaluarsa (>30 menit)', purgeResult);
      }
    } catch (err: any) {
      logger.warn('IMPORT_ROLLBACK', `Scheduler purge snapshot import gagal: ${err?.message || err}`);
    }
    try {
      const cartHoldResult = await WarehouseAllocationService.releaseExpiredCartSoftHolds();
      if (cartHoldResult.expired_count > 0) {
        logger.info('CART_SOFT_HOLD', 'Melepaskan soft-hold keranjang kadaluarsa', cartHoldResult);
      }
    } catch (err: any) {
      logger.warn('CART_SOFT_HOLD', `Scheduler auto-expire soft-hold keranjang gagal: ${err?.message || err}`);
    } finally {
      this.isRunning = false;
    }
  }
}

export const ServiceOrderScheduler = new ServiceOrderSchedulerImpl();
