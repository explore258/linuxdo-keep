# DoKeep 阶段三开发文档：离线图片按需分级留档系统

> **适用对象**：本方案可直接交付给开发执行代理（如 Gemini 氦）端到端落地实施。
> **文档状态**：正式工程设计规范（基于 `main` 提交 `11c890a` / `v1.9.0` 基线编写，所有引用的文件路径、表结构、消息协议与接口均已与代码库核对一致）。

---

## 0. 执行约束与红线纪律（执行前必读）

在编写任何代码前，请严格遵守以下工程红线：

1. **隔离工作树开发（严禁污染主工作树）**
   - **禁止**在主工作树 `<主工作树根目录>` 内运行 `pnpm build`、`pnpm build:firefox` 或 `pnpm exec playwright test`。
   - 所有代码修改、构建与测试必须在隔离工作树中进行：
     - 目录：`<隔离工作树目录>`
     - 请先基于当前最新 `main`（`11c890a`）切出新分支：`git checkout -B feat/stage3-offline-images 11c890a`
2. **禁止擅自覆盖本机运行包或发版**
   - **禁止**修改或覆盖 `<主工作树>/.output/chrome-mv3`（用户本机 Edge 正在运行的版本）。
   - **禁止**修改版本号、创建 git tag、推送远端或发布 GitHub Release，除非用户明确下达指令。
   - **禁止**移动或删除主工作树根目录未追踪文件（`HANDOFF.md`、`DoKeep-A.html`）。
3. **Content Script 零膨胀硬门禁（`< 30,720 B`）**
   - 当前 `content.js` 体积为 **`30,660 B`**（门禁上限 `30 * 1024 = 30,720 B`，见 `tests/e2e/extension.spec.ts`）。
   - **阶段三所有图片抓取、转码、存储、同步逻辑严禁引入 `src/entrypoints/content/*`**，全部放在 `src/core/media/`、`src/entrypoints/background/` 与 UI 页面层，确保 `content.js` 增加 **0 字节**。
4. **环境与编码规范（Windows PowerShell 5.1）**
   - Shell 命令使用 `;` 与 `$LASTEXITCODE`，**不要**使用 `&&` 或 `||`。
   - 保持全仓 LF 换行符（提交前校验 `git ls-files --eol src tests | Select-String 'i/crlf'` 输出为空）。
   - 若新增 npm 依赖，Windows 下必须单独在沙盒外执行安装；**本阶段优先使用浏览器原生 Web API（`OffscreenCanvas` / `createImageBitmap` / `crypto.subtle` / Dexie），零新增第三方运行时依赖**。
5. **隐私、防风控与性能红线**
   - **热表零膨胀**：严禁将图片二进制写入 `bookmarks` 热表或 `snapshots` 文字冷表，确保 5,000 条收藏列表与全文检索毫秒级响应不退化。
   - **无图模式零外联**：当 `showSnapshotImages === false`（`hideImages === true`）时，阅读器绝不能主动发起任何外网图片请求。
   - **禁止批量轰炸源站**：批量导入原生书签或批量补抓正文期间，严禁连带批量抓取图片；单帖留图并发 `≤ 2` 且带请求间隔，遇 HTTP `429` 或 Cloudflare Challenge 立即停止本批。
   - **严禁静默破坏旧库**：Dexie v7 → v8 升级必须只增表不改写既有表、不联网，保证 v1–v7 老数据 100% 平滑打开。

---

## 1. 背景与产品目标

### 1.1 为什么采用“按需分级留档”而非“全量存图”

DoKeep 的文字快照经 gzip 压缩后平均仅 **< 1 KB/篇**，但论坛帖子中的截图、架构图与配图往往达到 **2–10 MB/篇**。如果收藏即全量抓图，会立刻引发三大问题：
- IndexedDB 空间迅速暴涨，拖慢云同步与浏览器配额；
- 批量收藏/导入时对 Linux.do 或外部图床产生密集图片请求，容易触发限流/风控；
- 大量无价值表情、装饰图或临时讨论配图占用永久空间。

### 1.2 三级分级留档模型（开箱即用、克制可控）

| 级别 | 名称 | 默认状态 | 触发方式 | 适用场景 |
| --- | --- | --- | --- | --- |
| **L0** | **纯文轻量（默认）** | 默认开启 | 常规收藏只保存文字快照 | 90% 日常收藏，保持 KB 级体积 |
| **L1** | **单图 / 整帖一键留档** | 随时可用 | 阅读区顶栏「留存图片」或单图角标/灯箱「离线留存」 | 珍贵教程配图、架构图、易挂图床截图 |
| **L2** | **策略自动留档** | 默认关闭（推荐开启「星标自动留图」） | 加星标时 / 移入指定分类目录时自动后台静默留图 | 重要资料自动化防挂图，配合配额软上限防失控 |

---

## 2. 技术架构总览

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                         UI 层（Vault / SidePanel / Options）            │
│  ┌──────────────────────┐  ┌────────────────────┐  ┌─────────────────┐ │
│  │ MarkdownRenderer     │  │ Vault / MultiFloor │  │ SettingsCenter  │ │
│  │  SmartImage          │  │ SnapshotViewer     │  │  · 留档策略配置  │ │
│  │  (本地Blob优先渲染)   │  │  (整帖留图按钮/进度) │  │  · 占用统计+排行 │ │
│  └──────────┬───────────┘  └─────────┬──────────┘  └────────┬────────┘ │
│             │ useBookmarkMediaUrls   │ sendMessage          │          │
└─────────────┼────────────────────────┼──────────────────────┼──────────┘
              ▼                        ▼                      ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                  Background Service Worker + Core Media                 │
