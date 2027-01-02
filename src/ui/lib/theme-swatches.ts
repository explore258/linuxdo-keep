import type { DayAppTheme, NightAppTheme, ReaderTheme, ResolvedAppTheme } from '@/types';

export interface ThemeSwatchMeta {
  value: ResolvedAppTheme;
  tone: 'day' | 'night';
  /** 设置中心展示名称 */
  label: string;
  /** 窄空间（如阅读器 Aa 排版菜单）短名称 */
  shortLabel: string;
  /** 2-4 字凝练风味标签 */
  shortTag: string;
  /** 完整 tooltip 说明 */
  description: string;
  /** 是否为对应日/夜档位默认主题 */
  isDefault?: boolean;
  /** 画布底色（对应 globals.css --bg-canvas） */
  canvasBg: string;
  /** 侧栏底色（对应 globals.css --bg-base） */
  sidebarBg: string;
  /** 卡片/正文表面底色（对应 globals.css --bg-surface） */
  surfaceBg: string;
  /** 边框色（对应 globals.css --border-strong） */
  border: string;
  /** 强调主色（对应 globals.css --accent） */
  accent: string;
  /** 高识别强调亮色（暗色取 --accent-text，浅色取 --accent） */
  accentHighlight: string;
  /** 选中态柔底色（对应 globals.css --bg-selected） */
  selectedBg: string;
  /** 主字色（对应 globals.css --text-primary） */
  textPrimary: string;
  /** 辅字色（对应 globals.css --text-muted） */
  textMuted: string;
}

export type DayThemeSwatchMeta = ThemeSwatchMeta & {
  value: DayAppTheme;
  tone: 'day';
};

export type NightThemeSwatchMeta = ThemeSwatchMeta & {
  value: NightAppTheme;
  tone: 'night';
};

export const DAY_THEME_SWATCHES: readonly DayThemeSwatchMeta[] = [
  {
    value: 'light',
    tone: 'day',
    label: '浅色',
    shortLabel: '浅色',
    shortTag: '清爽高亮',
    description: '清爽高亮日间界面，白底层次配沉稳翡翠青强调（默认白天主题）',
    isDefault: true,
    canvasBg: '#f8fafc',
    sidebarBg: '#eef2f6',
    surfaceBg: '#ffffff',
    border: 'rgba(15, 23, 42, 0.16)',
    accent: '#0f766e',
    accentHighlight: '#0f766e',
    selectedBg: '#e6f6f3',
    textPrimary: '#0f172a',
    textMuted: '#526277',
  },
  {
    value: 'paper',
    tone: 'day',
    label: '暖纸',
    shortLabel: '暖纸',
    shortTag: '米色护眼',
    description: '柔和纸张米色长文界面，低眩光琥珀棕强调，适合长时间精读',
    canvasBg: '#e9dfca',
    sidebarBg: '#e3d7be',
    surfaceBg: '#f1ead9',
    border: '#bfb091',
    accent: '#735121',
    accentHighlight: '#735121',
    selectedBg: '#e5d7b8',
    textPrimary: '#30291d',
    textMuted: '#6c604e',
  },
  {
    value: 'sage',
    tone: 'day',
    label: '青瓷护眼',
    shortLabel: '青瓷',
    shortTag: '鼠尾草绿',
    description: '淡鼠尾草青灰底色与深松绿点缀，柔和减缓白天屏幕视觉疲劳',
    canvasBg: '#edf4ef',
    sidebarBg: '#e3ece5',
    surfaceBg: '#f7fbf8',
    border: 'rgba(22, 41, 32, 0.18)',
    accent: '#1d6b50',
    accentHighlight: '#1b634a',
    selectedBg: '#d9ece2',
    textPrimary: '#162920',
    textMuted: '#567064',
  },
  {
    value: 'mist',
    tone: 'day',
    label: '晨雾浅蓝',
    shortLabel: '晨雾',
    shortTag: '冷雾靛蓝',
    description: '克制冷雾灰蓝底色与靛蓝强调，层次通透清爽',
    canvasBg: '#eef3f9',
    sidebarBg: '#e2e9f2',
    surfaceBg: '#f9fbfe',
    border: 'rgba(19, 32, 51, 0.17)',
    accent: '#2b5ba8',
    accentHighlight: '#244f96',
    selectedBg: '#dde8f8',
    textPrimary: '#132033',
    textMuted: '#5a6d85',
  },
] as const;

