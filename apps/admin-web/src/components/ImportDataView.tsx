import React, { useState } from 'react';
import { FileSpreadsheet, ArrowLeft, History, Upload } from 'lucide-react';
import { ImportEntityType, ImportCommitResult } from '../types';
import { ImportWizard } from './ImportWizard';
import { ImportHistoryPanel } from './ImportHistoryPanel';

interface ImportDataViewProps {
  initialEntity?: ImportEntityType;
  returnTabLabel?: string;
  onBack?: () => void;
  onImportSuccess?: (entity: ImportEntityType, result: ImportCommitResult) => void;
  onNavigateToEntity?: (entity: ImportEntityType) => void;
  showToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

export const ImportDataView: React.FC<ImportDataViewProps> = ({
  initialEntity,
  returnTabLabel,
  onBack,
  onImportSuccess,
  onNavigateToEntity,
  showToast,
}) => {
  const [activeModeTab, setActiveModeTab] = useState<'import' | 'history'>('import');
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0);

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-extrabold text-slate-900 dark:text-white tracking-tight flex items-center gap-2">
            <FileSpreadsheet className="w-5 h-5 text-amber-500" />
            <span>Import Data Massal (Excel & CSV)</span>
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Impor produk beserta varian & multi-satuan, supplier & tim sales, kategori bertingkat, dan merek dengan simulasi validasi sebelum disimpan
          </p>
        </div>

        <div className="flex items-center gap-2.5 self-start sm:self-auto flex-wrap">
          <div className="inline-flex p-1 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
            <button
              type="button"
              onClick={() => setActiveModeTab('import')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                activeModeTab === 'import'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
              }`}
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Import Baru</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveModeTab('history');
                setHistoryRefreshKey((k) => k + 1);
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                activeModeTab === 'history'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              <span>Riwayat Import</span>
            </button>
          </div>

          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700/60 shadow-sm"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>{returnTabLabel ? `Kembali ke ${returnTabLabel}` : 'Kembali'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Reusable 4-Step Import Wizard or History Panel */}
      {activeModeTab === 'import' ? (
        <ImportWizard
          initialEntity={initialEntity}
          onImportSuccess={(entity, result) => {
            setHistoryRefreshKey((k) => k + 1);
            onImportSuccess?.(entity, result);
          }}
          onNavigateToEntity={onNavigateToEntity}
          onBack={onBack}
          backLabel={returnTabLabel ? `Kembali ke ${returnTabLabel}` : undefined}
          showToast={showToast}
        />
      ) : (
        <ImportHistoryPanel
          refreshKey={historyRefreshKey}
          onRollbackSuccess={(entity) => {
            onImportSuccess?.(entity, {
              entity,
              mode: 'skip',
              committed: true,
              summary: {
                total_rows: 0,
                processed_rows: 0,
                created_count: 0,
                updated_count: 0,
                skipped_count: 0,
                failed_count: 0,
              },
              errors: [],
            });
          }}
          showToast={showToast}
        />
      )}
    </div>
  );
};