│  src/core/media/                                                        │
│   ├─ url-extract.ts   提取帖子有效图片 URL（过滤头像/表情/非法协议）       │
│   ├─ compress.ts      OffscreenCanvas WebP 缩放压缩 + 动图/负优化保护     │
│   ├─ hash.ts          SHA-256 内容寻址哈希（Web Crypto）                 │
│   ├─ archiver.ts      受控并发抓取（并发≤2、限速、429熔断、AbortSignal）  │
│   └─ repository.ts    Dexie 事务读写、引用计数 GC、Top 占用排行榜         │
├─────────────────────────────────────────────────────────────────────────┤
│                    IndexedDB (Dexie v8: dokeep_db)                      │
│   [热表] bookmarks       (+ 可选计数 archivedImageCount / Bytes)         │
│   [冷表] snapshots       (文字快照，完全隔离，不混存图片)                  │
│   [冷表] mediaAssets     (PK: sha256 hash, 存去重后的 Uint8Array 字节)    │
│   [索引] bookmarkMedia   (bookmarkId ↔ normalizedUrl ↔ assetHash 映射)   │
├─────────────────────────────────────────────────────────────────────────┤
│               Cloud Sync (WebDAV 增量扩展；Gist 保持纯元数据)             │
│   /dokeep/backup.json         (+ mediaManifestDigest)                   │
│   /dokeep/backup.media.json   (存活书签的图片映射清单)                    │
│   /dokeep/media/<hash>.<ext>  (内容寻址不可变文件，HEAD/清单跳过已存在)    │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 3. 数据模型与 Dexie v8 Schema 设计

### 3.1 新增类型定义（`src/types/index.ts`）

在 `src/types/index.ts` 中新增以下类型并扩展相关接口：

```ts
export type MediaAutoArchiveMode = 'off' | 'starred' | 'folders' | 'starred-and-folders';
export type MediaQualityPreset = 'compact' | 'balanced' | 'high';
export type MediaMimeType = 'image/webp' | 'image/png' | 'image/jpeg' | 'image/gif';

export interface MediaArchiveConfig {
  /** 自动留档策略（默认 'off'，仅手动留存） */
  autoMode: MediaAutoArchiveMode;
  /** 当 autoMode 包含 'folders' 时生效的目标分类 ID 列表 */
  autoFolderIds: string[];
  /** 压缩质量预设：compact(1280/0.75) | balanced(1600/0.82) | high(2048/0.90) */
  qualityPreset: MediaQualityPreset;
  /** 单帖最多自动/一键留档张数（默认 20，上限 50） */
  maxImagesPerPost: number;
  /** 本地离线图片总占用软上限（MB，默认 200）；超限时暂停自动留档并提示清理 */
  softQuotaMb: number;
}

/** 独立冷表：mediaAssets（SHA-256 内容寻址去重二进制存储） */
export interface MediaAssetRecord {
  /** 最终存储字节的 SHA-256 小写十六进制（64 位） */
  hash: string;
  mimeType: MediaMimeType;
  /**
   * 重要：使用 Uint8Array 而非 Blob 存储！
   * 原因：与现有 snapshots.compressed 保持一致，在 Chrome/Firefox IndexedDB 及
   * Vitest fake-indexeddb (happy-dom) 环境下 100% 稳定可克隆；UI 层按需构造 Blob URL。
   */
  bytes: Uint8Array;
  sizeBytes: number;
  originalSizeBytes: number;
  width: number;
  height: number;
  /** 动图（多帧 GIF / 动画 WebP）标记，转码器不压扁为静帧 */
  animated?: boolean;
  createdAt: number;
  lastAccessedAt: number;
}

/** 关联映射表：bookmarkMedia（收藏 ↔ 规范化图片 URL ↔ 内容哈希） */
export interface BookmarkMediaRecord {
  /** 复合主键：`${bookmarkId}::${urlHash}`（urlHash 为 normalizedUrl 的短稳定哈希） */
  id: string;
  bookmarkId: string;
  /** 正文里记录的原始地址（优先 lightbox 原图 origUrl） */
  originalUrl: string;
  /** 规范化后的匹配键（去除 hash、标准化协议主机小写，用于渲染期稳定命中） */
  normalizedUrl: string;
  /** 关联 mediaAssets.hash（status === 'failed' 时为空字符串） */
  assetHash: string;
  /** 图片在正文中的顺序索引（0-based） */
  order: number;
  status: 'saved' | 'failed';
  error?: string;
  createdAt: number;
  updatedAt: number;
}
```

### 3.2 扩展既有接口（全部保持可选字段，严格向后兼容）

1. **`BookmarkRecord`**（`src/types/index.ts`）：
   ```ts
   archivedImageCount?: number; // 该收藏已成功离线留档的去重图片张数
   archivedImageBytes?: number; // 该收藏引用的离线图片总字节数（估算展示用）
   ```
   > 注意：`computePayloadContentDigest`（`src/core/sync/coordinator.ts`）必须**忽略** `archivedImageCount` 与 `archivedImageBytes`（如同忽略 `hasSnapshot` / `snapshotSizeBytes` 一样），防止本机图片缓存统计变动引发主元数据无意义重推！

