import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { NotificationService } from './notificationService.js';

class NotificationSchedulerImpl {
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;

  start(): void {
    if (!env.pushNotifications.schedulerEnabled) {
      logger.info('PUSH', 'Scheduler Push Notification dinonaktifkan melalui PUSH_SCHEDULER_ENABLED=false.');
      return;
    }
    if (this.timer) return;

    const intervalMs = env.pushNotifications.intervalMinutes * 60 * 1000;
    logger.info(
      'PUSH',
      `Scheduler Push Notification aktif (interval ${env.pushNotifications.intervalMinutes} menit, cooldown ${env.pushNotifications.cooldownHours} jam).`
    );

    this.timer = setInterval(() => {
      void this.tick();
    }, intervalMs);
    this.timer.unref();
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
      const stats = await NotificationService.runAlertScanAndDispatch();
      if (stats.logs_created > 0 || stats.push_messages_sent > 0) {
        logger.info('PUSH', 'Siklus alert notifikasi selesai', stats);
      }
    } catch (err: any) {
      logger.warn('PUSH', `Siklus scheduler notifikasi gagal: ${err?.message || err}`);
    } finally {
      this.isRunning = false;
    }
  }
}

export const NotificationScheduler = new NotificationSchedulerImpl();
