export type WebDavPresetId = 'jianguoyun' | 'alist' | 'nextcloud' | 'custom';

export interface WebDavPreset {
  id: WebDavPresetId;
  label: string;
  defaultUrl: string;
  defaultPath: string;
  hint: string;
}

export const DEFAULT_WEBDAV_BACKUP_PATH = '/dokeep/backup.json';

export const WEBDAV_PRESETS: readonly WebDavPreset[] = [
  {
    id: 'jianguoyun',
    label: '坚果云',
    defaultUrl: 'https://dav.jianguoyun.com/dav/',
    defaultPath: DEFAULT_WEBDAV_BACKUP_PATH,
    hint: '请到坚果云网页版「账户信息 → 安全选项 → 第三方应用管理」添加应用，使用生成的应用专用密码（切勿直接填写登录密码）；首次同步将自动创建 /dokeep 目录。',
  },
  {
    id: 'alist',
    label: 'Alist',
    defaultUrl: 'https://your-alist.example.com/dav',
    defaultPath: DEFAULT_WEBDAV_BACKUP_PATH,
    hint: '请将地址替换为你的 Alist WebDAV 端点（通常以 /dav 结尾），并确保该账号开启了 WebDAV 读取与管理（写入/建目录）权限。',
  },
  {
    id: 'nextcloud',
    label: 'Nextcloud',
    defaultUrl: 'https://your-nextcloud.example.com/remote.php/dav/files/USERNAME',
    defaultPath: DEFAULT_WEBDAV_BACKUP_PATH,
    hint: '请替换域名与 USERNAME 为你的 Nextcloud 实例与用户名，建议在「个人设置 → 安全」中创建应用密码。',
  },
  {
    id: 'custom',
    label: '自定义 WebDAV',
    defaultUrl: '',
    defaultPath: DEFAULT_WEBDAV_BACKUP_PATH,
    hint: '支持任意标准 WebDAV 服务（群晖 NAS、InfiniCLOUD、Koofr、自建 Nginx/Caddy 等），同步路径默认为 /dokeep/backup.json。',
  },
];

/** 规范化 WebDAV 远端文件路径（保证单前导斜杠、消除重复斜杠与危险路径段） */
export function normalizeWebdavFilePath(filePath: string): string {
  const cleaned = filePath.trim().replace(/\\/g, '/');
  const segments = cleaned
    .split('/')
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
  if (segments.length === 0) {
    return DEFAULT_WEBDAV_BACKUP_PATH;
  }
  return `/${segments.join('/')}`;
}

/** 根据主备份 JSON 路径推导同目录的伴生快照文件路径（如 /dokeep/backup.json → /dokeep/backup.snapshots.json） */
export function deriveWebdavSnapshotPath(backupPath: string): string {
  const normalized = normalizeWebdavFilePath(backupPath);
  if (/\.snapshots\.json$/i.test(normalized)) {
    return normalized;
  }
  if (/\.json$/i.test(normalized)) {
    return normalized.replace(/\.json$/i, '.snapshots.json');
  }
  return `${normalized}.snapshots.json`;
}

/** 根据主备份 JSON 路径推导同目录的伴生媒体清单路径（如 /dokeep/backup.json → /dokeep/backup.media.json） */
export function deriveWebdavMediaManifestPath(backupPath: string): string {
  const normalized = normalizeWebdavFilePath(backupPath);
  if (/\.media\.json$/i.test(normalized)) {
    return normalized;
  }
  if (/\.json$/i.test(normalized)) {
    return normalized.replace(/\.json$/i, '.media.json');
  }
  return `${normalized}.media.json`;
}

/** 根据主备份 JSON 路径推导不可变内容寻址媒体目录（如 /dokeep/backup.json → /dokeep/media） */
export function deriveWebdavMediaDirPath(backupPath: string): string {
  const normalized = normalizeWebdavFilePath(backupPath);
  const slashIdx = normalized.lastIndexOf('/');
  const parent = slashIdx > 0 ? normalized.slice(0, slashIdx) : '';
  return `${parent}/media`;
}

/** 提取目标文件路径的所有逐级父目录路径（按由浅入深顺序返回，用于 MKCOL 逐级建目录） */
export function extractParentDirectoryPaths(filePath: string): string[] {
  const cleaned = filePath.trim().replace(/\\/g, '/');
  const segments = cleaned
    .split('/')
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
  if (segments.length <= 1) {
    return [];
  }
  const parents: string[] = [];
  let acc = '';
  for (let i = 0; i < segments.length - 1; i++) {
    acc += `/${segments[i]}`;
    parents.push(acc);
  }
  return parents;
}