2. **`SyncConfig`**（`src/types/index.ts`）：
   ```ts
   /** 仅 WebDAV 生效：是否开启离线留档图片内容寻址增量同步（默认 false） */
   syncMedia?: boolean;
   /** 本机最近一次成功同步的媒体清单摘要（脱敏导出时清除） */
   lastMediaManifestDigest?: string;
   ```

3. **`AppSettings` 与 `DEFAULT_SETTINGS`**（`src/types/index.ts` & `src/core/settings/store.ts`）：
   ```ts
   media: MediaArchiveConfig;
   // DEFAULT_SETTINGS.media:
   media: {
     autoMode: 'off',
     autoFolderIds: [],
     qualityPreset: 'balanced',
     maxImagesPerPost: 20,
     softQuotaMb: 200,
   }
   ```
   - 在 `src/core/settings/store.ts` 中：
     - 扩展 `SettingsPatch` 支持 `media?: Partial<MediaArchiveConfig>`；
     - 在 `mergeSettings` 中新增 `normalizeMediaConfig(...)` 校验范围（`maxImagesPerPost` 钳制 `1..50`，`softQuotaMb` 钳制 `20..2048`）；
     - 在 `sanitizeSettingsForExport` 中新增 `delete copy.sync.lastMediaManifestDigest;`。

4. **`StorageStats`**（`src/types/index.ts` & `src/core/db/repository.ts`）：
   ```ts
   mediaAssetCount: number;        // 去重后独立图片资产数
   mediaMappingCount: number;      // 有效书签图片引用数
   mediaTotalBytes: number;        // 去重后实际占用总字节数
   mediaOriginalTotalBytes: number;// 压缩前总字节数（用于展示“已压缩节省 XX%”）
   ```

### 3.3 Dexie v8 增量升级（`src/core/db/index.ts`）

当前库版本为 `v7`（`aiReviewBatches`）。在 `VaultDatabase` 中新增：

```ts
mediaAssets!: EntityTable<MediaAssetRecord, 'hash'>;
bookmarkMedia!: EntityTable<BookmarkMediaRecord, 'id'>;

// v8：仅新增离线图片内容寻址冷表与书签图片映射表（不迁移既有表，升级不联网）
this.version(8).stores({
  mediaAssets: 'hash, createdAt, lastAccessedAt, sizeBytes',
  bookmarkMedia: 'id, bookmarkId, assetHash, [bookmarkId+normalizedUrl], createdAt',
});
```

**变更钩子规则**：
- `mediaAssets` **不挂载** `notifyLocalSyncMutation`（避免更新 `lastAccessedAt` 或 GC 时触发无效云同步）。
- `bookmarkMedia` 挂载 `creating` / `deleting` 钩子通知 `notifyLocalSyncMutation('media:change')`（当且仅当写操作未被 `withSuppressedSyncMutation` 静默包裹时生效）。

---

## 4. 图片抓取、压缩转码与去重管道（`src/core/media/`）

新建独立模块目录 `src/core/media/`，遵循纯函数 + 可注入依赖设计（方便 Vitest 在无真实 Canvas 环境下完备单测）：

### 4.1 URL 提取与过滤（`src/core/media/url-extract.ts`）

- **`normalizeMediaUrl(rawUrl: string): string | null`**：
  - 仅接受 `http:` / `https:`；拒绝 `data:`、`blob:`、`file:`、`javascript:` 等协议；
  - 清除 URL `#fragment`；标准化 `protocol` 与 `hostname` 小写；保留完整 `pathname` 与 `search`（图床签名参数不可丢弃！）。
- **`isNoiseForumImageUrl(url: string, alt?: string): boolean`**（默认过滤噪声图）：
  - Discourse 头像：`/user_avatar/`、`/letter_avatar_proxy/`
  - Discourse 表情：`/images/emoji/`、`/uploads/default/original/.*emoji`
  - 明显跟踪像素 / badge：`.svg` 徽章（仅按需保留，默认跳过外部 SVG 防止 XSS/装饰图污染；若确实需要，禁止用 `<img>` 以外的方式渲染且绝不内联注入 DOM）
- **`extractArchivableImageUrls(input: { markdown: string; structuredBlocks?: StructuredBlock[] }): Array<{ url: string; normalizedUrl: string; alt: string; fallbackUrl?: string }>`**：
  - 同时兼容标准 Markdown 图片 `![alt](src)`、嵌套原图链接 `[![alt](thumb)](origUrl)` 以及 `StructuredBlock` 里的 `image` 节点；
  - 遇到 `[![alt](thumb)](origUrl)` 且 `origUrl` 指向有效图片（如 `/uploads/default/original/...` 或常见图片后缀）时，**优先抓取 `origUrl`**，并同时记录 `thumb` 作为渲染期别名匹配键，确保无论 `SmartImage` 传 `origUrl` 还是 `src` 都能命中本地缓存！
  - 按出现顺序去重返回。

### 4.2 压缩与转码管道（`src/core/media/compress.ts`）

预设参数常量：

