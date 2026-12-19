import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  PanelLeftClose,
  PanelLeftOpen,
  Sparkles,
  Tag,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { APP_BRAND } from '../config/branding';
import {
  buildAuthorizedNavTree,
  findNavGroupIdForTab,
  formatNavBadgeCount,
  getDefaultExpandedGroups,
  type ResolvedNavGroup,
} from '../config/navigation';
import { AppTab } from '../utils/rbac';
import { CLIENT_VERSION_INFO } from '../utils/version';

export type ActiveTab = AppTab;

const EXPANDED_GROUPS_STORAGE_KEY = 'sahabat_admin_sidebar_expanded_groups';

function loadExpandedGroups(): Record<string, boolean> {
  const defaults = getDefaultExpandedGroups();
  try {
    const raw = localStorage.getItem(EXPANDED_GROUPS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return { ...defaults, ...parsed };
    }
  } catch {
    // ignore corrupted storage
  }
  return defaults;
}

interface SidebarProps {
  activeTab: ActiveTab;
  setActiveTab: (tab: ActiveTab) => void;
  lowStockCount?: number;
  alertCount?: number;
  criticalMarginCount?: number;
  activeReceiptCount?: number;
  pendingOpnameApprovalCount?: number;
  inTransitTransferCount?: number;
  pendingPickupTicketCount?: number;
  pendingReservationCouponCount?: number;
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
}

