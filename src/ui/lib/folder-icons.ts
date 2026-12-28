import {
  Archive,
  Bookmark,
  BookOpen,
  Bot,
  Code2,
  Coffee,
  Cpu,
  Database,
  FileText,
  Flame,
  Folder,
  FolderOpen,
  Gift,
  Globe,
  Image,
  KeyRound,
  Link2,
  type LucideIcon,
  Puzzle,
  Server,
  Shield,
  Terminal,
  Wallet,
  Wrench,
  Zap,
} from 'lucide-react';
import type { FolderIconKey } from '@/types';

export interface FolderIconOption {
  key: FolderIconKey;
  label: string;
  Icon: LucideIcon;
}

export interface FolderIconGroup {
  label: string;
  items: FolderIconOption[];
}

export const FOLDER_ICON_GROUPS: FolderIconGroup[] = [
  {
    label: '通用与知识',
    items: [
      { key: 'folder', label: '文件夹', Icon: Folder },
      { key: 'folder-open', label: '待整理', Icon: FolderOpen },
      { key: 'book-open', label: '教程书本', Icon: BookOpen },
      { key: 'file-text', label: '文档笔记', Icon: FileText },
      { key: 'bookmark', label: '精选书签', Icon: Bookmark },
      { key: 'archive', label: '资料归档', Icon: Archive },
    ],
  },
  {
    label: '开发与技术',
    items: [
      { key: 'terminal', label: '终端工具', Icon: Terminal },
      { key: 'code', label: '代码开发', Icon: Code2 },
      { key: 'cpu', label: 'AI 与芯片', Icon: Cpu },
      { key: 'bot', label: 'Agent / Bot', Icon: Bot },
      { key: 'server', label: '服务器 / 云', Icon: Server },
      { key: 'database', label: '数据库', Icon: Database },
      { key: 'globe', label: '网络 / 站点', Icon: Globe },
    ],
  },
  {
    label: '工具与安全',
    items: [
      { key: 'wrench', label: '配置运维', Icon: Wrench },
      { key: 'puzzle', label: '扩展插件', Icon: Puzzle },
      { key: 'key', label: '密钥 / 账号', Icon: KeyRound },
      { key: 'link', label: '实用链接', Icon: Link2 },
      { key: 'shield', label: '安全隐私', Icon: Shield },
    ],
  },
  {
    label: '资源与生活',
    items: [
      { key: 'gift', label: '羊毛福利', Icon: Gift },
      { key: 'flame', label: '热门精选', Icon: Flame },
      { key: 'zap', label: '效率技巧', Icon: Zap },
      { key: 'image', label: '图片媒体', Icon: Image },
      { key: 'wallet', label: '金融 / 美卡', Icon: Wallet },
      { key: 'coffee', label: '生活日常', Icon: Coffee },
    ],
  },
];

const FOLDER_ICON_MAP = new Map<FolderIconKey, LucideIcon>(
  FOLDER_ICON_GROUPS.flatMap((group) => group.items.map((item) => [item.key, item.Icon] as const)),
);

const DEFAULT_FOLDER_ICON_BY_ID: Record<string, FolderIconKey> = {
  inbox: 'folder-open',
  guides: 'book-open',
  tools: 'terminal',
  ai: 'cpu',
  deals: 'gift',
  resources: 'archive',
};

/** 推导分类实际使用的图标键（优先使用用户显式选择的图标，旧数据按内置目录语义回退） */
export function resolveFolderIconKey(icon?: FolderIconKey, folderId?: string): FolderIconKey {
  if (icon && FOLDER_ICON_MAP.has(icon)) {
    return icon;
  }
  if (folderId && folderId in DEFAULT_FOLDER_ICON_BY_ID) {
    return DEFAULT_FOLDER_ICON_BY_ID[folderId]!;
  }
  return 'folder';
}

export function resolveFolderIconComponent(icon?: FolderIconKey, folderId?: string): LucideIcon {
  const key = resolveFolderIconKey(icon, folderId);
  return FOLDER_ICON_MAP.get(key) ?? Folder;
}