| 预设 | `maxDimension`（长边上限） | `quality`（WebP 质量） | 适用说明 |
| --- | --- | --- | --- |
| `compact` | `1280 px` | `0.75` | 极致省空间，适合纯截屏存档 |
| `balanced`（默认） | `1600 px` | `0.82` | 清晰度与体积最佳平衡，文字截图锐利 |
| `high` | `2048 px` | `0.90` | 高清长图、复杂架构图细节保留 |

硬性限制常量（`MEDIA_LIMITS`）：
- `maxInputBytes = 8 * 1024 * 1024`（8 MB，与现有 `fetchImageProxy` 一致）
- `maxStoredBytes = 2 * 1024 * 1024`（2 MB，单张压缩后上限；超限时降质重试一次 `quality = 0.65`，仍超限则报错跳过）
- `maxAnimatedBytes = 3 * 1024 * 1024`（3 MB，动图直存上限）
- `minUsefulPixels = 49`（宽 ≤ 48 且高 ≤ 48 的极小装饰图在“整帖/自动留档”时跳过；用户手动点单图“离线留存”时允许强制保存）

**转码流程**：
1. 魔数识别真实文件头（不盲信 `Content-Type`）：识别 PNG / JPEG / WebP / GIF；非支持图片格式直接拒绝（杜绝把 HTML 错误页/Cloudflare 拦截页误存为图片！）。
2. **动图检测**：
   - GIF：扫描图形控制扩展块 `0x21 0xF9` 出现次数 `>= 2` 即判定为多帧动图；
   - WebP：检查 RIFF header 后是否含 `VP8X` 动画标志位或 `ANIM` chunk；
   - 动图跳过 Canvas 重绘，体积 `<= maxAnimatedBytes` 时原样保留并设 `animated: true`。
3. **静图缩放与 WebP 编码**：
   - 使用 `createImageBitmap(new Blob([rawBytes], { type }))` 解码获取 `width` / `height`；
   - 计算等比目标尺寸（仅缩小不放大：`scale = Math.min(1, maxDimension / Math.max(width, height))`）；
   - 创建 `new OffscreenCanvas(targetW, targetH)` 绘制后调用 `canvas.convertToBlob({ type: 'image/webp', quality })`；
   - **防负优化保护**：若未发生缩放（`scale === 1`）且 `webpBytes.byteLength >= rawBytes.byteLength * 0.98`，保留原格式更小字节；
   - **释放位图**：`finally { bitmap.close(); }` 防止 Service Worker 内存暴涨！
4. **可测试性**：导出 `transcodeImageBytes(rawBytes, mimeHint, options, transcoderOverride?)`，单元测试可注入轻量 mock transcoder 验证全部分支。

### 4.3 SHA-256 内容寻址（`src/core/media/hash.ts`）

```ts
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
```
> 同一张图被多个楼层或多次收藏引用时，计算得到完全相同的 `hash`，`mediaAssets` 中仅存 **1 份字节**，`bookmarkMedia` 中各存一条轻索引（约 150 B）。

### 4.4 抓取编排器（`src/core/media/archiver.ts`）

- **安全抓取（复用现有同源/带凭证逻辑，防 SSRF 与防风控）**：
  - 仅允许 `http:` / `https:`；
  - 请求超时 `15_000 ms`（`AbortController` + `AbortSignal` 级联中止）；
  - 仅当目标 URL 属于已配置的 `allowedDomains`（默认 `linux.do` 及其子域）或 `nativeSync.baseOrigin` 同源时携带 `credentials: 'include'`；第三方外部图床使用 `credentials: 'omit'`（防止泄露无关 cookie！）；
  - 响应检查：
    - 若 `res.status === 429` 或存在 `cf-mitigated` 响应头 → 立即终止整批并返回 `rateLimited: true`，不继续撞墙；
    - 校验 `Content-Length` 与流式/缓冲读取不超过 `maxInputBytes`；
    - 校验响应体魔数必须为真实图片，防止登录跳转 HTML 被误存。
- **并发与节流**：
  - 单帖批量留档：最大并发 `2`，每次抓取间隔 `>= 250 ms`；
  - **幂等跳过**：抓取前先查 `bookmarkMedia`，该 URL 已处于 `status === 'saved'` 且对应 `mediaAssets` 存在时直接跳过（计入 `reused`），绝不重复下载！
  - **软配额守卫**：自动留档（`trigger === 'auto'`）执行前检查 `stats.mediaTotalBytes >= settings.media.softQuotaMb * 1024 * 1024`，若已达上限则静默跳过并记录提示原因；手动点击留档（`trigger === 'manual'`）允许继续，并在结果中温和提示已超配额建议清理。

### 4.5 媒体仓库与垃圾回收（`src/core/media/repository.ts`）

必须提供以下原子化方法（均接受可选 `db: VaultDatabase = vaultDb` 以便测试隔离）：

1. `saveArchivedMediaForBookmark(params)`：单事务写入 `mediaAssets`（若 `hash` 已存在则复用并刷新 `lastAccessedAt`）+ `bookmarkMedia`，并重算更新热表 `bookmarks` 的 `archivedImageCount` / `archivedImageBytes`。
2. `getBookmarkMediaMap(bookmarkId, db?)` / `getBookmarksMediaMap(bookmarkIds[], db?)`：一次性拉取当前阅读帖子所需的所有已留档 `BookmarkMediaRecord` 及其对应的 `MediaAssetRecord`（同时刷新 `lastAccessedAt`）。
3. `removeMediaForBookmark(bookmarkId, normalizedUrl?, db?)`：
   - 若传 `normalizedUrl`：仅删除单图映射；否则删除该收藏全部图片映射；
   - 在同一事务内检查受影响的 `assetHash` 是否仍有其他 `bookmarkMedia` 引用，**引用计数归零时立即删除 `mediaAssets`**；
   - 同步刷新热表 `archivedImageCount` / `archivedImageBytes`。
