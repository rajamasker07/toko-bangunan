import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  clearSavedPrinterDevice,
  loadPrinterPreferences,
  savePrinterPreferences,
  type ThermalPrinterPreferences,
} from '../storage/printerPreferences';
import type {
  CashierReservation,
  ReservationPickupCoupon,
  ServiceOrder,
  ServiceOrderItem,
  WarehousePickupTicket,
} from '../types';
import {
  buildKptCouponSlip,
  buildMainStoreSlip,
  buildPkpWarehouseSlip,
  buildPrimaryOrderSlips,
  buildTestPrintSlip,
  buildTtpReservationSlip,
} from '../utils/escposReceipt';
import {
  buildKptSlipHtmlSection,
  buildMainStoreSlipHtmlSection,
  buildPkpSlipHtmlSection,
  buildPrimaryOrderFallbackHtml,
  buildSingleSlipFallbackHtml,
  buildTestPrintFallbackHtml,
  buildTtpSlipHtmlSection,
} from '../utils/htmlReceiptFallback';
import {
  disconnectActivePrinter,
  executeThermalPrintWithFallback,
  getBluetoothHardwareStatus,
  type PrintExecutionResult,
} from '../services/thermalPrinterService';

interface PrinterContextValue {
  preferences: ThermalPrinterPreferences;
  hardwareStatus: {
    supported: boolean;
    enabled: boolean;
    connected: boolean;
    connectedAddress: string | null;
  };
  isPrinting: boolean;
  lastPrintResult: PrintExecutionResult | null;
  settingsModalOpen: boolean;
  setSettingsModalOpen: (open: boolean) => void;
  refreshHardwareStatus: () => void;
  updatePreferences: (patch: Partial<ThermalPrinterPreferences>) => ThermalPrinterPreferences;
  forgetPrinter: () => Promise<void>;
  printPrimaryOrder: (params: {
    order: ServiceOrder | null;
    reservations?: readonly CashierReservation[];
    coupons?: readonly ReservationPickupCoupon[];
    forceFallback?: boolean;
  }) => Promise<PrintExecutionResult>;
  printSinglePkpTicket: (
    ticket: WarehousePickupTicket,
    order: ServiceOrder | null,
    forceFallback?: boolean
  ) => Promise<PrintExecutionResult>;
  printMainStoreSlip: (
    order: ServiceOrder,
    items: readonly ServiceOrderItem[],
    forceFallback?: boolean
  ) => Promise<PrintExecutionResult>;
  printSingleTtpReservation: (
    reservation: CashierReservation,
    forceFallback?: boolean
  ) => Promise<PrintExecutionResult>;
  printSingleKptCoupon: (
    coupon: ReservationPickupCoupon,
    forceFallback?: boolean
  ) => Promise<PrintExecutionResult>;
  printTestThermal: (forceFallback?: boolean) => Promise<PrintExecutionResult>;
}

const PrinterContext = createContext<PrinterContextValue | undefined>(undefined);

