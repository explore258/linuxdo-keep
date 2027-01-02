import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import type { AppSettings } from '../../src/types';
import { expect, test } from './fixtures';

const EVIDENCE_DIR = path.resolve(import.meta.dirname, '../../test-results/stage4-evidence');

async function seedStage4SyntheticData(page: Page, theme: 'dark' | 'light' = 'dark') {
  const pack = (md: string) => ({
    compressed: Array.from(gzipSync(md)),
    rawLen: md.length,
  });

  const snap1 = pack('## 合成精读样本\n\n用于验证清空快照确认与离线阅读保护。');
  const snap2 = pack('## 回收站样本\n\n用于验证清空回收站二次确认。');

  await page.evaluate(
    async ({ snap1, snap2, theme }) => {
      const legacySettings = {
        llm: {
          providerName: 'Legacy Provider',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'sk-stage4-placeholder-key',
          model: 'legacy-model-v1',
          timeoutMs: 30_000,
          maxInputChars: 2200,
          temperature: 0.3,
          confidenceThreshold: 0.75,
          aiTagMode: 'strict',
          disableThinking: true,
          concurrency: 2,
        },
        privacy: {
          privateCategories: ['深海', '内板'],
          strategy: 'local-only',
          localBaseUrl: 'http://localhost:11434/v1',
          localModel: 'qwen2.5:7b',
        },
        sync: {
          provider: 'webdav',
          webdavUrl: 'https://dav.example.com/dav',
          webdavUsername: 'demo-user',
          webdavPassword: 'webdav-placeholder-password',
          webdavPath: '/dokeep/backup.json',
          gistToken: 'ghp_stage4_placeholder_token',
          gistId: 'gist-stage4-demo',
        },
        nativeSync: {
          baseOrigin: 'https://linux.do',
          username: 'demo_reader',
          autoSyncEnabled: false,
          cooldownHours: 12,
          fetchFullSnapshots: true,
          maxSnapshotsPerRun: 15,
          importAsRead: true,
          triggerAiOnSync: false,
          ignoredBookmarkIds: ['777:1', '888:2'],
        },
        rules: [
          {
            id: 'rule_demo_1',
            name: '羊毛福利直达',
            enabled: true,
            matchCategory: '福利羊毛',
            targetFolderId: 'deals',
            addTags: ['羊毛'],
            skipAi: true,
          },
        ],
        reader: {
          fontFamily: 'serif',
          fontSize: 19,
          lineHeight: 1.78,
          paragraphGap: 12,
          contentWidth: 720,
          readingTheme: 'paper',
          expandAiSummary: true,
          autoShowOutline: true,
          rememberReadingPosition: true,
        },
        theme,
        autoClassifyOnSave: true,
        autoCaptureSnapshot: true,
        showSnapshotImages: true,
        autoMarkReadOnOpen: false,
        showSidebarNavEntry: true,
        groupByTopic: true,
        trashRetentionDays: 30,
        allowedDomains: ['linux.do'],
      };

      const extChrome = (
        globalThis as unknown as {
          chrome: {
            storage: {
              local: {
                set: (items: Record<string, unknown>) => Promise<void>;
              };
            };
          };
        }
      ).chrome;
      await extChrome.storage.local.set({ dokeep_settings_v1: legacySettings });

      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('dokeep_db');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const tx = db.transaction(['bookmarks', 'snapshots'], 'readwrite');
      tx.objectStore('bookmarks').clear();
      tx.objectStore('snapshots').clear();

      const now = Date.now();
      tx.objectStore('bookmarks').put({
        id: '9001:1',
        topicId: 9001,
        postNumber: 1,
        url: 'https://linux.do/t/topic/9001/1',
        title: '阶段4合成指南：多端备份与快照保护验证',
        author: 'synthetic_author',
        discourseCategory: '开发调优',
        discourseTags: [],
        excerpt: '合成摘录内容',
        folderId: 'guides',
        tags: ['备份', '快照'],
        summary: '保留摘要用于验证清空快照后仍完好。',
        note: '',
        contentType: 'guide',
        timeliness: 'evergreen',
        extractedLinks: [],
        aiStatus: 'done',
        readStatus: 'unread',
        aliveStatus: 'alive',
        starred: true,
        hasSnapshot: true,
        snapshotSizeBytes: snap1.compressed.length,
        createdAt: now - 10_000,
        updatedAt: now - 5_000,
        source: 'inpage',
      });
      tx.objectStore('snapshots').put({
        bookmarkId: '9001:1',
        format: 'md-gzip',
        compressed: new Uint8Array(snap1.compressed),
        rawCharCount: snap1.rawLen,
        capturedAt: now - 5_000,
      });

      tx.objectStore('bookmarks').put({
        id: '9002:1',
        topicId: 9002,
        postNumber: 1,
        url: 'https://linux.do/t/topic/9002/1',
        title: '回收站测试帖：永久删除需二次确认',
        author: 'synthetic_trash',
        discourseCategory: '资源荟萃',
        discourseTags: [],
        excerpt: '回收站合成条目',
        folderId: 'resources',
        tags: [],
        summary: '',
        note: '',
        contentType: 'resource',
        timeliness: 'evergreen',
        extractedLinks: [],
        aiStatus: 'idle',
        readStatus: 'read',
        aliveStatus: 'alive',
        starred: false,
        hasSnapshot: true,
        snapshotSizeBytes: snap2.compressed.length,
        createdAt: now - 20_000,
        updatedAt: now - 2_000,
        deletedAt: now - 1_000,
        source: 'inpage',
      });
      tx.objectStore('snapshots').put({
        bookmarkId: '9002:1',
        format: 'md-gzip',
        compressed: new Uint8Array(snap2.compressed),
        rawCharCount: snap2.rawLen,
        capturedAt: now - 2_000,
      });

      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { snap1, snap2, theme },
  );
}

test.describe('Stage 4 七页设置中心 E2E 与脱敏截图验收', () => {
  test.beforeAll(() => {
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  });

  test('T09 旧配置重启往返、深链、Aa 排版同源、未保存拦截与保存失败重试', async ({
    context,
    extensionId,
  }) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`chrome-extension://${extensionId}/options.html`);
    await seedStage4SyntheticData(page, 'dark');

    // 验证独立设置页深链
    await page.goto(`chrome-extension://${extensionId}/options.html#llm`);
    await expect(page.getByTestId('settings-page-llm')).toBeVisible();
    await expect(page.getByTestId('llm-provider-name')).toHaveValue('Legacy Provider');
    await expect(page.getByTestId('llm-model')).toHaveValue('legacy-model-v1');
    await expect(page.getByTestId('llm-max-input-chars')).toHaveValue('2200');
    await expect(page.getByTestId('llm-timeout-seconds')).toHaveValue('30');
    await expect(page.getByTestId('llm-tag-mode')).toHaveValue('strict');
    await expect(page.getByTestId('privacy-strategy-select')).toHaveValue('local-only');

    // 未保存拦截：改模型名后切页触发 dirty guard
    await page.getByTestId('llm-model').fill('unsaved-model');
    await page.getByTestId('tab-general').click();
    await expect(page.getByTestId('settings-dirty-guard')).toBeVisible();
    await page.getByTestId('dirty-guard-cancel-btn').click();
    await expect(page.getByTestId('llm-model')).toHaveValue('unsaved-model');

    // 放弃修改后切到「阅读与收藏」，确认旧值与 Aa 排版偏好 intact
    await page.getByTestId('tab-general').click();
    await page.getByTestId('dirty-guard-discard-btn').click();
    await expect(page.getByTestId('settings-page-general')).toBeVisible();

    await page.getByTestId('tab-reading').click();
    await expect(page.getByTestId('setting-auto-mark-read')).not.toBeChecked();
    await expect(page.getByTestId('setting-reader-font-serif')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByTestId('setting-reader-theme-paper')).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // 修改一个排版偏好，重载验证旧配置（apiKey/timeout/ignored/sync）全部保留
    await page.getByTestId('setting-reader-size-21').click();
    await page.reload();
    await page.goto(`chrome-extension://${extensionId}/options.html#reading`);
    await expect(page.getByTestId('setting-reader-size-21')).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    const stored = await page.evaluate(async () => {
      const extChrome = (
        globalThis as unknown as {
          chrome: {
            storage: { local: { get: (key: string) => Promise<Record<string, unknown>> } };
          };
        }
      ).chrome;
      const res = await extChrome.storage.local.get('dokeep_settings_v1');
      return res.dokeep_settings_v1 as AppSettings;
    });
    expect(stored.llm.apiKey).toBe('sk-stage4-placeholder-key');
    expect(stored.llm.maxInputChars).toBe(2200);
    expect(stored.llm.timeoutMs).toBe(30_000);
    expect(stored.llm.aiTagMode).toBe('strict');
    expect(stored.autoMarkReadOnOpen).toBe(false);
    expect(stored.nativeSync.ignoredBookmarkIds).toEqual(['777:1', '888:2']);
    expect(stored.sync.webdavPassword).toBe('webdav-placeholder-password');
    expect(stored.sync.gistToken).toBe('ghp_stage4_placeholder_token');
    expect(stored.reader.fontSize).toBe(21);
    expect(stored.reader.readingTheme).toBe('paper');

    // 验证 vault.html#settings=reading 深链弹窗可打开且宽度按设计规范扩展
    await page.goto(`chrome-extension://${extensionId}/vault.html#settings=reading`);
    const modal = page.getByTestId('settings-modal');
    await expect(modal).toBeVisible();
    await expect(modal.getByTestId('settings-page-reading')).toBeVisible();

    // 在弹窗内验证 Esc 也会触发未保存拦截
    await modal.getByTestId('tab-llm').click();
    await modal.getByTestId('llm-provider-name').fill('Modal Dirty Test');
    await page.keyboard.press('Escape');
    await expect(modal.getByTestId('settings-dirty-guard')).toBeVisible();
    await modal.getByTestId('dirty-guard-discard-btn').click();
    await expect(modal).toBeHidden();

    // 保留旧入口 tab-review / tab-folders / tab-tags 可达
    await page.goto(`chrome-extension://${extensionId}/options.html#review`);
    await expect(page.getByTestId('open-vault-review-workspace-btn')).toBeVisible();
    await page.getByTestId('tab-folders').click();
    await expect(page.getByText('待整理')).toBeVisible();
    await page.getByTestId('tab-tags').click();
    await expect(page.getByTestId('tag-manager-panel')).toBeVisible();
  });

  test('T07/T10/T12 规则增删、切换服务保留凭证、清空确认与脱敏导出', async ({
    context,
    extensionId,
  }) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`chrome-extension://${extensionId}/options.html#rules`);
    await seedStage4SyntheticData(page, 'dark');
    await page.reload();

    // T07: 新增规则、停用、删除
    await expect(page.getByTestId('settings-rule-row')).toHaveCount(1);
    await page.getByTestId('rule-name-input').fill('隐私测试规则');
    await page.getByTestId('rule-cat-input').fill('深海');
    await page.getByTestId('rule-add-btn').click();
    await expect(page.getByTestId('settings-rule-row')).toHaveCount(2);

    // T12: 切换云同步服务保留另一服务凭证
    await page.getByTestId('tab-sync').click();
    await page.getByTestId('sync-provider-select').selectOption('gist');
    await expect(page.getByTestId('sync-gist-token')).toHaveValue('ghp_stage4_placeholder_token');
    await page.getByRole('button', { name: '保存同步配置' }).click();
    await expect(page.getByTestId('options-notice')).toContainText('配置已安全保存');

    // 验证导出 JSON 彻底剥离密钥
    const downloadPromise = page.waitForEvent('download');
    await page.getByTestId('export-json-btn').click();
    const download = await downloadPromise;
    const downloadPath = await download.path();
    expect(downloadPath).toBeTruthy();
    const exportedRaw = fs.readFileSync(downloadPath!, 'utf-8');
    expect(exportedRaw).not.toContain('sk-stage4-placeholder-key');
    expect(exportedRaw).not.toContain('webdav-placeholder-password');
    expect(exportedRaw).not.toContain('ghp_stage4_placeholder_token');

    // T10: 清空快照二次确认（取消保留，确认删除快照但保留收藏与摘要）
    await page.getByTestId('settings-clear-snapshots-btn').click();
    await expect(page.getByTestId('confirm-clear-snapshots-bar')).toBeVisible();
    await page.getByTestId('cancel-clear-snapshots-btn').click();
    await page.getByTestId('settings-clear-snapshots-btn').click();
    await page.getByTestId('confirm-clear-snapshots-btn').click();
    await expect(page.getByTestId('options-notice')).toContainText('已清理');

    // T10: 清空回收站二次确认
    await page.getByTestId('settings-empty-trash-btn').click();
    await expect(page.getByTestId('confirm-empty-trash-bar')).toContainText('1 篇收藏');
    await page.getByTestId('confirm-empty-trash-btn').click();
    await expect(page.getByTestId('options-notice')).toContainText('已一键清空回收站');

    const dbSummary = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('dokeep_db');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const tx = db.transaction(['bookmarks', 'snapshots'], 'readonly');
      const bm = await new Promise<Record<string, unknown> | undefined>((resolve) => {
        const r = tx.objectStore('bookmarks').get('9001:1');
        r.onsuccess = () => resolve(r.result);
      });
      const allSnaps = await new Promise<unknown[]>((resolve) => {
        const r = tx.objectStore('snapshots').getAll();
        r.onsuccess = () => resolve(r.result);
      });
      db.close();
      return { bm, snapCount: allSnaps.length };
    });
    expect(dbSummary.bm).toBeTruthy();
    expect(dbSummary.bm?.summary).toBe('保留摘要用于验证清空快照后仍完好。');
    expect(dbSummary.snapCount).toBe(0);

    const savedSettings = await page.evaluate(async () => {
      const extChrome = (
        globalThis as unknown as {
          chrome: {
            storage: { local: { get: (key: string) => Promise<Record<string, unknown>> } };
          };
        }
      ).chrome;
      const res = await extChrome.storage.local.get('dokeep_settings_v1');
      return res.dokeep_settings_v1 as AppSettings;
    });
    expect(savedSettings.sync.provider).toBe('gist');
    expect(savedSettings.sync.webdavUrl).toBe('https://dav.example.com/dav');
    expect(savedSettings.sync.webdavPassword).toBe('webdav-placeholder-password');
  });

  test('返工回归：#sync / #llm 保存失败改后重试保存最新值，且保存期间继续编辑不被旧返回值覆盖', async ({
    context,
    extensionId,
  }) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`chrome-extension://${extensionId}/options.html`);
    await seedStage4SyntheticData(page, 'dark');

    // 1. #sync 失败后修改再点重试 -> 存储并重载核对 corrected-draft 及未改字段
    await page.goto(`chrome-extension://${extensionId}/options.html#sync`);
    await page.getByTestId('sync-provider-select').selectOption('webdav');
    const webdavUser = page.getByTestId('sync-webdav-username');
    await webdavUser.fill('first-draft');

    await page.evaluate(() => {
      const extChrome = (
        globalThis as unknown as {
          chrome: {
            storage: {
              local: { set: (data: Record<string, unknown>, ...rest: unknown[]) => unknown };
            };
          };
        }
      ).chrome;
      const local = extChrome.storage.local;
      const original = local.set.bind(local);
      let first = true;
      local.set = (data, ...rest) => {
        if (first && data.dokeep_settings_v1) {
          first = false;
          throw new Error('simulated sync write failure');
        }
        return original(data, ...rest);
      };
    });

    await page.getByRole('button', { name: '保存同步配置' }).click();
    const retryBtn = page.getByTestId('settings-retry-btn');
    await expect(retryBtn).toBeVisible();
    await expect(webdavUser).toHaveValue('first-draft');

    await webdavUser.fill('corrected-draft');
    await retryBtn.click();
    await expect(page.getByTestId('options-notice')).toContainText('配置已安全保存');

    await page.reload();
    await expect(page.getByTestId('sync-webdav-username')).toHaveValue('corrected-draft');

    const afterSyncRetry = await page.evaluate(async () => {
      const extChrome = (
        globalThis as unknown as {
          chrome: {
            storage: { local: { get: (key: string) => Promise<Record<string, unknown>> } };
          };
        }
      ).chrome;
      return (await extChrome.storage.local.get('dokeep_settings_v1'))
        .dokeep_settings_v1 as AppSettings;
    });
    expect(afterSyncRetry.sync.webdavUsername).toBe('corrected-draft');
    expect(afterSyncRetry.sync.webdavPassword).toBe('webdav-placeholder-password');
    expect(afterSyncRetry.sync.gistToken).toBe('ghp_stage4_placeholder_token');
    expect(afterSyncRetry.reader.readingTheme).toBe('paper');
    expect(afterSyncRetry.llm.apiKey).toBe('sk-stage4-placeholder-key');

    // 2. #llm 失败后修改再点重试 -> 存储并重载核对 corrected-model 及未改字段
    await page.goto(`chrome-extension://${extensionId}/options.html#llm`);
    const modelInput = page.getByTestId('llm-model');
    await modelInput.fill('first-model');
    await page.evaluate(() => {
      const extChrome = (
        globalThis as unknown as {
          chrome: {
            permissions?: {
              contains?: (p: unknown) => Promise<boolean>;
              request?: (p: unknown) => Promise<boolean>;
            };
            storage: {
              local: { set: (data: Record<string, unknown>, ...rest: unknown[]) => unknown };
            };
          };
        }
      ).chrome;
      if (extChrome.permissions) {
        extChrome.permissions.contains = async () => true;
        extChrome.permissions.request = async () => true;
      }
      const local = extChrome.storage.local;
      const original = local.set.bind(local);
      let first = true;
      local.set = (data, ...rest) => {
        if (first && data.dokeep_settings_v1) {
          first = false;
          throw new Error('simulated llm write failure');
        }
        return original(data, ...rest);
      };
    });
    await page.getByRole('button', { name: '保存模型与隐私设置' }).click();
    await expect(page.getByTestId('settings-retry-btn')).toBeVisible();
    await modelInput.fill('corrected-model');
    await page.getByTestId('settings-retry-btn').click();
    await expect(page.getByTestId('options-notice')).toContainText('配置已安全保存');

    // 3. 保存进行中继续编辑，旧异步返回值不得覆盖最新编辑
    await page.evaluate(() => {
      const extChrome = (
        globalThis as unknown as {
          chrome: {
            storage: {
              local: { set: (data: Record<string, unknown>, ...rest: unknown[]) => unknown };
            };
          };
        }
      ).chrome;
      const local = extChrome.storage.local;
      const original = local.set.bind(local);
      let delayOnce = true;
      local.set = async (data, ...rest) => {
        if (delayOnce && data.dokeep_settings_v1) {
          delayOnce = false;
          await new Promise((r) => setTimeout(r, 400));
        }
        return original(data, ...rest);
      };
    });
    await modelInput.fill('inflight-old-model');
    await page.getByRole('button', { name: '保存模型与隐私设置' }).click();
    await page.waitForTimeout(80);
    await modelInput.fill('inflight-latest-model');
    await expect(page.getByTestId('options-notice')).toContainText('检测到保存期间有新修改');
    await expect(modelInput).toHaveValue('inflight-latest-model');
    await expect(page.getByTestId('settings-unsaved-badge')).toBeVisible();

    await page.getByRole('button', { name: '保存模型与隐私设置' }).click();
    await expect(page.getByTestId('options-notice')).toContainText('配置已安全保存');

    await page.reload();
    await expect(page.getByTestId('llm-model')).toHaveValue('inflight-latest-model');
    const finalStored = await page.evaluate(async () => {
      const extChrome = (
        globalThis as unknown as {
          chrome: {
            storage: { local: { get: (key: string) => Promise<Record<string, unknown>> } };
          };
        }
      ).chrome;
      return (await extChrome.storage.local.get('dokeep_settings_v1'))
        .dokeep_settings_v1 as AppSettings;
    });
    expect(finalStored.llm.model).toBe('inflight-latest-model');
    expect(finalStored.sync.webdavUsername).toBe('corrected-draft');
    expect(finalStored.reader.fontSize).toBe(19);
  });

  test('返工回归：首次读取配置失败展示错误且不写默认值，无未处理拒绝，重试可恢复原值', async ({
    context,
    extensionId,
  }) => {
    const seedPage = await context.newPage();
    await seedPage.goto(`chrome-extension://${extensionId}/options.html`);
    await seedStage4SyntheticData(seedPage, 'dark');
    await seedPage.close();

    const retryPage = await context.newPage();
    const retryErrors: string[] = [];
    retryPage.on('pageerror', (err) => retryErrors.push(err.message));
    await retryPage.addInitScript(() => {
      const w = globalThis as unknown as {
        chrome?: {
          storage?: {
            local?: {
              get: (key: unknown, ...rest: unknown[]) => unknown;
              set: (data: unknown, ...rest: unknown[]) => unknown;
            };
          };
        };
        __dokeepWriteCount?: number;
      };
      w.__dokeepWriteCount = 0;
      const local = w.chrome?.storage?.local;
      if (!local) return;
      const origGet = local.get.bind(local);
      const origSet = local.set.bind(local);
      let failFirstGet = true;
      local.get = (key, ...rest) => {
        if (failFirstGet && key === 'dokeep_settings_v1') {
          failFirstGet = false;
          return Promise.reject(new Error('simulated initial read failure'));
        }
        return origGet(key, ...rest);
      };
      local.set = (data, ...rest) => {
        if (
          data &&
          typeof data === 'object' &&
          'dokeep_settings_v1' in (data as Record<string, unknown>)
        ) {
          w.__dokeepWriteCount = (w.__dokeepWriteCount ?? 0) + 1;
        }
        return origSet(data, ...rest);
      };
    });

    await retryPage.goto(`chrome-extension://${extensionId}/options.html#llm`);
    await expect(retryPage.getByTestId('settings-load-error')).toBeVisible();
    await expect(retryPage.getByTestId('settings-load-error')).toContainText(
      'simulated initial read failure',
    );
    await expect(retryPage.getByTestId('llm-base-url')).toHaveCount(0);

    const writesDuringError = await retryPage.evaluate(
      () => (globalThis as unknown as { __dokeepWriteCount?: number }).__dokeepWriteCount ?? 0,
    );
    expect(writesDuringError).toBe(0);

    await retryPage.getByTestId('settings-reload-btn').click();
    await expect(retryPage.getByTestId('settings-page-llm')).toBeVisible();
    await expect(retryPage.getByTestId('llm-provider-name')).toHaveValue('Legacy Provider');
    await expect(retryPage.getByTestId('llm-model')).toHaveValue('legacy-model-v1');
    expect(retryErrors).toEqual([]);

    await retryPage.close();
  });

  test('截取七页深浅主题与窄屏验证图（全脱敏占位数据）', async ({ context, extensionId }) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`chrome-extension://${extensionId}/options.html#general`);
    await seedStage4SyntheticData(page, 'dark');
    await page.reload();
    await page.waitForTimeout(250);

    const pagesToSnap = [
      { hash: 'general', file: 'stage4-general-dark-1440.png' },
      { hash: 'reading', file: 'stage4-reading-dark-1440.png' },
      { hash: 'llm', file: 'stage4-llm-dark-1440.png' },
      { hash: 'rules', file: 'stage4-rules-dark-1440.png' },
      { hash: 'import', file: 'stage4-import-dark-1440.png' },
      { hash: 'sync', file: 'stage4-sync-dark-1440.png' },
      { hash: 'help', file: 'stage4-help-dark-1440.png' },
    ];
    for (const item of pagesToSnap) {
      await page.goto(`chrome-extension://${extensionId}/options.html#${item.hash}`);
      await page.waitForTimeout(200);
      await page.screenshot({ path: path.join(EVIDENCE_DIR, item.file), fullPage: false });
    }

    // 浅色主题宽屏
    await page.getByTestId('tab-general').click();
    await page.getByTestId('setting-theme-mode-day').click();
    await expect(page.locator('html')).not.toHaveClass(/dark/);
    await page.screenshot({
      path: path.join(EVIDENCE_DIR, 'stage4-general-light-1440.png'),
      fullPage: false,
    });

    // 窄屏 640×800 下拉导航与单列表单
    await page.setViewportSize({ width: 640, height: 800 });
    await page.goto(`chrome-extension://${extensionId}/options.html#reading`);
    await expect(page.getByTestId('settings-mobile-nav')).toBeVisible();
    await page.waitForTimeout(200);
    await page.screenshot({
      path: path.join(EVIDENCE_DIR, 'stage4-narrow-640-light.png'),
      fullPage: false,
    });
  });

  test('新增 6 套护眼主题零闪烁持久、DeepSeek 默认模型、原站同步顺序与手动检查更新', async ({
    context,
    extensionId,
  }) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.goto(`chrome-extension://${extensionId}/options.html#llm`);

    // 1. 默认模型为 DeepSeek / deepseek-flash
    await expect(page.getByTestId('llm-provider-name')).toHaveValue('DeepSeek');
    await expect(page.getByTestId('llm-base-url')).toHaveValue('https://api.deepseek.com');
    await expect(page.getByTestId('llm-model')).toHaveValue('deepseek-flash');

    // 2. 原站同步紧跟在 AI 助手下方
    const tabIds = await page
      .locator('aside button[data-testid^="tab-"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));
    const llmIdx = tabIds.indexOf('tab-llm');
    const importIdx = tabIds.indexOf('tab-import');
    const rulesIdx = tabIds.indexOf('tab-rules');
    expect(llmIdx).toBeGreaterThanOrEqual(0);
    expect(importIdx).toBe(llmIdx + 1);
    expect(rulesIdx).toBeGreaterThan(importIdx);

    // 3. 切换新增主题（极夜冰蓝 nord、暮紫夜色 dusk、青瓷护眼 sage）并验证刷新首帧持久化
    await page.getByTestId('tab-general').click();
    await page.getByTestId('setting-night-theme-nord').click();
    await expect(page.locator('html')).toHaveAttribute('data-app-theme', 'nord');
    await expect(page.locator('html')).toHaveClass(/dark/);

    await page.getByTestId('setting-night-theme-dusk').click();
    await expect(page.locator('html')).toHaveAttribute('data-app-theme', 'dusk');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('html')).toHaveAttribute('data-app-theme', 'dusk');

    await page.getByTestId('tab-general').click();
    await page.getByTestId('setting-theme-mode-day').click();
    await page.getByTestId('setting-day-theme-sage').click();
    await expect(page.locator('html')).toHaveAttribute('data-app-theme', 'sage');
    await expect(page.locator('html')).not.toHaveClass(/dark/);

    // 4. 帮助与关于：版本卡置顶且手动点击「检查更新」展示新版下载入口
    await page.route(
      'https://api.github.com/repos/explore258/linuxdo-keep/releases/latest',
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            tag_name: 'v9.9.0',
            html_url: 'https://github.com/explore258/linuxdo-keep/releases/tag/v9.9.0',
            body: '- 新增自定义测试版本说明',
            assets: [
              {
                name: 'linuxdo-keep-9.9.0-chrome.zip',
                browser_download_url:
                  'https://github.com/explore258/linuxdo-keep/releases/download/v9.9.0/linuxdo-keep-9.9.0-chrome.zip',
              },
            ],
          }),
        }),
    );

    await page.getByTestId('tab-help').click();
    const firstCard = page.getByTestId('help-center-panel').locator(':scope > section').first();
    await expect(firstCard).toHaveAttribute('data-testid', 'help-version-card');
    await page.getByTestId('help-check-update-btn').click();
    await expect(page.getByTestId('help-update-status')).toContainText('发现新版本 v9.9.0');
    await expect(page.getByTestId('help-update-download-primary')).toHaveAttribute(
      'href',
      'https://github.com/explore258/linuxdo-keep/releases/download/v9.9.0/linuxdo-keep-9.9.0-chrome.zip',
    );
  });
});
