import React, { useState } from 'react';
import { ArrowLeftRight, ClipboardList, Clock, FileBarChart2 } from 'lucide-react';
import type { Supplier } from '../types';
import { InboundOutboundReportTab } from './reports/InboundOutboundReportTab';
import { StockCardReportTab } from './reports/StockCardReportTab';
import { OpnameVarianceReportTab } from './reports/OpnameVarianceReportTab';
import { AgingMonitoringReportTab } from './reports/AgingMonitoringReportTab';

interface ReportsViewProps {
  suppliers: Supplier[];
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

type ReportSubTab = 'inbound-outbound' | 'stock-card' | 'opname-diff' | 'aging';

const SUB_TABS: { id: ReportSubTab; label: string; issue: string; icon: React.FC<{ className?: string }>; ready: boolean }[] = [
  { id: 'inbound-outbound', label: 'Rekap Masuk & Keluar', issue: '#59', icon: ArrowLeftRight, ready: true },
  { id: 'stock-card', label: 'Kartu Stok', issue: '#60', icon: FileBarChart2, ready: true },
  { id: 'opname-diff', label: 'Selisih Opname', issue: '#61', icon: ClipboardList, ready: true },
  { id: 'aging', label: 'Aging Titipan / PKP / KPT', issue: '#62', icon: Clock, ready: true },
];

export const ReportsView: React.FC<ReportsViewProps> = ({ suppliers, showToast }) => {
  const [activeSubTab, setActiveSubTab] = useState<ReportSubTab>('inbound-outbound');

  return (
    <div className="space-y-4">
      <div className="print:hidden">
        <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
          Laporan Operasional Gudang
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Ringkasan pergerakan stok, export Excel (.xlsx), dan cetak PDF.
        </p>
      </div>

      {/* Sub-report tabs */}
      <div className="print:hidden flex flex-wrap gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
        {SUB_TABS.map((tab) => {
          const Icon = tab.icon;
          const active = activeSubTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveSubTab(tab.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                active
                  ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
              {!tab.ready && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300">
                  {tab.issue}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {activeSubTab === 'inbound-outbound' ? (
        <InboundOutboundReportTab suppliers={suppliers} showToast={showToast} />
      ) : activeSubTab === 'stock-card' ? (
        <StockCardReportTab showToast={showToast} />
      ) : activeSubTab === 'opname-diff' ? (
        <OpnameVarianceReportTab showToast={showToast} />
      ) : (
        <AgingMonitoringReportTab showToast={showToast} />
      )}
    </div>
  );
};
