import { ensureDefaultFolders, type VaultDatabase, vaultDb } from '@/core/db';
import { getSnapshotMarkdown } from '@/core/db/repository';
import { sanitizeSettingsForExport } from '@/core/settings/store';
import { withTagNames } from '@/core/tags/normalize';
import type { AppSettings, BookmarkRecord, FolderRecord } from '@/types';

export interface VaultBackupPayload {
  version: 1;
  exportedAt: number;
  folders: FolderRecord[];
  bookmarks: BookmarkRecord[];
  settings?: AppSettings;
  snapshots?: Array<{
    bookmarkId: string;
    gzipBase64: string;
    rawCharCount: number;
    capturedAt: number;
  }>;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** 构造导出/云同步数据包：默认强制脱敏全部 API Key、WebDAV 密码与 Gist Token */
export async function buildSanitizedBackupPayload(options: {
  db?: VaultDatabase;
  settings?: AppSettings;
  includeSnapshots?: boolean;
  includeTrashed?: boolean;
}): Promise<VaultBackupPayload> {
  const db = options.db ?? vaultDb;
  await ensureDefaultFolders(db);

  const includeTrashed = options.includeTrashed ?? true;
  const [folders, allBookmarks, allSnapshots] = await Promise.all([
    db.folders.orderBy('order').toArray(),
    db.bookmarks.toArray(),
    options.includeSnapshots ? db.snapshots.toArray() : Promise.resolve([]),
  ]);

  const bookmarks = includeTrashed ? allBookmarks : allBookmarks.filter((b) => !b.deletedAt);
  const keptIds = includeTrashed ? null : new Set(bookmarks.map((b) => b.id));
  const snapshots = keptIds ? allSnapshots.filter((s) => keptIds.has(s.bookmarkId)) : allSnapshots;

  return {
    version: 1,
    exportedAt: Date.now(),
    folders,
    bookmarks,
    settings: options.settings ? sanitizeSettingsForExport(options.settings) : undefined,
    snapshots: options.includeSnapshots
      ? snapshots.map((s) => ({
          bookmarkId: s.bookmarkId,
          gzipBase64: bytesToBase64(s.compressed),
          rawCharCount: s.rawCharCount,
          capturedAt: s.capturedAt,
        }))
      : undefined,
  };
}

/** 按 Last-Write-Wins (updatedAt) 合并外部备份数据包 */
export async function mergeBackupPayload(
  payload: VaultBackupPayload,
  db: VaultDatabase = vaultDb,
): Promise<{ importedBookmarks: number; importedFolders: number; importedSnapshots: number }> {
  await ensureDefaultFolders(db);

  let importedFolders = 0;
  let importedBookmarks = 0;
  let importedSnapshots = 0;

  await db.transaction('rw', [db.folders, db.bookmarks, db.snapshots], async () => {
    const aliases = new Map<string, string>();
    for (const folder of payload.folders ?? []) {
      const existing = await db.folders.get(folder.id);
      if (!existing) {
        const sameName = await db.folders.where('name').equalsIgnoreCase(folder.name).first();
        if (sameName) {
          aliases.set(folder.id, sameName.id);
        } else {
          await db.folders.put(folder);
          importedFolders++;
        }
      } else {
        const incomingTs = folder.updatedAt ?? folder.createdAt ?? 0;
        const existingTs = existing.updatedAt ?? existing.createdAt ?? 0;
        if (incomingTs > existingTs) {
          const nameConflict =
            folder.name.toLowerCase() !== existing.name.toLowerCase()
              ? await db.folders.where('name').equalsIgnoreCase(folder.name).first()
              : undefined;
          await db.folders.put({
            ...existing,
            name: nameConflict && nameConflict.id !== existing.id ? existing.name : folder.name,
            description: folder.description,
            icon: folder.icon ?? existing.icon,
            order: existing.isSystem ? 0 : folder.order,
            updatedAt: incomingTs,
          });
          importedFolders++;
        }
      }
    }

    const affected = new Set<string>();
    const folderIds = new Set(await db.folders.toCollection().primaryKeys());
    for (const bookmark of payload.bookmarks ?? []) {
      affected.add(bookmark.id);
      const existing = await db.bookmarks.get(bookmark.id);
      // 时间戳决定内容归属，分类引用始终以本机为准，旧数据也可在下次合并时修复。
      const winner = !existing || bookmark.updatedAt > existing.updatedAt ? bookmark : existing;
      const mapped = aliases.get(winner.folderId) ?? winner.folderId;
      const folderId = folderIds.has(mapped) ? mapped : 'inbox';
      const isPrivateMessage =
        existing?.isPrivateMessage || bookmark.isPrivateMessage ? true : winner.isPrivateMessage;
      if (
        winner !== existing ||
        folderId !== winner.folderId ||
        isPrivateMessage !== winner.isPrivateMessage
      ) {
        await db.bookmarks.put(withTagNames({ ...winner, folderId, isPrivateMessage }));
        importedBookmarks++;
      }
    }

    for (const snap of payload.snapshots ?? []) {
      affected.add(snap.bookmarkId);
      const existing = await db.snapshots.get(snap.bookmarkId);
      if (!existing || snap.capturedAt > existing.capturedAt) {
        await db.snapshots.put({
          bookmarkId: snap.bookmarkId,
          format: 'md-gzip',
          compressed: base64ToBytes(snap.gzipBase64),
          rawCharCount: snap.rawCharCount,
          capturedAt: snap.capturedAt,
        });
        importedSnapshots++;
      }
    }

    // 快照独立于书签时间戳合并。即使书签没有更新，也要修复旧版本遗留的错误标记。
    // 分批读取，避免一次把整个快照库载入内存。
    const ids = [...affected];
    const batchSize = 64;
    for (let offset = 0; offset < ids.length; offset += batchSize) {
      const batch = ids.slice(offset, offset + batchSize);
      const [records, snapshots] = await Promise.all([
        db.bookmarks.bulkGet(batch),
        db.snapshots.bulkGet(batch),
      ]);
      const repairs: BookmarkRecord[] = [];
      for (const [index, local] of records.entries()) {
        if (!local) continue;
        const bytes = snapshots[index]?.compressed.byteLength ?? 0;
        const hasSnapshot = bytes > 0;
        if (local.hasSnapshot !== hasSnapshot || local.snapshotSizeBytes !== bytes) {
          repairs.push({ ...local, hasSnapshot, snapshotSizeBytes: bytes });
        }
      }
      if (repairs.length) await db.bookmarks.bulkPut(repairs);
    }
  });

  return { importedBookmarks, importedFolders, importedSnapshots };
}

function escapeCsvCell(value: string): string {
  const safe = value.replace(/"/g, '""');
  return /[",\n\r]/.test(safe) ? `"${safe}"` : safe;
}

/** 导出带 UTF-8 BOM 的标准 CSV（Excel 直接打开无乱码） */
export function exportBookmarksToCsv(bookmarks: BookmarkRecord[], folders: FolderRecord[]): string {
  const folderMap = new Map(folders.map((f) => [f.id, f.name]));
  const headers = [
    '标题',
    '链接',
    '分类',
    '星标',
    '标签',
    'AI 摘要',
    '个人批注',
    '类型',
    '时效性',
    '作者',
    '原板块',
    '状态',
    '发帖时间',
    '收藏时间',
    '原站摘录',
    '旧版摘要（来源未确认）',
  ];
  const rows = bookmarks.map((b) =>
    [
      b.title,
      b.url,
      folderMap.get(b.folderId) ?? b.folderId,
      b.starred ? '★' : '',
      b.tags.join('; '),
      b.summary,
      b.note ?? '',
      b.contentType,
      b.timeliness,
      b.author,
      b.discourseCategory,
      b.aliveStatus,
      b.postCreatedAt ? new Date(b.postCreatedAt).toISOString() : '',
      new Date(b.createdAt).toISOString(),
      b.excerpt ?? '',
      b.legacySummary ?? '',
    ]
      .map((cell) => escapeCsvCell(String(cell ?? '')))
      .join(','),
  );
  return `\uFEFF${[headers.join(','), ...rows].join('\n')}`;
}

/** 导出适配 Obsidian / Notion 的 Markdown 合集（含 YAML Frontmatter 与快照正文） */
export async function exportBookmarksToObsidianMarkdown(
  bookmarks: BookmarkRecord[],
  folders: FolderRecord[],
  db: VaultDatabase = vaultDb,
): Promise<string> {
  const folderMap = new Map(folders.map((f) => [f.id, f.name]));
  const sections: string[] = [
    '---',
    `title: "DoKeep 收藏导出"`,
    `exported_at: "${new Date().toISOString()}"`,
    `total: ${bookmarks.length}`,
    '---',
    '',
    '# DoKeep 收藏合集',
    '',
  ];

  for (const b of bookmarks) {
    const folderName = folderMap.get(b.folderId) ?? '待整理';
    const tagsInline = b.tags.map((t) => `#${t.replace(/\s+/g, '_')}`).join(' ');
    const snap = b.hasSnapshot ? await getSnapshotMarkdown(b.id, db) : null;

    sections.push(`## ${b.starred ? '⭐ ' : ''}[${b.title}](${b.url})`);
    const postDatePart = b.postCreatedAt
      ? ` | **发帖时间**：${new Date(b.postCreatedAt).toISOString().slice(0, 10)}`
      : '';
    sections.push(
      `- **分类**：${folderName} | **作者**：@${b.author} | **板块**：${b.discourseCategory || '未知'}${postDatePart}`,
    );
    if (tagsInline) sections.push(`- **标签**：${tagsInline}`);
    if (b.summary) sections.push(`- **AI 摘要**：${b.summary}`);
    if (!snap && b.excerpt) sections.push(`- **原站摘录**：${b.excerpt}`);
    if (b.legacySummary) sections.push(`- **旧版摘要（来源未确认）**：${b.legacySummary}`);
    if (b.note?.trim()) sections.push(`- **个人批注**：${b.note.trim().replace(/\n+/g, ' ')}`);
    if (b.extractedLinks.length > 0) {
      const linkList = b.extractedLinks.map((l) => `[${l.label}](${l.url})`).join(' · ');
      sections.push(`- **提取链接**：${linkList}`);
    }
    if (snap) {
      sections.push('', '<details><summary>离线正文快照</summary>', '', snap, '', '</details>');
    }
    sections.push('', '---', '');
  }

  return sections.join('\n');
}