4. `clearAllArchivedMedia(db?)`：清空 `bookmarkMedia` 与 `mediaAssets`，并将全部 `bookmarks` 的 `archivedImageCount = 0`、`archivedImageBytes = 0`（不影响收藏、文字快照、批注、AI 摘要）。
5. `gcOrphanMediaAssets(db?)`：扫描并清理两类孤儿：
   - 指向已永久删除书签的 `bookmarkMedia` 行（注意：**保留回收站 `deletedAt != null` 书签的映射**，确保回收站恢复时不丢图！）；
   - 无任何 `bookmarkMedia` 引用的 `mediaAssets` 资产；
   - 返回 `{ removedMappings, removedAssets, freedBytes }`。
6. `getTopMediaConsumers(limit = 10, db?)`：按原帖/收藏汇总返回占用排行（`bookmarkId`, `topicId`, `postNumber`, `title`, `imageCount`, `totalBytes`），供设置页治理排行榜使用。
7. **与现有删除链路联动（`src/core/db/repository.ts`）**：
   - 在 `hardDeleteBookmark` / `hardDeleteBookmarks` / `emptyTrash`（永久删除时）调用 `removeMediaForBookmark` 联动清理，防止永久删帖后留下图片垃圾；
   - 在 `softDeleteBookmark`（移入回收站）时**保留**图片映射与资产，恢复时即刻可用。

---

## 5. 后台消息协议与自动留档调度

### 5.1 扩展 `src/core/messaging/protocol.ts`

新增消息接口与 `ProtocolMap` 定义：

```ts
export interface ArchiveImagesResult {
  ok: boolean;
  bookmarkId: string;
  totalFound: number;
  saved: number;
  reused: number;
  skipped: number;
  failed: number;
  totalBytes: number;
  rateLimited?: boolean;
  quotaExceeded?: boolean;
  errors: string[];
}

// ProtocolMap 新增：
archiveBookmarkImages(data: {
  bookmarkId: string;
  urls?: string[]; // 省略则自动从该收藏快照提取全部可留档图片
  trigger?: 'manual' | 'auto';
  forceRetry?: boolean;
}): ArchiveImagesResult;

removeBookmarkMedia(data: {
  bookmarkId: string;
  normalizedUrl?: string; // 省略则清理该收藏全部图片
}): { ok: boolean; removedMappings: number; freedAssets: number; freedBytes: number };

clearAllMediaAssets(): { ok: boolean; freedAssets: number; freedBytes: number };

gcOrphanMedia(): { ok: boolean; removedMappings: number; removedAssets: number; freedBytes: number };
```

### 5.2 后台调度器（`src/entrypoints/background/media-worker.ts` + `handlers.ts`）

- 维护进程内去重 `inFlightByBookmarkId: Map<string, Promise<ArchiveImagesResult>>`：同一书签并发重复点击留图时复用同一 Promise，不重复抓图。
- **自动留档触发点**（严格非阻塞 `void maybeAutoArchiveBookmarkMedia(bookmarkId)`）：
  1. `saveBookmark` 完成后，若新收藏满足 `media.autoMode`（如命中指定分类）；
  2. UI 层触发星标切换（`starred: false → true`）或分类变更（进入命中目录）时，由 UI 或统一 repository/background helper 异步发送 `archiveBookmarkImages({ bookmarkId, trigger: 'auto' })`；
  3. 若 `navigator.onLine === false` 或 `settings.showSnapshotImages === false`（用户开启无图模式时默认不自动偷抓图片），自动留档静默跳过。

---

## 6. 阅读器本地优先渲染与 UX 交互

### 6.1 ObjectURL 生命周期管理 Hook（`src/ui/hooks/useBookmarkMedia.ts`）

```ts
export interface LocalMediaView {
  assetHash: string;
  objectUrl: string;
  mimeType: MediaMimeType;
  sizeBytes: number;
  originalSizeBytes: number;
  width: number;
  height: number;
  animated?: boolean;
}
```

核心要求：
- 接收 `bookmarkIds: string[]` 与可选刷新版本号 `revision`；
- 查询 `getBookmarksMediaMap(bookmarkIds)`，为每条已留档映射通过 `URL.createObjectURL(new Blob([asset.bytes], { type: asset.mimeType }))` 生成临时展示地址；
- 返回：
  - `mediaByUrl: Map<string, LocalMediaView>`（key 为 `normalizedUrl`）
  - `stats: { savedCount: number; totalBytes: number }`
  - `refresh: () => void`
- **严格防内存泄漏**：在 `useEffect` cleanup 中对本轮创建的每一个 `objectUrl` 调用 `URL.revokeObjectURL(url)`（注意：不要在仍在渲染中的同一对象上提前 revoke，按 effect 批次成对创建与回收）。

### 6.2 升级 `MarkdownRenderer.tsx` → `SmartImage`