export const NIGHT_THEME_SWATCHES: readonly NightThemeSwatchMeta[] = [
  {
    value: 'charcoal',
    tone: 'night',
    label: '炭灰',
    shortLabel: '炭灰',
    shortTag: '中性炭灰',
    description: '中性低眩光深炭灰层次与青绿点缀（默认夜间主题）',
    isDefault: true,
    canvasBg: '#1c1e20',
    sidebarBg: '#17191b',
    surfaceBg: '#222527',
    border: '#464c4f',
    accent: '#208476',
    accentHighlight: '#77d8c9',
    selectedBg: '#23312f',
    textPrimary: '#eef0ee',
    textMuted: '#9ba6a7',
  },
  {
    value: 'classic-dark',
    tone: 'night',
    label: '经典深色',
    shortLabel: '经典',
    shortTag: '蓝灰经典',
    description: 'v1.5.0 蓝灰深海夜间层级与亮青绿点缀',
    canvasBg: '#10161e',
    sidebarBg: '#0b1017',
    surfaceBg: '#141b24',
    border: 'rgba(255, 255, 255, 0.16)',
    accent: '#107e73',
    accentHighlight: '#57dcc6',
    selectedBg: '#172d32',
    textPrimary: '#e6edf5',
    textMuted: '#8a9bb0',
  },
  {
    value: 'warm-night',
    tone: 'night',
    label: '暖夜',
    shortLabel: '暖夜',
    shortTag: '低蓝暖夜',
    description: '偏暖琥珀褐低蓝光夜间阅读，搭配柔和暖金点缀',
    canvasBg: '#221f1a',
    sidebarBg: '#1f1c17',
    surfaceBg: '#292621',
    border: '#5d5547',
    accent: '#8f7240',
    accentHighlight: '#ead094',
    selectedBg: '#3b3326',
    textPrimary: '#f5ebd3',
    textMuted: '#b0a690',
  },
  {
    value: 'forest',
    tone: 'night',
    label: '墨松暗绿',
    shortLabel: '墨松',
    shortTag: '深松薄荷',
    description: '深松炭绿底色搭配柔和薄荷青，沉静护眼',
    canvasBg: '#141d1a',
    sidebarBg: '#101715',
    surfaceBg: '#1a2420',
    border: '#3c5048',
    accent: '#237c60',
    accentHighlight: '#7cd4b7',
    selectedBg: '#1c352d',
    textPrimary: '#eaf2ee',
    textMuted: '#8ea399',
  },
  {
    value: 'oled',
    tone: 'night',
    label: '墨砚深黑',
    shortLabel: '墨砚',
    shortTag: '极黑 OLED',
    description: '深曜黑低眩光 OLED 层次，极黑底色配克制青绿',
    canvasBg: '#0b0d0f',
    sidebarBg: '#060708',
    surfaceBg: '#111417',
    border: '#343c44',
    accent: '#1d7d70',
    accentHighlight: '#6fd4c4',
    selectedBg: '#122826',
    textPrimary: '#ebeff2',
    textMuted: '#8c98a1',
  },
  {
    value: 'nord',
    tone: 'night',
    label: '极夜冰蓝',
    shortLabel: '极夜',
    shortTag: 'Nord 冰蓝',
    description: '经典 Nordic 蓝灰暗色调与柔和冰蓝强调',
    canvasBg: '#2b313e',
    sidebarBg: '#232832',
    surfaceBg: '#323947',
    border: '#546076',
    accent: '#3c6f8c',
    accentHighlight: '#88c0d0',
    selectedBg: '#2c4252',
    textPrimary: '#eceff4',
    textMuted: '#9aa7bc',
  },
  {
    value: 'dusk',
    tone: 'night',
    label: '暮紫夜色',
    shortLabel: '暮紫',
    shortTag: '低饱和暮紫',
    description: '低饱和暮紫暗灰底色与柔紫点缀，静谧优雅',
    canvasBg: '#1d1b29',
    sidebarBg: '#171521',
    surfaceBg: '#242133',
    border: '#4b4466',
    accent: '#6e529c',
    accentHighlight: '#c4a7e7',
    selectedBg: '#33294a',
    textPrimary: '#eeeaf8',
    textMuted: '#978fb0',
  },
] as const;

export const ALL_THEME_SWATCHES: readonly ThemeSwatchMeta[] = [
  ...DAY_THEME_SWATCHES,
  ...NIGHT_THEME_SWATCHES,
];

export const THEME_SWATCH_MAP: Readonly<Record<ResolvedAppTheme, ThemeSwatchMeta>> =
  Object.fromEntries(ALL_THEME_SWATCHES.map((item) => [item.value, item])) as Record<
    ResolvedAppTheme,
    ThemeSwatchMeta
  >;

export function getThemeSwatch(theme: ResolvedAppTheme): ThemeSwatchMeta {
  return THEME_SWATCH_MAP[theme] ?? THEME_SWATCH_MAP.charcoal;
}

export interface ReaderThemeSwatchOption {
  value: ReaderTheme;
  label: string;
  description: string;
  swatch: string;
  meta?: ThemeSwatchMeta;
}

export const READER_THEME_SWATCH_OPTIONS: readonly ReaderThemeSwatchOption[] = [
  {
    value: 'follow',
    label: '跟随',
    description: '自动跟随当前应用外观主题（随白天/夜间切换同步变化）',
    swatch: 'bg-gradient-to-br from-[#1c1e20] to-[#fafaf9]',
  },
  ...ALL_THEME_SWATCHES.map((meta) => ({
    value: meta.value as ReaderTheme,
    label: meta.shortLabel,
    description: `${meta.label} · ${meta.shortTag}：${meta.description}`,
    swatch: `bg-[${meta.surfaceBg}]`,
    meta,
  })),
];
