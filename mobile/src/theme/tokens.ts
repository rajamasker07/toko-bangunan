import type { ThemeMode } from '../storage/preferences';

export interface ThemePalette {
  mode: ThemeMode;
  isDark: boolean;
  borderWidth: number;
  bg: string;
  surface: string;
  surfaceAlt: string;
  border: string;
  borderStrong: string;
  text: string;
  textSecondary: string;
  textMuted: string;
  primary: string;
  primaryPressed: string;
  primarySoft: string;
  primaryBorder: string;
  primaryText: string;
  accent: string;
  success: string;
  successSoft: string;
  successBorder: string;
  danger: string;
  dangerSoft: string;
  dangerBorder: string;
  warning: string;
  warningSoft: string;
  warningBorder: string;
  info: string;
  infoSoft: string;
  infoBorder: string;
  tabBarBg: string;
  tabBarActive: string;
  tabBarInactive: string;
}

/**
 * Design system UD Sahabat Gudang — diselaraskan langsung dengan palet Tailwind web frontend:
 * Slate neutral + Amber/Orange brand accent + Emerald/Rose semantic status.
 * Dilengkapi varian `outdoor` (kontras tinggi di bawah sinar matahari) dengan identitas warna yang sama.
 */
export const THEME_PALETTES: Record<ThemeMode, ThemePalette> = {
  light: {
    mode: 'light',
    isDark: false,
    borderWidth: 1,
    bg: '#f8fafc',           // slate-50
    surface: '#ffffff',      // white
    surfaceAlt: '#f1f5f9',   // slate-100
    border: '#e2e8f0',       // slate-200
    borderStrong: '#cbd5e1', // slate-300
    text: '#0f172a',         // slate-900
    textSecondary: '#475569',// slate-600
    textMuted: '#64748b',    // slate-500
    primary: '#d97706',      // amber-600
    primaryPressed: '#b45309',
    primarySoft: '#fffbeb',  // amber-50
    primaryBorder: '#fde68a',// amber-200
    primaryText: '#ffffff',
    accent: '#f97316',       // orange-500
    success: '#059669',      // emerald-600
    successSoft: '#ecfdf5',  // emerald-50
    successBorder: '#a7f3d0',// emerald-200
    danger: '#e11d48',       // rose-600
    dangerSoft: '#fff1f2',   // rose-50
    dangerBorder: '#fecdd3', // rose-200
    warning: '#d97706',      // amber-600
    warningSoft: '#fffbeb',
    warningBorder: '#fde68a',
    info: '#2563eb',         // blue-600
    infoSoft: '#eff6ff',     // blue-50
    infoBorder: '#bfdbfe',   // blue-200
    tabBarBg: '#ffffff',
    tabBarActive: '#d97706',
    tabBarInactive: '#64748b',
  },
  dark: {
    mode: 'dark',
    isDark: true,
    borderWidth: 1,
    bg: '#020617',           // slate-950
    surface: '#0f172a',      // slate-900
    surfaceAlt: '#1e293b',   // slate-800
    border: '#1e293b',       // slate-800
    borderStrong: '#334155', // slate-700
    text: '#f1f5f9',         // slate-100
    textSecondary: '#cbd5e1',// slate-300
    textMuted: '#94a3b8',    // slate-400
    primary: '#f59e0b',      // amber-500
    primaryPressed: '#d97706',
    primarySoft: '#451a03',  // amber-950
    primaryBorder: '#92400e',// amber-800
    primaryText: '#020617',  // slate-950 (sama seperti Sidebar dark mode web)
    accent: '#fb923c',       // orange-400
    success: '#10b981',      // emerald-500
    successSoft: '#022c22',  // emerald-950
    successBorder: '#065f46',// emerald-800
    danger: '#f43f5e',       // rose-500
    dangerSoft: '#4c0519',   // rose-950
    dangerBorder: '#9f1239', // rose-800
    warning: '#f59e0b',      // amber-500
    warningSoft: '#451a03',
    warningBorder: '#92400e',
    info: '#60a5fa',         // blue-400
    infoSoft: '#172554',     // blue-950
    infoBorder: '#1e40af',   // blue-800
    tabBarBg: '#0f172a',
    tabBarActive: '#f59e0b',
    tabBarInactive: '#94a3b8',
  },
  outdoor: {
    mode: 'outdoor',
    isDark: false,
    borderWidth: 2,
    bg: '#ffffff',
    surface: '#ffffff',
    surfaceAlt: '#f1f5f9',
    border: '#0f172a',       // slate-900 kontras tinggi 2px
    borderStrong: '#020617',
    text: '#020617',
    textSecondary: '#0f172a',
    textMuted: '#334155',
    primary: '#b45309',      // amber-700 pekat untuk keterbacaan di bawah matahari
    primaryPressed: '#92400e',
    primarySoft: '#fef3c7',  // amber-100
    primaryBorder: '#b45309',
    primaryText: '#ffffff',
    accent: '#c2410c',       // orange-700
    success: '#047857',      // emerald-700
    successSoft: '#d1fae5',
    successBorder: '#047857',
    danger: '#be123c',       // rose-700
    dangerSoft: '#ffe4e6',
    dangerBorder: '#be123c',
    warning: '#b45309',
    warningSoft: '#fef3c7',
    warningBorder: '#b45309',
    info: '#1d4ed8',         // blue-700
    infoSoft: '#dbeafe',
    infoBorder: '#1d4ed8',
    tabBarBg: '#ffffff',
    tabBarActive: '#b45309',
    tabBarInactive: '#0f172a',
  },
};

export const THEME_LABELS: Record<ThemeMode, string> = {
  light: 'Terang (Light)',
  dark: 'Gelap (Dark)',
  outdoor: 'Outdoor Kontras',
};

export const RADII = {
  md: 10,
  lg: 12,   // rounded-xl (tombol & input web)
  xl: 16,   // rounded-2xl (kartu web)
  pill: 999,
} as const;

export const MIN_TOUCH_SIZE = 48; // Standar ergonomi medan gudang >= 48dp