为 `MarkdownRendererProps` 新增可选属性（默认 undefined，零破坏既有调用方）：
- `localMediaMap?: Map<string, LocalMediaView>`
- `onArchiveImage?: (url: string) => Promise<void>`
- `onRemoveArchivedImage?: (normalizedUrl: string) => Promise<void>`
- `archivingUrls?: ReadonlySet<string>`

**`SmartImage` 渲染优先级与状态机**：
1. 计算 `normOrig = normalizeMediaUrl(targetUrl)` 与 `normSrc = normalizeMediaUrl(src)`，优先查 `localMedia = localMediaMap?.get(normOrig) ?? localMediaMap?.get(normSrc)`。
2. **命中本地留档（最高优先级）**：
   - 若 `hideImages === true`（无图模式）：显示紧凑离线安全芯片「已离线留档（84 KB）· 点击展开（零外联）」，用户点一下即可在本地展开，**全程零外网请求**！
   - 若 `hideImages === false`：直接使用 `localMedia.objectUrl` 渲染 `<img>`，**零外网请求**（即使断网或原图 404/防盗链也瞬时展示！）；
   - 右上角轻量半透明角标（悬停或常驻极简绿点）：`已留档`，点击灯箱放大后在灯箱底部信息栏展示：`本地离线留档 · WebP 1600×900 · 84 KB（原图 620 KB，节省 86%）` + 「移除本地留档」按钮。
3. **未命中本地留档**：
   - `hideImages === true`：保持现有无图占位条（零外联，不改行为）；
   - `hideImages === false`：沿用现有直连 + `fetchImageProxy` 加载；
   - 图片悬停右上角 & 灯箱工具栏提供轻量按钮「离线留存」（点击调用 `onArchiveImage(targetUrl)`，加载态显示 spinner，完成后瞬间切为本地留档并弹出轻量提示）。
   - 注意按钮布局：不要把内部 `<button>` 嵌套在点击放大的 `<button>` 里面（违反 HTML 交互嵌套规范！应将外层改为 `<div className="group relative ...">`，图片本体按钮与右上角操作按钮作为兄弟元素绝对定位）。

### 6.3 集成到阅读器与列表卡片

1. **大屏阅读区（`src/entrypoints/vault/App.tsx` + `src/ui/components/MultiFloorReader.tsx`）**：
   - 当正文检测到图片（`extractArchivableImageUrls` 长度 `> 0`）时，在阅读顶栏（或每楼层工具栏）展示「离线留图」操作按钮：
     - `0/N`：`留存图片 (0/N)` → 点击一键抓取整帖图片
     - `m/N`（`0 < m < N`）：`补存图片 (m/N)`
     - `N/N`：`已留图 (N/N · 320 KB)`（悬停/点击菜单可选择「释放本文图片」或「重新校验」）
   - 留档进行中展示禁用态 + spinner，完成后 toast 提示结果（如「已离线留存 4 张图片（共 312 KB，去重复用 1 张）」；遇 429 或部分失败清晰提示）。
2. **侧边栏阅读器（`src/ui/components/SnapshotViewer.tsx`）**：
   - 复用同一个 `useBookmarkMedia` Hook 与紧凑「留图」微按钮，保证侧边栏与大屏体验一致。
3. **列表卡片（`src/ui/components/BookmarkCard.tsx`）**：
   - 当 `(bookmark.archivedImageCount ?? 0) > 0` 时，在元数据行展示极简徽标（小图片图标 + `archivedImageCount`，tooltip 显示「已离线留存 N 张图片」），不增加卡片高度。

---

## 7. 设置中心：分级策略与存储空间治理

### 7.1 「阅读与收藏」页（`SettingsCenter.tsx` → `reading` tab）

新增紧凑设置卡片 **「离线图片分级留档」**（`data-testid="settings-media-archive-card"`）：
- **自动留档策略**（4 选 1 紧凑分段/单选卡）：
  - `仅手动留存（默认）`
  - `加星标时自动留图（推荐）`
  - `指定分类自动留图`
  - `星标 + 指定分类`
- **目标分类多选芯片**（仅当策略含 `folders` 时展开，从 `folders` 动态渲染）。
- **画质与体积上限**（一行双列紧凑下拉）：
  - 压缩画质预设：`省空间（1280px）` / `均衡推荐（1600px）` / `高清晰（2048px）`
  - 本地配额软上限：`100 MB` / `200 MB（默认）` / `500 MB` / `1 GB`
- 配额提醒文案清晰标注：「仅影响自动留档；手动单图留存始终可用。相同图片自动 SHA-256 去重，绝不重复占用空间。」

### 7.2 「数据与备份」页（`SettingsCenter.tsx` → `sync` tab）

严格保持用户确认过的模块顺序：**本地冷热存储统计置顶 → 云同步 → 合并冲突 → 开放导入导出**。

1. **升级置顶「本地冷热存储占用统计」卡片**：
   - 网格由 3 列升级为 `sm:grid-cols-2 lg:grid-cols-4` 4 卡片：
     1. 热表元数据
     2. 冷表 gzip 文字快照
     3. **冷表离线图片留档**（展示 `formatBytes(stats.mediaTotalBytes)`，副文：`{mediaAssetCount} 张独立图片 · 已压缩节省 {pct}%`）
     4. 平均单篇快照大小
   - 在该卡片下方增加可折叠子区块 **「图片占用治理与释放」**（默认收起或有图片时提供展开按钮，避免设置页过长！）：
     - 展示 **Top 10 图片占用帖子排行**（帖子标题、留图张数、占用体积、单帖「释放图片」按钮 — 点击只删图片，完整保留收藏与文字快照）；
     - 底部操作按钮：**「清理孤儿缓存（GC）」**、**「清空全部离线图片」**（带二次确认条，明确提示“保留全部收藏与文字快照”）。

