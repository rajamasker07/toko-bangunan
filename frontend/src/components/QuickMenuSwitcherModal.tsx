import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CornerDownLeft, Search, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  buildAuthorizedNavTree,
  flattenAuthorizedNavLeaves,
  type NavBadgeCounts,
  type ResolvedNavLeaf,
} from '../config/navigation';
import type { AppTab } from '../utils/rbac';

interface QuickMenuSwitcherModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
  counts?: NavBadgeCounts;
}

export const QuickMenuSwitcherModal: React.FC<QuickMenuSwitcherModalProps> = ({
  isOpen,
  onClose,
  activeTab,
  onSelectTab,
  counts,
}) => {
  const { can, canAccess } = useAuth();
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const allLeaves = useMemo(() => {
    const tree = buildAuthorizedNavTree({ canAccess, can, counts });
    return flattenAuthorizedNavLeaves(tree);
  }, [canAccess, can, counts]);

  const filteredLeaves = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allLeaves;
    return allLeaves.filter((item) => {
      if (item.label.toLowerCase().includes(q)) return true;
      if (item.groupLabel && item.groupLabel.toLowerCase().includes(q)) return true;
      return item.keywords.some((kw) => kw.toLowerCase().includes(q));
    });
  }, [allLeaves, query]);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setSelectedIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [isOpen]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  if (!isOpen) return null;

  const handleChoose = (item: ResolvedNavLeaf) => {
    onSelectTab(item.id);
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) =>
        filteredLeaves.length > 0 ? (prev + 1) % filteredLeaves.length : 0
      );
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) =>
        filteredLeaves.length > 0
          ? (prev - 1 + filteredLeaves.length) % filteredLeaves.length
          : 0
      );
    } else if (e.key === 'Enter' && filteredLeaves[selectedIndex]) {
      e.preventDefault();
      handleChoose(filteredLeaves[selectedIndex]);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-start justify-center pt-[12vh] p-4"
      onClick={onClose}
      onKeyDown={handleKeyDown}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Pencarian Menu Cepat"
        className="w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden animate-in fade-in duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search Input */}
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-slate-200 dark:border-slate-800">
          <Search className="w-5 h-5 text-amber-500 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Ketik nama menu... (mis. opname, stok kritis, supplier, backup)"
            className="flex-1 bg-transparent text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="p-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              aria-label="Bersihkan pencarian"
            >
              <X className="w-4 h-4" />
            </button>
          )}
          <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono font-semibold text-slate-400 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded">
            ESC
          </kbd>
        </div>

        {/* Results */}
        <div className="max-h-80 overflow-y-auto p-2 space-y-0.5">
          {filteredLeaves.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
              Tidak ditemukan menu untuk &ldquo;<strong>{query}</strong>&rdquo;.
            </div>
          ) : (
            filteredLeaves.map((item, idx) => {
              const Icon = item.icon;
              const isHighlighted = idx === selectedIndex;
              const isCurrent = item.id === activeTab;

              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={() => handleChoose(item)}
                  className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-left transition-colors ${
                    isHighlighted
                      ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200'
                      : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`p-2 rounded-lg shrink-0 ${
                        isCurrent
                          ? 'bg-amber-600 text-white dark:bg-amber-500 dark:text-slate-950'
                          : isHighlighted
                            ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/60 dark:text-amber-300'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold truncate">{item.label}</span>
                        {isCurrent && (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300">
                            Aktif
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400 dark:text-slate-500 truncate">
                        {item.groupLabel ? `${item.groupLabel} › ${item.label}` : 'Halaman Utama'}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 ml-2">
                    {item.badgeText && (
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded-full font-bold tabular-nums ${
                          item.badgeClass || ''
                        }`}
                      >
                        {item.badgeText}
                      </span>
                    )}
                    {isHighlighted && (
                      <CornerDownLeft className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Footer Hint */}
        <div className="px-4 py-2.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 flex items-center justify-between text-[11px] text-slate-400">
          <div className="flex items-center gap-3">
            <span>&uarr;&darr; Pilih</span>
            <span>Enter Buka</span>
          </div>
          <span>Pintasan: Ctrl+K</span>
        </div>
      </div>
    </div>
  );
};