export const PrinterProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [preferences, setPreferences] = useState<ThermalPrinterPreferences>(() =>
    loadPrinterPreferences()
  );
  const [hardwareStatus, setHardwareStatus] = useState(() => getBluetoothHardwareStatus());
  const [isPrinting, setIsPrinting] = useState(false);
  const [lastPrintResult, setLastPrintResult] = useState<PrintExecutionResult | null>(null);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);

  const refreshHardwareStatus = useCallback(() => {
    setHardwareStatus(getBluetoothHardwareStatus());
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      setHardwareStatus(getBluetoothHardwareStatus());
    }, 5000);
    return () => clearInterval(timer);
  }, []);

  const updatePreferences = useCallback((patch: Partial<ThermalPrinterPreferences>) => {
    const next = savePrinterPreferences(patch);
    setPreferences(next);
    setHardwareStatus(getBluetoothHardwareStatus());
    return next;
  }, []);

  const forgetPrinter = useCallback(async () => {
    await disconnectActivePrinter().catch(() => undefined);
    const next = clearSavedPrinterDevice();
    setPreferences(next);
    setHardwareStatus(getBluetoothHardwareStatus());
  }, []);

  const runPrint = useCallback(
    async (
      runner: () => Promise<PrintExecutionResult>
    ): Promise<PrintExecutionResult> => {
      setIsPrinting(true);
      try {
        const res = await runner();
        setLastPrintResult(res);
        setHardwareStatus(getBluetoothHardwareStatus());
        return res;
      } finally {
        setIsPrinting(false);
      }
    },
    []
  );

  const printPrimaryOrder = useCallback(
    async (params: {
      order: ServiceOrder | null;
      reservations?: readonly CashierReservation[];
      coupons?: readonly ReservationPickupCoupon[];
      forceFallback?: boolean;
    }) => {
      const currentPrefs = loadPrinterPreferences();
      const slips = buildPrimaryOrderSlips({
        order: params.order,
        reservations: params.reservations,
        coupons: params.coupons,
        options: { paperWidth: currentPrefs.paperWidth, qrMode: currentPrefs.qrMode },
      });
      const fallbackHtml = buildPrimaryOrderFallbackHtml({
        order: params.order,
        reservations: params.reservations,
        coupons: params.coupons,
        paperWidth: currentPrefs.paperWidth,
      });
      return runPrint(() =>
        executeThermalPrintWithFallback({
          slips,
          fallbackHtml,
          forceFallback: params.forceFallback,
          preferencesOverride: currentPrefs,
        })
      );
    },
    [runPrint]
  );

  const printSinglePkpTicket = useCallback(
    async (
      ticket: WarehousePickupTicket,
      order: ServiceOrder | null,
      forceFallback = false
    ) => {
      const currentPrefs = loadPrinterPreferences();
      const slip = buildPkpWarehouseSlip(ticket, order, {
        paperWidth: currentPrefs.paperWidth,
        qrMode: currentPrefs.qrMode,
      });
      const fallbackHtml = buildSingleSlipFallbackHtml(
        buildPkpSlipHtmlSection(ticket, order),
        currentPrefs.paperWidth
      );
      return runPrint(() =>
        executeThermalPrintWithFallback({
          slips: [slip],
          fallbackHtml,
          forceFallback,
          preferencesOverride: currentPrefs,
        })
      );
    },
    [runPrint]
  );

  const printMainStoreSlip = useCallback(
    async (
      order: ServiceOrder,
      items: readonly ServiceOrderItem[],
      forceFallback = false
    ) => {
      const currentPrefs = loadPrinterPreferences();
      const slip = buildMainStoreSlip(order, items, {
        paperWidth: currentPrefs.paperWidth,
        qrMode: currentPrefs.qrMode,
      });
      const fallbackHtml = buildSingleSlipFallbackHtml(
        buildMainStoreSlipHtmlSection(order, items),
        currentPrefs.paperWidth
      );
      return runPrint(() =>
        executeThermalPrintWithFallback({
          slips: [slip],
          fallbackHtml,
          forceFallback,
          preferencesOverride: currentPrefs,
        })
      );
    },
    [runPrint]
  );

  const printSingleTtpReservation = useCallback(
    async (reservation: CashierReservation, forceFallback = false) => {
      const currentPrefs = loadPrinterPreferences();
      const slip = buildTtpReservationSlip(reservation, {
        paperWidth: currentPrefs.paperWidth,
        qrMode: currentPrefs.qrMode,
      });
      const fallbackHtml = buildSingleSlipFallbackHtml(
        buildTtpSlipHtmlSection(reservation),
        currentPrefs.paperWidth
      );
      return runPrint(() =>
        executeThermalPrintWithFallback({
          slips: [slip],
          fallbackHtml,
          forceFallback,
          preferencesOverride: currentPrefs,
        })
      );
    },
    [runPrint]
  );

  const printSingleKptCoupon = useCallback(
    async (coupon: ReservationPickupCoupon, forceFallback = false) => {
      const currentPrefs = loadPrinterPreferences();
      const slip = buildKptCouponSlip(coupon, {
        paperWidth: currentPrefs.paperWidth,
        qrMode: currentPrefs.qrMode,
      });
      const fallbackHtml = buildSingleSlipFallbackHtml(
        buildKptSlipHtmlSection(coupon),
        currentPrefs.paperWidth
      );
      return runPrint(() =>
        executeThermalPrintWithFallback({
          slips: [slip],
          fallbackHtml,
          forceFallback,
          preferencesOverride: currentPrefs,
        })
      );
    },
    [runPrint]
  );

  const printTestThermal = useCallback(
    async (forceFallback = false) => {
      const currentPrefs = loadPrinterPreferences();
      const slip = buildTestPrintSlip({
        paperWidth: currentPrefs.paperWidth,
        qrMode: currentPrefs.qrMode,
      });
      const fallbackHtml = buildTestPrintFallbackHtml(currentPrefs.paperWidth);
      return runPrint(() =>
        executeThermalPrintWithFallback({
          slips: [slip],
          fallbackHtml,
          forceFallback,
          preferencesOverride: currentPrefs,
        })
      );
    },
    [runPrint]
  );

  return (
    <PrinterContext.Provider
      value={{
        preferences,
        hardwareStatus,
        isPrinting,
        lastPrintResult,
        settingsModalOpen,
        setSettingsModalOpen,
        refreshHardwareStatus,
        updatePreferences,
        forgetPrinter,
        printPrimaryOrder,
        printSinglePkpTicket,
        printMainStoreSlip,
        printSingleTtpReservation,
        printSingleKptCoupon,
        printTestThermal,
      }}
    >
      {children}
    </PrinterContext.Provider>
  );
};

export function usePrinter(): PrinterContextValue {
  const ctx = useContext(PrinterContext);
  if (!ctx) {
    throw new Error('usePrinter harus digunakan di dalam PrinterProvider');
  }
  return ctx;
}