2. **升级 `CloudSyncPanel.tsx`（仅 WebDAV 生效）**：
   - 在「同时同步离线正文快照」下方新增复选开关：
     - `同时增量同步离线留档图片（WebDAV 内容寻址去重，默认关闭）`
     - 显示当前可同步张数与体积徽标（如 `当前 12 张 · 1.4 MB`）；
     - 当 provider 为 `gist` 时不显示该开关或置灰说明「GitHub Gist 仅适合轻量元数据，不建议存放二进制图片，如需跨设备同步图片请使用 WebDAV」。

---

## 8. WebDAV 不可变增量媒体同步与导出边界

### 8.1 远端路径规范（`src/core/sync/presets.ts`）

基于主备份路径 `webdavPath`（默认 `/dokeep/backup.json`）派生：
- 伴生媒体清单：`deriveWebdavMediaManifestPath('/dokeep/backup.json')` → **`/dokeep/backup.media.json`**
- 不可变媒体目录：`deriveWebdavMediaDirPath('/dokeep/backup.json')` → **`/dokeep/media`**
- 单个资产路径：`/dokeep/media/<hash>.<ext>`（`<ext>` 由 `mimeType` 映射：`webp` / `png` / `jpg` / `gif`）

### 8.2 媒体清单结构（`src/core/sync/media-sync.ts`）

```ts
export interface MediaManifestAssetMeta {
  hash: string;
  mimeType: MediaMimeType;
  sizeBytes: number;
  originalSizeBytes: number;
  width: number;
  height: number;
  animated?: boolean;
}

export interface MediaManifestMapping {
  bookmarkId: string;
  originalUrl: string;
  normalizedUrl: string;
  assetHash: string;
  order: number;
  createdAt: number;
}

export interface MediaSyncManifest {
  version: 1;
  exportedAt: number;
  digest: string;
  assets: MediaManifestAssetMeta[];
  mappings: MediaManifestMapping[];
}
```

### 8.3 不可变内容寻址增量协议（`adapter.ts` + `coordinator.ts`）

在 `SyncAdapter` 接口增加可选方法（**完全兼容现有测试 Mock Adapter**）：
- `pullMediaManifest?(): Promise<MediaSyncManifest | null>`
- `pushMediaManifest?(manifest: MediaSyncManifest): Promise<void>`
- `hasMediaAsset?(hash: string, ext: string): Promise<boolean>`（`HEAD /dokeep/media/<hash>.<ext>`）
- `pullMediaAsset?(hash: string, ext: string): Promise<Uint8Array | null>`（`GET`）
- `pushMediaAsset?(hash: string, ext: string, bytes: Uint8Array, mimeType: string): Promise<void>`（`PUT`，遇 404/409 自动逐级 `MKCOL`）

**执行规则（集成在 `executeSmartCloudSync`，仅当 `provider === 'webdav' && syncMedia === true`）**：
1. **Pull 阶段**：
   - 当远端 `payload.mediaManifestDigest` 存在且与本机 `computeLocalMediaDigest(db).digest` 不同时，拉取 `backup.media.json`；
   - 过滤掉已被本地 `tombstones` 删除或早于 `purgedBefore` 的书签映射（**绝不复活已删帖的图片**）；
   - 仅对本机 `mediaAssets` 中**缺失的 `assetHash`** 发起 `GET`（并发 ≤ 2）；
   - **完整性校验**：下载字节后重算 `sha256Hex(bytes)`，必须严格等于 `hash` 才写入 `mediaAssets`，防止网盘截断/损坏脏数据落库！
   - 合并映射后在 `withSuppressedSyncMutation` 内更新热表 `archivedImageCount`/`archivedImageBytes`。
2. **Push 阶段**：
   - 计算本地 `computeLocalMediaDigest(db)`；若与远端 `mediaManifestDigest` 一致，**零上传直接跳过**；
   - 需要上传时，先合并远端清单中已声明的 `remoteAssetHashes` 集合，对差集中的每个 `hash`：先查 `remoteAssetHashes.has(hash)` 或 `HEAD` 探测，**已存在直接跳过，仅 `PUT` 真正缺失的新资产**；
   - 全部新资产上传成功后再 `PUT /dokeep/backup.media.json`，并把 `mediaManifestDigest` 写入主 `backup.json`；
   - **单张失败隔离**：若单张媒体上传/下载失败，记录警告但不破坏主元数据与文字快照同步事务。

### 8.4 本地导出与导入边界

- `导出 JSON（轻量元数据）`、`导出 JSON（含压缩快照）`、`导出 CSV`、`导出 Obsidian Markdown` 均**不包含图片二进制**，保证大收藏库导出依旧秒级完成且不爆内存。
- `VaultBackupPayload` 仅新增可选轻量字段 `mediaManifestDigest?: string`（约 40 字节）。

---

## 9. 推荐分步实施顺序

建议按以下 4 个里程碑依次落地，每完成一个里程碑即跑对应单测确保绿灯：