interface FlyoutState {
  group: ResolvedNavGroup;
  top: number;
  left: number;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  setActiveTab,
  lowStockCount = 0,
  alertCount = 0,
  criticalMarginCount = 0,
  activeReceiptCount = 0,
  pendingOpnameApprovalCount = 0,
  inTransitTransferCount = 0,
  pendingPickupTicketCount = 0,
  pendingReservationCouponCount = 0,
  isCollapsed = false,
  onToggleCollapse,
}) => {
  const { can, canAccess } = useAuth();

  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(loadExpandedGroups);
  const [flyout, setFlyout] = useState<FlyoutState | null>(null);
  const closeFlyoutTimerRef = useRef<number | null>(null);
  const flyoutRef = useRef<HTMLDivElement | null>(null);

  const navNodes = useMemo(
    () =>
      buildAuthorizedNavTree({
        canAccess,
        can,
        counts: {
          lowStockCount,
          alertCount,
          criticalMarginCount,
          activeReceiptCount,
          pendingOpnameApprovalCount,
          inTransitTransferCount,
          pendingPickupTicketCount,
          pendingReservationCouponCount,
        },
      }),
    [
      canAccess,
      can,
      lowStockCount,
      alertCount,
      criticalMarginCount,
      activeReceiptCount,
      pendingOpnameApprovalCount,
      inTransitTransferCount,
      pendingPickupTicketCount,
      pendingReservationCouponCount,
    ]
  );

  // Auto-expand grup induk yang menaungi activeTab
  useEffect(() => {
    const ownerGroupId = findNavGroupIdForTab(activeTab);
    if (!ownerGroupId) return;
    setExpandedGroups((prev) => {
      if (prev[ownerGroupId]) return prev;
      const next = { ...prev, [ownerGroupId]: true };
      try {
        localStorage.setItem(EXPANDED_GROUPS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, [activeTab]);

  // Tutup flyout saat keluar dari mode ciut atau saat tekan Escape
  useEffect(() => {
    if (!isCollapsed) {
      setFlyout(null);
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFlyout(null);
    };
    const handlePointerDown = (e: MouseEvent) => {
      if (flyoutRef.current && !flyoutRef.current.contains(e.target as Node)) {
        setFlyout(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [isCollapsed]);

  // Sinkronkan data flyout jika badge berubah saat flyout terbuka
  useEffect(() => {
    if (!flyout) return;
    const latestGroup = navNodes.find(
      (n): n is ResolvedNavGroup => n.type === 'group' && n.id === flyout.group.id
    );
    if (!latestGroup) {
      setFlyout(null);
    } else if (latestGroup !== flyout.group) {
      setFlyout((prev) => (prev ? { ...prev, group: latestGroup } : null));
    }
  }, [navNodes, flyout]);

  const toggleGroup = useCallback((groupId: string) => {
    setExpandedGroups((prev) => {
      const next = { ...prev, [groupId]: !prev[groupId] };
      try {
        localStorage.setItem(EXPANDED_GROUPS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const cancelFlyoutClose = useCallback(() => {
    if (closeFlyoutTimerRef.current !== null) {
      window.clearTimeout(closeFlyoutTimerRef.current);
      closeFlyoutTimerRef.current = null;
    }
  }, []);

  const scheduleFlyoutClose = useCallback(() => {
    cancelFlyoutClose();
    closeFlyoutTimerRef.current = window.setTimeout(() => {
      setFlyout(null);
      closeFlyoutTimerRef.current = null;
    }, 150);
  }, [cancelFlyoutClose]);

  const openFlyoutForElement = useCallback(
    (group: ResolvedNavGroup, el: HTMLElement) => {
      cancelFlyoutClose();
      const rect = el.getBoundingClientRect();
      const estimatedHeight = 44 + group.children.length * 40 + 16;
      const maxTop = Math.max(12, window.innerHeight - estimatedHeight - 12);
      setFlyout({
        group,
        top: Math.min(rect.top, maxTop),
        left: rect.right + 10,
      });
    },
    [cancelFlyoutClose]
  );

  const handleSelectTab = useCallback(
    (tab: ActiveTab) => {
      setFlyout(null);
      setActiveTab(tab);
    },
    [setActiveTab]
  );

  return (
    <aside
      className={`${
        isCollapsed ? 'w-20' : 'w-64'
      } bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 flex flex-col justify-between shrink-0 h-full overflow-hidden transition-all duration-300 ease-in-out select-none z-20`}
    >
      {/* Top Navigation Items */}
      <div className={`flex-1 overflow-y-auto ${isCollapsed ? 'p-2' : 'p-3'} space-y-1.5`}>
        {/* Section Header with quick toggle */}
        <div
          className={`flex items-center mb-1.5 ${
            isCollapsed ? 'justify-center py-1' : 'justify-between px-3 py-1'
          }`}
        >
          {!isCollapsed ? (
            <>
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                Navigasi
              </span>
              {onToggleCollapse && (
                <button
                  type="button"
                  onClick={onToggleCollapse}
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                  title="Ciutkan Menu (Ctrl+B)"
                  aria-label="Ciutkan Menu"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
              )}
            </>
          ) : (
            onToggleCollapse && (
              <button
                type="button"
                onClick={onToggleCollapse}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                title="Perluas Menu (Ctrl+B)"
                aria-label="Perluas Menu"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            )
          )}
        </div>

        {/* Tree Navigation */}
        <nav className="space-y-1">
          {navNodes.map((node) => {
            if (node.type === 'single') {
              const item = node.item;
              const Icon = item.icon;
              const isActive = activeTab === item.id;

              return (
                <div key={item.id} className="relative">
                  <button
                    type="button"
                    onClick={() => handleSelectTab(item.id)}
                    title={isCollapsed ? item.label : undefined}
                    className={`w-full flex items-center rounded-xl font-semibold text-sm transition-all text-left ${
                      isCollapsed ? 'justify-center p-3' : 'gap-3 px-3.5 py-2.5'
                    } ${
                      isActive
                        ? 'bg-amber-600 text-white shadow-md shadow-amber-600/20 dark:bg-amber-500 dark:text-slate-950 font-bold'
                        : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/80'
                    }`}
                  >
                    <Icon
                      className={`shrink-0 ${isCollapsed ? 'w-5 h-5' : 'w-4 h-4'} ${
                        isActive
                          ? 'text-white dark:text-slate-950'
                          : 'text-slate-400 dark:text-slate-400'
                      }`}
                    />
                    {!isCollapsed && <span className="truncate">{item.label}</span>}
                  </button>
                </div>
              );
            }

            // Group Node
            const GroupIcon = node.icon;
            const isExpanded = Boolean(expandedGroups[node.id]);
            const hasActiveChild = node.children.some((c) => c.id === activeTab);
            const hasAlertBadge = node.numericBadgeTotal > 0;
            const dotColorClass =
              node.badgeSeverity === 'rose'
                ? 'bg-rose-500'
                : node.badgeSeverity === 'sky'
                  ? 'bg-sky-500'
                  : 'bg-amber-500';

            if (isCollapsed) {
              const isFlyoutOpen = flyout?.group.id === node.id;
              return (
                <div key={node.id} className="relative">
                  <button
                    type="button"
                    onClick={(e) => openFlyoutForElement(node, e.currentTarget)}
                    onMouseEnter={(e) => openFlyoutForElement(node, e.currentTarget)}
                    onMouseLeave={scheduleFlyoutClose}
                    aria-label={node.label}
                    aria-expanded={isFlyoutOpen}
                    className={`w-full flex items-center justify-center p-3 rounded-xl transition-all relative ${
                      hasActiveChild
                        ? 'bg-amber-600 text-white shadow-md shadow-amber-600/20 dark:bg-amber-500 dark:text-slate-950'
                        : isFlyoutOpen
                          ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/80'
                    }`}
                  >
                    <GroupIcon className="w-5 h-5 shrink-0" />
                    {hasAlertBadge && (
                      <span
                        title={node.badgeTitle}
                        className="absolute top-1.5 right-1.5 flex h-2.5 w-2.5"
                      >
                        <span
                          className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${dotColorClass}`}
                        />
                        <span
                          className={`relative inline-flex rounded-full h-2.5 w-2.5 ${dotColorClass}`}
                        />
                      </span>
                    )}
                  </button>
                </div>
              );
            }

            return (
              <div key={node.id} className="space-y-1">
                {/* Parent Group Toggle Button */}
                <button
                  type="button"
                  onClick={() => toggleGroup(node.id)}
                  aria-expanded={isExpanded}
                  className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-sm font-semibold transition-all text-left ${
                    hasActiveChild && !isExpanded
                      ? 'bg-amber-50 text-amber-800 border border-amber-200/80 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/60'
                      : hasActiveChild
                        ? 'text-slate-900 dark:text-white bg-slate-100/80 dark:bg-slate-800/60'
                        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <GroupIcon
                      className={`w-4 h-4 shrink-0 ${
                        hasActiveChild
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-slate-400 dark:text-slate-400'
                      }`}
                    />
                    <span className="truncate">{node.label}</span>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0 ml-2">
                    {/* Aggregated Parent Badge when group is collapsed */}
                    {!isExpanded && hasAlertBadge && (
                      <span
                        title={node.badgeTitle}
                        className={`inline-flex items-center text-[10px] leading-none px-1.5 py-1 rounded-full font-bold tabular-nums ${
                          node.badgeClass || ''
                        }`}
                      >
                        {formatNavBadgeCount(node.numericBadgeTotal)}
                      </span>
                    )}
                    <ChevronDown
                      className={`w-4 h-4 text-slate-400 transition-transform duration-200 ${
                        isExpanded ? 'rotate-180' : ''
                      }`}
                    />
                  </div>
                </button>

                {/* Sub-Menu Items */}
                {isExpanded && (
                  <div className="ml-5 pl-2.5 border-l-2 border-slate-200/80 dark:border-slate-800 space-y-0.5 py-0.5">
                    {node.children.map((child) => {
                      const ChildIcon = child.icon;
                      const isActive = activeTab === child.id;
                      const BadgeIcon = child.badgeIcon;

                      return (
                        <button
                          key={child.id}
                          type="button"
                          onClick={() => handleSelectTab(child.id)}
                          className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-[13px] transition-all text-left ${
                            isActive
                              ? 'bg-amber-600 text-white shadow-sm shadow-amber-600/20 dark:bg-amber-500 dark:text-slate-950 font-bold'
                              : 'text-slate-600 dark:text-slate-300 font-medium hover:bg-slate-100 dark:hover:bg-slate-800/80 hover:text-slate-900 dark:hover:text-white'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <ChildIcon
                              className={`w-3.5 h-3.5 shrink-0 ${
                                isActive
                                  ? 'text-white dark:text-slate-950'
                                  : 'text-slate-400 dark:text-slate-500'
                              }`}
                            />
                            <span className="truncate">{child.label}</span>
                          </div>

                          {child.badgeText && (
                            <span
                              title={child.badgeTitle}
                              className={`ml-2 shrink-0 inline-flex items-center gap-0.5 text-[10px] leading-none px-1.5 py-0.5 rounded-full font-bold tabular-nums ${
                                isActive
                                  ? 'bg-white/20 text-white dark:bg-slate-950/30 dark:text-slate-950'
                                  : child.badgeClass || ''
                              }`}
                            >
                              {BadgeIcon && <BadgeIcon className="w-2.5 h-2.5" />}
                              {child.badgeText}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </nav>
      </div>

      {/* Bottom Section */}
      <div className="shrink-0 p-3 border-t border-slate-100 dark:border-slate-800/80 space-y-2 bg-white dark:bg-slate-900">
        {!isCollapsed ? (
          <>
            {/* App Version & Architecture Info */}
            <button
              type="button"
              onClick={() => handleSelectTab('docs')}
              title={
                CLIENT_VERSION_INFO.buildTime
                  ? `Versi ${CLIENT_VERSION_INFO.displayVersion} (${CLIENT_VERSION_INFO.commit}) • Build: ${new Date(CLIENT_VERSION_INFO.buildTime).toLocaleString('id-ID')}`
                  : `Versi ${CLIENT_VERSION_INFO.displayVersion} (${CLIENT_VERSION_INFO.commit})`
              }
              className="w-full text-left p-3 rounded-xl bg-gradient-to-br from-amber-50 to-orange-50 dark:from-slate-800/80 dark:to-slate-800/40 border border-amber-200/60 dark:border-slate-700/60 hover:border-amber-400/70 dark:hover:border-slate-600 transition-colors text-xs space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-bold text-amber-900 dark:text-amber-400">
                  <Sparkles className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                  <span>UUIDv7 Engine</span>
                </span>
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-white/80 dark:bg-slate-900/80 border border-amber-200/80 dark:border-slate-700 text-[10px] font-mono font-bold text-slate-700 dark:text-slate-200">
                  <Tag className="w-2.5 h-2.5 text-amber-600 dark:text-amber-400" />
                  {CLIENT_VERSION_INFO.displayVersion}
                </span>
              </div>
              <div className="flex items-center justify-between text-[10px] text-slate-500 dark:text-slate-400 font-mono">
                <span>Commit: {CLIENT_VERSION_INFO.commit}</span>
                <span className="uppercase font-semibold text-emerald-600 dark:text-emerald-400">
                  API {CLIENT_VERSION_INFO.apiVersion}
                </span>
              </div>
            </button>

            {/* Bottom Collapse Button */}
            {onToggleCollapse && (
              <button
                type="button"
                onClick={onToggleCollapse}
                className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-xl text-xs font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                title="Ciutkan Menu (Ctrl+B)"
              >
                <PanelLeftClose className="w-4 h-4" />
                <span>Ciutkan Menu</span>
              </button>
            )}
          </>
        ) : (
          <div className="flex flex-col items-center gap-2">
            <div
              className="p-2 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 cursor-help text-center"
              title={`${APP_BRAND.name} ${CLIENT_VERSION_INFO.displayVersion} (${CLIENT_VERSION_INFO.commit}) • API ${CLIENT_VERSION_INFO.apiVersion}`}
            >
              <Sparkles className="w-4 h-4 mx-auto" />
              <span className="block text-[9px] font-mono font-bold mt-0.5 leading-none">
                {CLIENT_VERSION_INFO.displayVersion}
              </span>
            </div>

            {onToggleCollapse && (
              <button
                type="button"
                onClick={onToggleCollapse}
                className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                title="Perluas Menu (Ctrl+B)"
                aria-label="Perluas Menu"
              >
                <PanelLeftOpen className="w-5 h-5 text-amber-600 dark:text-amber-400" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Collapsed Mode Flyout Sub-Menu Portal (Anti-Clipping) */}
      {isCollapsed &&
        flyout &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={flyoutRef}
            onMouseEnter={cancelFlyoutClose}
            onMouseLeave={scheduleFlyoutClose}
            style={{ top: flyout.top, left: flyout.left }}
            className="fixed z-50 w-56 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl shadow-slate-900/15 dark:shadow-black/50 p-2 animate-in fade-in duration-150"
          >
            <div className="px-2.5 py-1.5 mb-1 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
              <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                {flyout.group.label}
              </span>
              {flyout.group.numericBadgeTotal > 0 && (
                <span
                  className={`text-[10px] px-1.5 py-0.5 rounded-full font-bold tabular-nums ${
                    flyout.group.badgeClass || ''
                  }`}
                >
                  {formatNavBadgeCount(flyout.group.numericBadgeTotal)}
                </span>
              )}
            </div>
            <div className="space-y-0.5">
              {flyout.group.children.map((child) => {
                const ChildIcon = child.icon;
                const isActive = activeTab === child.id;
                return (
                  <button
                    key={child.id}
                    type="button"
                    onClick={() => handleSelectTab(child.id)}
                    className={`w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-xs transition-all text-left ${
                      isActive
                        ? 'bg-amber-600 text-white dark:bg-amber-500 dark:text-slate-950 font-bold'
                        : 'text-slate-700 dark:text-slate-200 font-medium hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <ChildIcon className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{child.label}</span>
                    </div>
                    {child.badgeText && (
                      <span
                        className={`ml-2 shrink-0 text-[10px] leading-none px-1.5 py-0.5 rounded-full font-bold tabular-nums ${
                          isActive
                            ? 'bg-white/20 text-white dark:bg-slate-950/30 dark:text-slate-950'
                            : child.badgeClass || ''
                        }`}
                      >
                        {child.badgeText}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>,
          document.body
        )}
    </aside>
  );
};