1. **里程碑 3A — 数据层与媒体管道**
   - `src/types/index.ts`、`src/core/settings/store.ts`、`src/core/db/index.ts`（Dexie v8）
   - `src/core/media/url-extract.ts`、`hash.ts`、`compress.ts`、`repository.ts`、`archiver.ts`
   - 联动 `src/core/db/repository.ts` 的 `getStorageStats` 与永久删除清理
   - 单元测试：`tests/unit/media-url-extract.test.ts`、`tests/unit/media-compress.test.ts`、`tests/integration/media-repository.test.ts`

2. **里程碑 3B — 后台调度与阅读器无缝体验**
   - `src/core/messaging/protocol.ts`、`src/entrypoints/background/media-worker.ts`、`handlers.ts`
   - `src/ui/hooks/useBookmarkMedia.ts`
   - `src/ui/components/MarkdownRenderer.tsx`（`SmartImage` 本地优先 + 单图留档/移除 + 无图模式离线安全展开）
   - `src/entrypoints/vault/App.tsx`、`src/ui/components/MultiFloorReader.tsx`、`src/ui/components/SnapshotViewer.tsx`、`src/ui/components/BookmarkCard.tsx`
   - 组件测试：`tests/components/SmartImageMedia.test.tsx`

3. **里程碑 3C — 设置治理与 WebDAV 不可变增量同步**
   - `src/ui/components/SettingsCenter.tsx`（策略卡片 + 4 格统计 + Top 10 占用排行 + GC/清空）
   - `src/ui/components/CloudSyncPanel.tsx`（WebDAV 图片同步开关与 Gist 提示）
   - `src/core/sync/presets.ts`、`src/core/sync/media-sync.ts`、`src/core/sync/adapter.ts`、`src/core/sync/coordinator.ts`
   - 集成测试：`tests/integration/media-sync.test.ts`（含增量跳过已上传哈希、SHA-256 损坏拒绝、墓碑防复活）

4. **里程碑 3D — 真实扩展 E2E 回归与全门禁验收**
   - 新增 `tests/e2e/stage3-offline-images.spec.ts`，在真实 Chromium 扩展环境下覆盖以下端到端场景：
     1. 收藏含图帖子 → 点击「留存图片」→ 切换为已留档徽标；
     2. **模拟原图 URL 返回 404 / 断网**：重新打开帖子，本地留档图片依然清晰完整渲染（验证 `src` 为 `blob:` 且 `naturalWidth > 0`）；
     3. **无图模式零外联**：开启无图模式，确认未留档图不发外网请求，已留档图点击本地安全展开且不发外网请求；
     4. **星标自动留档**：开启「加星标自动留图」，给新帖点星标，自动后台落盘图片；
     5. **空间治理与释放**：进入设置「数据与备份」查看图片占用统计与 Top 排行，单帖释放图片后保留文字快照，永久删除后自动 GC 无孤儿资产；
     6. **WebDAV 不可变增量同步**：本地 mock WebDAV 服务器验证 `PUT /dokeep/media/<hash>.webp`、重复同步跳过已上传哈希、第二设备清空本地后拉取恢复图片并渲染成功。

---

## 10. 交付验收门禁（全部必须绿灯）

在隔离工作树 `<隔离工作树目录>` 中执行以下全部检查，零失败方可交付验收：

```powershell
Set-Location '<隔离工作树目录>'

# 1. 类型检查（0 errors）
pnpm typecheck; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# 2. Biome 静态检查（0 errors）
pnpm exec biome lint src tests; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# 3. LF 换行检查（必须无输出）
git ls-files --eol src tests | Select-String 'i/crlf'

# 4. 全量单元与集成测试（Vitest）
pnpm test; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# 5. Chrome MV3 & Firefox MV2 双端构建 + content.js 体积硬门禁（< 30,720 B）
pnpm build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
pnpm build:firefox; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$len = (Get-Item '.output\chrome-mv3\content-scripts\content.js').Length
Write-Output "content.js = $len bytes (limit 30720)"
if ($len -ge 30720) { throw "content.js exceeded 30 KB gate!" }

# 6. 全量 Playwright 真实扩展 E2E 回归
pnpm exec playwright test; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

---

## 11. 给 Gemini 氦的开场接手提示词（可直接复制）

> 请先阅读 `docs/stage3-offline-images.md`，严格按照文档第 0 节红线与第 1–10 节架构规范，在隔离工作树 `<隔离工作树目录>` 中基于 `11c890a` 创建分支 `feat/stage3-offline-images` 完成 DoKeep 阶段三「离线图片按需分级留档系统」的完整实现。
> 要求：
> 1. 严禁修改主工作树 `<主工作树根目录>` 及其 `.output\chrome-mv3`，严禁打 tag 或发版；
> 2. 严禁往 `src/entrypoints/content/*` 新增代码，确保 `content.js` 严格小于 `30,720 B`；
> 3. 按里程碑 3A → 3B → 3C → 3D 推进，并跑通第 10 节全部门禁（`tsc`、`biome`、LF、全量 Vitest、Chrome+Firefox 双端构建、全量 Playwright E2E，含新增的 `stage3-offline-images.spec.ts`）；
> 4. 完成后汇报改动清单、测试结果、`content.js` 字节数以及待验收亮点，等待我确认是否打开独立浏览器体验。
